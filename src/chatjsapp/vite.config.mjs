import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { loadEnv } from 'vite';
import WebSocket, { WebSocketServer } from 'ws';

const appDir = fileURLToPath(new URL('.', import.meta.url));
const chatEnvDir = resolve(appDir, '../chat');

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

function isLocalOrigin(req) {
  try {
    const origin = new URL(req.headers.origin ?? '');
    const host = new URL(`http://${req.headers.host ?? ''}`);
    return origin.origin === host.origin && ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname);
  } catch {
    return false;
  }
}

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

export default ({ mode }) => {
  const backendEnv = loadChatEnv(mode);
  return {
    define: {
      __CHAT_CONVERSATION_TIMEOUT_SECONDS__: JSON.stringify(positiveSetting(backendEnv.CONVERSATION_TIMEOUT_SECONDS, 300)),
      __CHAT_SPEECH_RMS_THRESHOLD__: JSON.stringify(positiveSetting(backendEnv.SPEECH_RMS_THRESHOLD, 0.015)),
      __CHAT_WAKEWORD_THRESHOLD__: JSON.stringify(wakewordThreshold(backendEnv.WAKEWORD_THRESHOLD)),
      __CHAT_WAKEWORD_REQUIRED_HITS__: JSON.stringify(requiredWakewordHits(backendEnv.WAKEWORD_REQUIRED_HITS)),
    },
    plugins: [chatWebSocketProxy(backendEnv)],
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
  };
};
