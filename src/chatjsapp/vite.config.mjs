/**
 * Configures local simulator discovery, GStreamer WebRTC forwarding, and the authenticated chat proxy.
 * 配置本地模拟器发现、GStreamer WebRTC 转发和带认证的聊天代理。
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadEnv } from 'vite';
import WebSocket, { WebSocketServer } from 'ws';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const chatEnvDir = resolve(appDir, '../chat');

/**
 * Loads chat credentials/settings from src/chat/.env without an inherited OS USERNAME taking precedence.
 * 从 src/chat/.env 读取聊天凭据和设置，避免系统继承的 USERNAME 覆盖配置。
 */
function loadChatEnv(mode) {
  // The host OS or dev shell may set USERNAME and shadow the Cognibot username
  // in src/chat/.env because Vite gives existing process variables priority.
  const inheritedUsername = process.env.USERNAME;
  delete process.env.USERNAME;
  try {
    return loadEnv(mode, chatEnvDir, '');
  } finally {
    if (inheritedUsername === undefined) delete process.env.USERNAME;
    else process.env.USERNAME = inheritedUsername;
  }
}

function positiveSetting(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function wakewordThreshold(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : 0.5;
}

function requiredWakewordHits(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 2;
}

function sendJson(socket, payload) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

/**
 * Accepts only same-origin requests served from a localhost hostname.
 * 只接受来自 localhost 主机名的同源请求。
 */
function isLocalOrigin(req) {
  try {
    const origin = new URL(req.headers.origin ?? '');
    const host = new URL(`http://${req.headers.host ?? ''}`);
    return origin.origin === host.origin && ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
  } catch {
    return false;
  }
}

/**
 * Creates the same-origin /chat-ws endpoint and rejects WebSocket upgrades from other origins.
 * 创建同源 /chat-ws 接口，并拒绝其他来源发起的 WebSocket 升级请求。
 */
function chatWebSocketProxy(env) {
  return {
    name: 'reachy-chat-local-backend-proxy',
    configureServer(server) {
      const clients = new WebSocketServer({ noServer: true });

      server.httpServer?.on('upgrade', (request, socket, head) => {
        let path;
        try {
          path = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`).pathname;
        } catch {
          return;
        }
        if (path !== '/chat-ws') return;

        if (!isLocalOrigin(request)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        clients.handleUpgrade(request, socket, head, (client) => {
          void connectChatBackend(client, env);
        });
      });
    },
  };
}

/**
 * Exposes localhost-only simulator status, wake, and sleep routes through the Vite server.
 * 通过 Vite 服务提供仅供本机使用的模拟器状态、唤醒和休眠接口。
 */
function localSimulatorApi() {
  const daemonUrl = 'http://127.0.0.1:8000';
  const sendJson = (res, statusCode, payload) => {
    res.statusCode = statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(payload));
  };
  const readDaemonStatus = async () => {
    const response = await fetch(`${daemonUrl}/api/daemon/status`, { signal: AbortSignal.timeout(1800) });
    if (!response.ok) throw new Error(`Reachy daemon returned HTTP ${response.status}.`);
    return response.json();
  };

  return {
    name: 'reachy-chat-local-simulator-discovery',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`).pathname;
        if (pathname !== '/api/local-simulator' && !pathname.startsWith('/api/local-simulator/')) {
          next();
          return;
        }
        if (req.headers.origin && !isLocalOrigin(req)) {
          sendJson(res, 403, { error: 'Local simulator access is restricted to this app.' });
          return;
        }

        void (async () => {
          if (pathname === '/api/local-simulator' && req.method === 'GET') {
            try {
              const status = await readDaemonStatus();
              const isSimulation = status?.simulation_enabled === true || status?.mockup_sim_enabled === true;
              const isRunning = status?.state === 'running';
              sendJson(res, 200, {
                available: isSimulation && isRunning,
                name: typeof status?.robot_name === 'string' ? status.robot_name : 'Reachy Mini Simulator',
                version: typeof status?.version === 'string' ? status.version : null,
                mediaEnabled: status?.no_media !== true,
              });
            } catch {
              sendJson(res, 200, { available: false });
            }
            return;
          }

          if (req.method !== 'POST' || !req.headers.origin || !isLocalOrigin(req)) {
            sendJson(res, 405, { error: 'Unsupported local simulator request.' });
            return;
          }
          const action = pathname.slice('/api/local-simulator/'.length);
          if (action !== 'wake' && action !== 'sleep') {
            sendJson(res, 404, { error: 'Unknown local simulator action.' });
            return;
          }
          try {
            const status = await readDaemonStatus();
            if (status?.state !== 'running'
              || (status?.simulation_enabled !== true && status?.mockup_sim_enabled !== true)) {
              sendJson(res, 409, { error: 'The local Reachy simulator is no longer running.' });
              return;
            }
            if (action === 'wake') {
              const enabled = await fetch(`${daemonUrl}/api/motors/set_mode/enabled`, {
                method: 'POST',
                signal: AbortSignal.timeout(5000),
              });
              if (!enabled.ok) throw new Error(`Could not enable motors (HTTP ${enabled.status}).`);
            }
            const move = await fetch(`${daemonUrl}/api/move/play/${action === 'wake' ? 'wake_up' : 'goto_sleep'}`, {
              method: 'POST',
              signal: AbortSignal.timeout(5000),
            });
            if (!move.ok) throw new Error(`Could not start the ${action} motion (HTTP ${move.status}).`);
            if (action === 'sleep') {
              const disabled = await fetch(`${daemonUrl}/api/motors/set_mode/disabled`, {
                method: 'POST',
                signal: AbortSignal.timeout(5000),
              });
              if (!disabled.ok) throw new Error(`Could not disable motors (HTTP ${disabled.status}).`);
            }
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 502, { error: error instanceof Error ? error.message : 'Could not reach the local simulator.' });
          }
        })();
      });
    },
  };
}

/**
 * Authenticates server-side, applies chat setup commands, then forwards validated text/audio events.
 * 在服务端完成认证和聊天初始化，再转发校验通过的文本/音频事件。
 * @param client WebSocket connected to the local browser app. / 与本地浏览器应用连接的 WebSocket。
 * @param env Backend credentials and chat configuration. / 后端凭据与聊天配置。
 */
async function connectChatBackend(client, env) {
  let upstream;
  let closed = false;
  const pendingAcks = new Map();
  const closeBoth = () => {
    closed = true;
    for (const [id, pending] of pendingAcks) {
      clearTimeout(pending.timer);
      pendingAcks.delete(id);
      pending.reject(new Error('Backend connection closed.'));
    }
    if (upstream && upstream.readyState < WebSocket.CLOSING) upstream.close();
    if (client.readyState < WebSocket.CLOSING) client.close();
  };

  const sendCommand = (name, data) => new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      pendingAcks.delete(id);
      reject(new Error(`Timed out waiting for ${name} acknowledgement.`));
    }, 8000);
    pendingAcks.set(id, { resolve, reject, timer });
    upstream.send(JSON.stringify({ type: 'command', data: { id, name, data } }), (error) => {
      if (!error) return;
      clearTimeout(timer);
      pendingAcks.delete(id);
      reject(error);
    });
  });

  client.on('close', () => {
    closed = true;
    if (upstream && upstream.readyState < WebSocket.CLOSING) upstream.close();
  });
  client.on('error', () => {
    closed = true;
    if (upstream && upstream.readyState < WebSocket.CLOSING) upstream.close();
  });
  client.on('message', (raw, binary) => {
    if (binary) {
      sendJson(client, { type: 'proxy_error', data: 'Binary chat messages are not supported.' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(raw.toString());
    } catch {
      sendJson(client, { type: 'proxy_error', data: 'Invalid chat message.' });
      return;
    }
    if (payload?.type === 'transcription' && typeof payload.data === 'string') {
      const text = payload.data.trim();
      if (!text || text.length > 4000) {
        sendJson(client, { type: 'proxy_error', data: 'Message must be 1–4000 characters.' });
        return;
      }
      if (upstream?.readyState === WebSocket.OPEN) {
        upstream.send(JSON.stringify({ type: 'transcription', data: text, time: Date.now() / 1000 }));
      }
    } else if (payload?.type === 'audio_data'
      && typeof payload.data === 'string'
      && payload.sampleRate === 16000
      && payload.channels === 1
      && payload.bitsPerSample === 16
      && payload.encoding === 'pcm_s16le'
      && payload.data.length <= 1_400_000) {
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(JSON.stringify(payload));
    } else if (payload?.type === 'tts_playback'
      && payload.data
      && Number.isInteger(payload.data.responseId)
      && ['started', 'finished', 'interrupted'].includes(payload.data.state)) {
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(JSON.stringify(payload));
    } else if (payload?.type === 'end_chat' && upstream?.readyState === WebSocket.OPEN) {
      upstream.send(JSON.stringify({ type: 'end_chat' }));
    } else {
      sendJson(client, { type: 'proxy_error', data: 'Unsupported chat message.' });
    }
  });

  if (!env.USERNAME || !env.PASSWORD) {
    sendJson(client, { type: 'proxy_error', data: 'Set USERNAME and PASSWORD in src/chat/.env.' });
    closeBoth();
    return;
  }

  const baseHttpUrl = (env.BASE_HTTP_URL || 'https://sandbox2.cognibot.org').replace(/\/$/, '');
  let base;
  try {
    base = new URL(baseHttpUrl);
  } catch {
    sendJson(client, { type: 'proxy_error', data: 'BASE_HTTP_URL in src/chat/.env is invalid.' });
    closeBoth();
    return;
  }

  try {
    const login = await fetch(`${baseHttpUrl}/api/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.USERNAME, password: env.PASSWORD }),
      signal: AbortSignal.timeout(15000),
    });
    if (!login.ok) {
      sendJson(client, { type: 'proxy_error', data: `Backend login failed (HTTP ${login.status}).` });
      closeBoth();
      return;
    }
    const tokenData = await login.json();
    if (closed) return;
    if (typeof tokenData.access !== 'string' || !tokenData.access) {
      sendJson(client, { type: 'proxy_error', data: 'Backend login did not return an access token.' });
      closeBoth();
      return;
    }

    const wsPath = env.WS_PATH?.startsWith('/') ? env.WS_PATH : `/${env.WS_PATH || 'ws/chat/'}`;
    const wsUrl = new URL(wsPath, base);
    wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.search = new URLSearchParams({
      token: tokenData.access,
      source: env.SOURCE || 'reachyrobot',
      chat_type: env.CHAT_TYPE || 'activity',
    }).toString();

    upstream = new WebSocket(wsUrl, {
      headers: { Origin: baseHttpUrl },
      handshakeTimeout: 15000,
    });
    upstream.on('open', async () => {
      if (closed) {
        upstream.close();
        return;
      }
      try {
        await sendCommand('set_response_mode', { mode: 'automatic' });
        await sendCommand('set_listening', { state: 'active' });
        sendJson(client, { type: 'proxy_status', data: 'connected' });
      } catch {
        sendJson(client, { type: 'proxy_error', data: 'Backend rejected the chat setup commands.' });
        closeBoth();
      }
    });
    upstream.on('message', (data) => {
      let payload;
      try {
        payload = JSON.parse(data.toString());
      } catch {
        if (!closed && client.readyState === WebSocket.OPEN) client.send(data.toString());
        return;
      }
      if (payload?.type === 'command_ack' && payload.data && typeof payload.data.id === 'string') {
        const pending = pendingAcks.get(payload.data.id);
        if (pending) {
          pendingAcks.delete(payload.data.id);
          clearTimeout(pending.timer);
          if (payload.data.ok) pending.resolve(payload.data);
          else pending.reject(new Error(payload.data.message || 'Backend rejected a command.'));
          return;
        }
      }
      if (!closed && client.readyState === WebSocket.OPEN) client.send(data.toString());
    });
    upstream.on('error', () => {
      sendJson(client, { type: 'proxy_error', data: 'Could not connect to the chat WebSocket.' });
      closeBoth();
    });
    upstream.on('close', () => {
      if (!closed) {
        sendJson(client, { type: 'proxy_error', data: 'The chat backend disconnected.' });
        closeBoth();
      }
    });
  } catch {
    sendJson(client, { type: 'proxy_error', data: 'Could not log in to the chat backend.' });
    closeBoth();
  }
}

/**
 * Builds the Vite configuration, environment constants, plugins, and local WebRTC proxy.
 * 生成 Vite 配置、环境常量、插件以及本地 WebRTC 代理。
 */
export default ({ mode }) => {
  const backendEnv = loadChatEnv(mode);
  return {
    define: {
      __CHAT_CONVERSATION_TIMEOUT_SECONDS__: JSON.stringify(positiveSetting(backendEnv.CONVERSATION_TIMEOUT_SECONDS, 300)),
      __CHAT_SPEECH_RMS_THRESHOLD__: JSON.stringify(positiveSetting(backendEnv.SPEECH_RMS_THRESHOLD, 0.015)),
      __CHAT_WAKEWORD_THRESHOLD__: JSON.stringify(wakewordThreshold(backendEnv.WAKEWORD_THRESHOLD)),
      __CHAT_WAKEWORD_REQUIRED_HITS__: JSON.stringify(requiredWakewordHits(backendEnv.WAKEWORD_REQUIRED_HITS)),
    },
    plugins: [localSimulatorApi(), chatWebSocketProxy(backendEnv)],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/webrtc': { target: 'ws://127.0.0.1:8443', ws: true },
      },
    },
  };
};
