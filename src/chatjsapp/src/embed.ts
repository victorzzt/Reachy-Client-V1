/**
 * Owns the chat UI lifecycle, robot wake/rest flow, backend events, and robot/simulator audio routing.
 * 集中管理聊天界面生命周期、机器人唤醒/休眠流程、后端事件及实体机器人/模拟器音频路由。
 */
import { connectToHost } from '@pollen-robotics/reachy-mini-sdk/host/embed';
import micProcessorUrl from './mic-pcm-processor.js?url&no-inline';
import { isSleepCommand } from './local-intent';
import { connectLocalSimulatorMedia, type LocalSimulatorMediaConnection } from './local-simulator-media';
import './style.css';

declare const __CHAT_CONVERSATION_TIMEOUT_SECONDS__: number;
declare const __CHAT_SPEECH_RMS_THRESHOLD__: number;

type ChatPayload = {
  type?: string;
  data?: unknown;
};

type HostHandle = Awaited<ReturnType<typeof connectToHost>>;
type ReachyClient = HostHandle['reachy'];
type AudioChunk = {
  b64: string;
  responseId: number;
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  last?: boolean;
};

type PlaybackState = {
  sources: Set<AudioBufferSourceNode>;
  started: boolean;
  cancelled: boolean;
  lastSource: AudioBufferSourceNode | null;
  endTime: number;
};
type InteractionState = 'standby' | 'waking' | 'active' | 'resting';

const PRE_ROLL_LIMIT = 100;
const SPEECH_RMS_THRESHOLD = __CHAT_SPEECH_RMS_THRESHOLD__;
const CONVERSATION_TIMEOUT_MS = __CHAT_CONVERSATION_TIMEOUT_SECONDS__ * 1000;

const root = document.querySelector<HTMLDivElement>('#root');
const seenUserMessages = new Set<string>();
let backendSocket: WebSocket | null = null;
let backendConnected = false;
let backendErrorMessage: string | null = null;
let hostHandle: HostHandle | null = null;
let localSimulatorConnected = false;
let localSimulatorMediaAvailable = false;
let localSimulatorMedia: LocalSimulatorMediaConnection | null = null;
let hostReady = false;
let interactionState: InteractionState = 'standby';
let wakeWorker: Worker | null = null;
let wakeWorkerReady: Promise<void> | null = null;
let wakeWorkerResolve: (() => void) | null = null;
let wakeWorkerReject: ((error: Error) => void) | null = null;
let backendConnectionPromise: Promise<void> | null = null;
let backendConnectionTimer: number | null = null;
let backendConnectionResolve: (() => void) | null = null;
let backendConnectionReject: ((error: Error) => void) | null = null;
let queuedStandbyFrames: ArrayBuffer[] = [];
let queuedWakeFrames: ArrayBuffer[] = [];
let pendingTypedMessages: string[] = [];
let conversationGeneration = 0;
let lastUserSpeechAt = 0;
let inactivityTimer: number | null = null;
let processedSleepIntents = new Set<string>();
let restPromise: Promise<void> | null = null;
let audioContext: AudioContext | null = null;
let robotMicPlayback: HTMLAudioElement | null = null;
let robotMicSource: MediaStreamAudioSourceNode | null = null;
let micProcessor: AudioWorkletNode | null = null;
let micMutedSink: GainNode | null = null;
let speakerDestination: MediaStreamAudioDestinationNode | null = null;
let activeRobotMicTrack: MediaStreamTrack | null = null;
let audioSessionEvents: AbortController | null = null;
let micTrackEvents: AbortController | null = null;
let micStatsTimer: number | null = null;
let previousMicRtp: RTCInboundRtpStreamStats | null = null;
let robotAudioEnabled = false;
let backendListeningAllowed = true;
let sentMicFrames = 0;
let lastMicMeterUpdate = 0;
let peakMicChunkRms = 0;
let nextAudioStartTime = 0;
let pendingAudioChunks: AudioChunk[] = [];
const playbackStates = new Map<number, PlaybackState>();
const cancelledResponseIds = new Set<number>();

function requireRoot(): HTMLDivElement {
  if (!root) throw new Error('Missing #root element');
  return root;
}

/**
 * Builds the chat interface and binds its form, log, retry, and audio controls.
 * 构建聊天界面，并绑定表单、日志、重连和音频控件。
 */
function renderShell(): void {
  requireRoot().innerHTML = `
    <main class="app-shell">
      <header class="app-header">
        <div class="brand-mark" aria-hidden="true">💬</div>
        <div class="brand-copy">
          <p class="eyebrow">POLLEN ROBOTICS · REACHY MINI</p>
          <h1>Reachy Chat</h1>
          <p class="subtitle">Say “Reachy” to wake up, or type a message.</p>
        </div>
        <button class="quiet-button" id="clear-log" type="button">Clear log</button>
      </header>

      <section class="connection-card" aria-live="polite">
        <span class="status-dot" id="status-dot"></span>
        <div class="connection-copy">
          <strong id="connection-title">Connecting to Reachy Mini…</strong>
          <span id="connection-detail">Choose an online robot in the host window.</span>
        </div>
        <button class="text-button" id="backend-retry" type="button" hidden>Reconnect chat</button>
        <div class="audio-control">
          <span class="audio-status" id="audio-status">Robot audio off</span>
          <div class="mic-meter" aria-label="Reachy microphone level">
            <span class="mic-meter-track"><span class="mic-meter-fill" id="mic-meter-fill"></span></span>
            <span class="mic-meter-label" id="mic-meter-label">Mic input waiting</span>
            <span class="mic-meter-detail" id="mic-meter-detail">WebRTC input waiting</span>
          </div>
          <button class="text-button" id="audio-enable" type="button" hidden>Enable robot mic &amp; voice</button>
        </div>
      </section>

      <section class="conversation-card" aria-label="Chat log">
        <div class="conversation-heading">
          <div>
            <p class="eyebrow">CONVERSATION</p>
            <h2>Live chat log</h2>
          </div>
          <span class="log-count" id="log-count">0 messages</span>
        </div>
        <div class="log-window" id="log-window" role="log" aria-live="polite" aria-relevant="additions text">
          <div class="empty-state" id="empty-state">
            <span class="empty-icon" aria-hidden="true">✦</span>
            <strong>Your conversation will appear here</strong>
            <span>Enable Reachy audio for local wake-word detection, or type a message.</span>
          </div>
        </div>
        <form class="message-form" id="message-form">
          <label class="sr-only" for="message-input">Message Reachy</label>
          <textarea id="message-input" name="message" rows="1" maxlength="4000" placeholder="Write a message…" autocomplete="off" disabled></textarea>
          <button class="send-button" type="submit" disabled>
            <span>Send</span><span aria-hidden="true">↗</span>
          </button>
        </form>
        <p class="form-hint">A message wakes Reachy from standby · Enter to send · Shift + Enter for a new line</p>
      </section>
      <footer class="app-footer">Wake-word audio is processed locally in your browser. The app uses Reachy’s mic, not your laptop mic.</footer>
    </main>
  `;

  document.querySelector<HTMLButtonElement>('#clear-log')?.addEventListener('click', clearLog);
  document.querySelector<HTMLButtonElement>('#backend-retry')?.addEventListener('click', () => {
    void connectBackend().catch(() => undefined);
  });
  document.querySelector<HTMLButtonElement>('#audio-enable')?.addEventListener('click', () => {
    void enableRobotAudio();
  });
  document.querySelector<HTMLFormElement>('#message-form')?.addEventListener('submit', submitMessage);

  const input = document.querySelector<HTMLTextAreaElement>('#message-input');
  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      document.querySelector<HTMLFormElement>('#message-form')?.requestSubmit();
    }
  });
  input?.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  });
}

/**
 * Synchronizes connection state with the UI and gates message/audio controls.
 * 同步连接状态到界面，并按连接情况启用或禁用消息与音频控件。
 */
function setConnectionState(state: 'connecting' | 'connected' | 'backend-error' | 'robot-error' | 'left', detail?: string): void {
  const dot = document.querySelector<HTMLElement>('#status-dot');
  const title = document.querySelector<HTMLElement>('#connection-title');
  const description = document.querySelector<HTMLElement>('#connection-detail');
  const retry = document.querySelector<HTMLButtonElement>('#backend-retry');
  const audioButton = document.querySelector<HTMLButtonElement>('#audio-enable');
  const input = document.querySelector<HTMLTextAreaElement>('#message-input');
  const send = document.querySelector<HTMLButtonElement>('.send-button');
  if (!dot || !title || !description || !input || !send) return;

  dot.className = `status-dot ${state}`;
  const labels: Record<typeof state, string> = {
    connecting: 'Connecting to Reachy Mini…',
    connected: localSimulatorConnected ? 'Local simulator connected' : 'Reachy connected',
    'backend-error': 'Chat backend unavailable',
    'robot-error': 'Robot connection failed',
    left: 'Robot session ended',
  };
  title.textContent = labels[state];
  description.textContent = detail ?? (
    state === 'connecting'
      ? 'Waiting for the robot and chat backend.'
      : state === 'connected'
        ? interactionDescription()
        : state === 'left'
          ? 'Select a robot again from the host window to start another session.'
          : state === 'robot-error'
            ? 'Return to the host window and select an online robot.'
          : 'Check src/chat/.env, then reconnect the chat backend.'
  );
  if (retry) retry.hidden = state !== 'backend-error';
  if (audioButton) audioButton.hidden = !hostReady
    || (localSimulatorConnected && !localSimulatorMediaAvailable)
    || state === 'robot-error' || state === 'left';
  const canUseApp = hostReady && state !== 'robot-error' && state !== 'left';
  input.disabled = !canUseApp;
  send.disabled = !canUseApp;
}

function interactionDescription(): string {
  if (localSimulatorConnected) {
    if (interactionState === 'waking') return 'Waking the local simulator and connecting to the chat backend…';
    if (interactionState === 'active') return robotAudioEnabled
      ? 'Voice conversation active with the local simulator.'
      : 'Text conversation active. Simulator audio is turned off.';
    if (interactionState === 'resting') return 'The local simulator is returning to sleep…';
    if (!localSimulatorMediaAvailable) return 'Local simulator ready. Type a message to wake it; daemon media is disabled.';
    return robotAudioEnabled
      ? 'Standby. Say “Reachy” to wake the local simulator; audio stays in your browser.'
      : 'Standby. Enable simulator audio for wake-word voice chat, or type a message.';
  }
  if (interactionState === 'waking') return 'Waking Reachy and connecting to the chat backend…';
  if (interactionState === 'active') return 'Conversation active. Speak or type a message.';
  if (interactionState === 'resting') return 'Reachy is returning to sleep…';
  return robotAudioEnabled
    ? 'Standby. Say “Reachy” to wake. Wake-word audio stays in your browser.'
    : 'Standby. Enable Reachy audio to use the wake word, or type a message.';
}

function setInteractionState(state: InteractionState): void {
  interactionState = state;
  const title = document.querySelector<HTMLElement>('#connection-title')?.textContent;
  if (hostReady && (title === 'Reachy connected' || title === 'Local simulator connected')) {
    const detail = document.querySelector<HTMLElement>('#connection-detail');
    if (detail) detail.textContent = interactionDescription();
  }
}

function setAudioStatus(message: string, isError = false): void {
  const status = document.querySelector<HTMLElement>('#audio-status');
  const button = document.querySelector<HTMLButtonElement>('#audio-enable');
  if (status) {
    status.textContent = message;
    status.classList.toggle('error', isError);
  }
  if (button) {
    button.disabled = message.startsWith('Starting ') || message.startsWith('Stopping ');
    button.textContent = robotAudioEnabled
      ? (localSimulatorConnected ? 'Disable simulator audio' : 'Disable robot audio')
      : (localSimulatorConnected ? 'Enable simulator mic & speaker' : 'Enable robot mic & voice');
  }
}

function appendLog(text: string): void {
  const log = document.querySelector<HTMLDivElement>('#log-window');
  const empty = document.querySelector<HTMLDivElement>('#empty-state');
  if (!log) return;

  const trimmed = text.trim();
  if (!trimmed) return;
  empty?.remove();

  const match = trimmed.match(/^(You|Reachy):\s*([\s\S]*)$/);
  const role = match?.[1] === 'You' ? 'user' : match?.[1] === 'Reachy' ? 'assistant' : 'system';
  const entry = document.createElement('article');
  entry.className = `log-entry ${role}`;

  const mark = document.createElement('span');
  mark.className = 'entry-mark';
  mark.textContent = role === 'user' ? 'Y' : role === 'assistant' ? 'R' : '·';
  const body = document.createElement('div');
  body.className = 'entry-content';
  if (role !== 'system') {
    const label = document.createElement('div');
    label.className = 'entry-label';
    label.textContent = role === 'user' ? 'You' : 'Reachy';
    body.append(label);
  }
  const message = document.createElement('div');
  message.className = 'entry-text';
  message.textContent = match ? match[2] : trimmed;
  body.append(message);
  entry.append(mark, body);
  log.append(entry);
  log.scrollTop = log.scrollHeight;

  const count = log.querySelectorAll('.log-entry').length;
  const countLabel = document.querySelector<HTMLElement>('#log-count');
  if (countLabel) countLabel.textContent = `${count} ${count === 1 ? 'message' : 'messages'}`;
}

function clearLog(): void {
  const log = document.querySelector<HTMLDivElement>('#log-window');
  if (!log) return;
  log.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.id = 'empty-state';
  empty.innerHTML = `<span class="empty-icon" aria-hidden="true">✦</span><strong>Your conversation will appear here</strong><span>${localSimulatorConnected ? 'Type a message to wake the local simulator and start chatting.' : 'Enable Reachy audio for local wake-word detection, or type a message.'}</span>`;
  log.append(empty);
  const countLabel = document.querySelector<HTMLElement>('#log-count');
  if (countLabel) countLabel.textContent = '0 messages';
}

function recordUserText(text: string): void {
  const trimmed = text.trim();
  if (!trimmed || seenUserMessages.has(trimmed)) return;
  seenUserMessages.add(trimmed);
  appendLog(`You: ${trimmed}`);
}

function sendTtsPlayback(responseId: number, state: 'started' | 'finished' | 'interrupted'): void {
  if (!backendConnected || backendSocket?.readyState !== WebSocket.OPEN) return;
  backendSocket.send(JSON.stringify({ type: 'tts_playback', data: { responseId, state } }));
}

/**
 * Updates the mic meter and routes audio to wake-word pre-roll or the active backend session.
 * 更新麦克风电平，并将音频送入唤醒词预缓存或活动中的后端会话。
 */
function sendRobotMicFrame(buffer: ArrayBuffer): void {
  const pcm = new Int16Array(buffer);
  let sumSquares = 0;
  for (const sample of pcm) {
    const normalized = sample / 32768;
    sumSquares += normalized * normalized;
  }
  const rms = pcm.length ? Math.sqrt(sumSquares / pcm.length) : 0;
  peakMicChunkRms = Math.max(peakMicChunkRms, rms);
  if (interactionState === 'active' && rms >= SPEECH_RMS_THRESHOLD) lastUserSpeechAt = performance.now();
  const now = performance.now();
  if (now - lastMicMeterUpdate >= 250) {
    const level = document.querySelector<HTMLElement>('#mic-meter-fill');
    const label = document.querySelector<HTMLElement>('#mic-meter-label');
    const db = 20 * Math.log10(peakMicChunkRms);
    if (level) level.style.width = `${Math.max(0, (db + 60) / 0.6)}%`;
    if (label) {
      const route = interactionState === 'standby'
        ? 'local wake-word standby'
        : interactionState === 'waking'
          ? 'buffering while waking'
          : interactionState === 'resting'
            ? 'robot resting'
            : !backendConnected
              ? 'backend disconnected'
              : !backendListeningAllowed
                ? 'backend paused'
                : `${sentMicFrames} chunks sent`;
      label.textContent = `Mic ${Number.isFinite(db) ? `${Math.round(db)} dBFS` : 'silent'} · ${route}`;
    }
    lastMicMeterUpdate = now;
    peakMicChunkRms = 0;
  }

  if (!robotAudioEnabled) return;
  if (interactionState === 'standby') {
    queueFrame(queuedStandbyFrames, buffer);
    if (wakeWorker) {
      const frame = buffer.slice(0);
      wakeWorker.postMessage({ type: 'frame', buffer: frame }, [frame]);
    }
    return;
  }
  if (interactionState === 'waking') {
    queueFrame(queuedWakeFrames, buffer);
    return;
  }
  if (interactionState !== 'active') return;
  sendBackendAudioFrame(buffer);
}

function queueFrame(queue: ArrayBuffer[], buffer: ArrayBuffer): void {
  queue.push(buffer.slice(0));
  while (queue.length > PRE_ROLL_LIMIT) queue.shift();
}

function sendBackendAudioFrame(buffer: ArrayBuffer): void {
  if (!robotAudioEnabled || !backendListeningAllowed || !backendConnected
    || backendSocket?.readyState !== WebSocket.OPEN) return;
  const bytes = new Uint8Array(buffer);

  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  backendSocket.send(JSON.stringify({
    type: 'audio_data',
    data: btoa(binary),
    sampleRate: 16000,
    channels: 1,
    bitsPerSample: 16,
    encoding: 'pcm_s16le',
  }));
  sentMicFrames += 1;
}

function setMicDetail(message: string): void {
  const detail = document.querySelector<HTMLElement>('#mic-meter-detail');
  if (detail) detail.textContent = message;
}

/**
 * Starts the local ONNX wake-word worker once and connects its status events.
 * 按需启动本地 ONNX 唤醒词 worker，并接收其状态事件。
 */
function ensureWakeWorker(): Promise<void> {
  if (wakeWorkerReady) return wakeWorkerReady;
  const worker = new Worker(new URL('./wakeword-worker.ts', import.meta.url), { type: 'module' });
  wakeWorker = worker;
  wakeWorkerReady = new Promise<void>((resolve, reject) => {
    wakeWorkerResolve = resolve;
    wakeWorkerReject = reject;
  });
  worker.addEventListener('message', (event: MessageEvent<{ type?: string; message?: string }>) => {
    if (event.data.type === 'ready') {
      wakeWorkerResolve?.();
      wakeWorkerResolve = null;
      wakeWorkerReject = null;
    } else if (event.data.type === 'wake') {
      if (interactionState === 'standby') void startConversation(undefined, true);
    } else if (event.data.type === 'error') {
      const error = new Error(event.data.message ?? 'Local wake-word inference failed.');
      failWakeWorker(error);
    }
  });
  worker.addEventListener('error', (event) => {
    const error = new Error(event.message || 'Could not start local wake-word inference.');
    failWakeWorker(error);
  });
  return wakeWorkerReady;
}

function failWakeWorker(error: Error): void {
  wakeWorkerReject?.(error);
  wakeWorkerReject = null;
  wakeWorkerResolve = null;
  wakeWorker?.terminate();
  wakeWorker = null;
  wakeWorkerReady = null;
  appendLog(`[wake word] ${error.message}`);
  if (robotAudioEnabled) setAudioStatus('Robot audio enabled · wake word unavailable; type to wake', true);
}

function sendUserMessage(text: string): void {
  if (!backendConnected || backendSocket?.readyState !== WebSocket.OPEN) return;
  recordUserText(text);
  backendSocket.send(JSON.stringify({ type: 'transcription', data: text, time: Date.now() / 1000 }));
  lastUserSpeechAt = performance.now();
}

async function putReachyToSleep(reachy: ReachyClient | null, context: string): Promise<void> {
  if (localSimulatorConnected) {
    try {
      await localSimulatorAction('sleep');
    } catch (error) {
      appendLog(`[robot] ${context}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return;
  }
  if (!reachy) return;
  try {
    if (reachy.isAwake()) await reachy.gotoSleep();
  } catch (error) {
    appendLog(`[robot] ${context}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    reachy.setMotorMode('disabled');
  } catch (error) {
    appendLog(`[robot] Could not disable the motors: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Handles a typed message or wake event, wakes the target, connects the backend, then flushes queued input.
 * 处理文本消息或唤醒事件，唤醒目标并连接后端，随后发送排队的输入。
 * @param text Optional text submitted from the chat box. / 聊天输入框提交的可选文本。
 * @param fromWakeWord Whether local wake-word detection started this session. / 是否由本地唤醒词检测触发。
 */
async function startConversation(text?: string, fromWakeWord = false): Promise<void> {
  if (interactionState === 'resting' && restPromise) await restPromise;
  if (text && isSleepCommand(text)) {
    recordUserText(text);
    await requestRest('Sleep command received.');
    return;
  }
  if (interactionState === 'active') {
    if (text) sendUserMessage(text);
    return;
  }
  if (interactionState === 'waking') {
    if (text) pendingTypedMessages.push(text);
    return;
  }
  const reachy = hostHandle?.reachy;
  if (!reachy && !localSimulatorConnected) return;

  if (text) pendingTypedMessages.push(text);
  const generation = ++conversationGeneration;
  setInteractionState('waking');
  clearInactivityTimer();
  if (fromWakeWord) queuedWakeFrames = queuedStandbyFrames.splice(0);
  else {
    queuedStandbyFrames = [];
    queuedWakeFrames = [];
    wakeWorker?.postMessage({ type: 'reset' });
  }
  lastUserSpeechAt = performance.now();
  processedSleepIntents.clear();
  appendLog(fromWakeWord ? '[wake word] Reachy detected locally.' : '[robot] Waking for a text message.');
  setConnectionState('connected');

  try {
    const backendReady = backendConnected && backendSocket?.readyState === WebSocket.OPEN
      ? Promise.resolve()
      : connectBackend();
    const wakeRobot = localSimulatorConnected
      ? localSimulatorAction('wake')
      : reachy!.wakeUp();
    await Promise.all([wakeRobot, backendReady]);
    if (generation !== conversationGeneration || interactionState !== 'waking') return;

    setConnectionState('connected');
    setInteractionState('active');
    queuedStandbyFrames = [];
    const bufferedFrames = queuedWakeFrames;
    queuedWakeFrames = [];
    for (const frame of bufferedFrames) sendBackendAudioFrame(frame);
    const messages = pendingTypedMessages;
    pendingTypedMessages = [];
    for (const message of messages) sendUserMessage(message);
    lastUserSpeechAt = performance.now();
    startInactivityTimer();
    wakeWorker?.postMessage({ type: 'reset' });
  } catch (error) {
    if (generation !== conversationGeneration) return;
    appendLog(`[chat] Could not start the conversation: ${error instanceof Error ? error.message : String(error)}`);
    if (backendSocket?.readyState === WebSocket.OPEN) backendSocket.send(JSON.stringify({ type: 'end_chat' }));
    const failedSocket = backendSocket;
    backendSocket = null;
    backendConnected = false;
    failedSocket?.close();
    backendConnectionPromise = null;
    if (backendConnectionTimer !== null) window.clearTimeout(backendConnectionTimer);
    backendConnectionTimer = null;
    backendConnectionResolve = null;
    backendConnectionReject = null;
    queuedWakeFrames = [];
    pendingTypedMessages = [];
    wakeWorker?.postMessage({ type: 'reset' });
    setInteractionState('standby');
    if (backendErrorMessage) setConnectionState('backend-error', backendErrorMessage);
    else setConnectionState('connected');
    await putReachyToSleep(reachy, 'Could not return to the sleep pose');
  }
}

function clearInactivityTimer(): void {
  if (inactivityTimer !== null) window.clearInterval(inactivityTimer);
  inactivityTimer = null;
}

function startInactivityTimer(): void {
  clearInactivityTimer();
  inactivityTimer = window.setInterval(() => {
    if (interactionState === 'active' && performance.now() - lastUserSpeechAt >= CONVERSATION_TIMEOUT_MS) {
      void requestRest(localSimulatorConnected
        ? 'No conversation activity. The simulator is returning to standby.'
        : 'No speech for five minutes. Reachy is returning to standby.');
    }
  }, 1000);
}

/**
 * Ends the backend conversation, cancels playback, and returns the robot or simulator to sleep.
 * 结束后端对话、取消语音播放，并让实体机器人或模拟器进入休眠。
 */
async function requestRest(reason: string): Promise<void> {
  if (restPromise) return restPromise;
  if (interactionState === 'standby') {
    appendLog(`[robot] ${reason}`);
    return;
  }
  const reachy = hostHandle?.reachy;
  const generation = ++conversationGeneration;
  setInteractionState('resting');
  clearInactivityTimer();
  queuedStandbyFrames = [];
  queuedWakeFrames = [];
  pendingTypedMessages = [];
  appendLog(`[robot] ${reason}`);
  cancelAudio({});
  if (backendSocket?.readyState === WebSocket.OPEN) {
    backendSocket.send(JSON.stringify({ type: 'end_chat' }));
  }
  const socket = backendSocket;
  backendSocket = null;
  backendConnected = false;
  backendErrorMessage = null;
  backendConnectionPromise = null;
  if (backendConnectionTimer !== null) window.clearTimeout(backendConnectionTimer);
  backendConnectionTimer = null;
  backendConnectionResolve = null;
  backendConnectionReject = null;
  socket?.close();

  restPromise = Promise.resolve().then(async () => {
    try {
      await putReachyToSleep(reachy ?? null, 'Could not complete the sleep motion');
    } catch (error) {
      appendLog(`[robot] Sleep transition failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (generation === conversationGeneration) {
        setInteractionState('standby');
        wakeWorker?.postMessage({ type: 'reset' });
        setConnectionState('connected');
      }
      restPromise = null;
    }
  });
  return restPromise;
}

/**
 * Adds recognized speech to the log and turns wake-word-prefixed rest requests into a rest transition.
 * 将识别出的语音写入日志，并把唤醒词后的休息指令转换为休眠流程。
 */
function handleUserTranscript(text: string): void {
  recordUserText(text);
  const normalized = text.normalize('NFKC').trim().toLocaleLowerCase();
  if (!normalized || processedSleepIntents.has(normalized) || !isSleepCommand(text)) return;
  processedSleepIntents.add(normalized);
  void requestRest('Reachy sleep command detected.');
}

function resetMicMeter(message: string): void {
  const level = document.querySelector<HTMLElement>('#mic-meter-fill');
  const label = document.querySelector<HTMLElement>('#mic-meter-label');
  if (level) level.style.width = '0%';
  if (label) label.textContent = message;
  peakMicChunkRms = 0;
  lastMicMeterUpdate = 0;
}

/**
 * Reads the active WebRTC receiver statistics for the microphone level and packet diagnostics.
 * 读取当前 WebRTC 接收器统计信息，用于显示麦克风电平和数据包诊断。
 */
async function refreshMicDiagnostics(): Promise<void> {
  const track = activeRobotMicTrack;
  if (!track) return;
  const trackState = track.muted ? 'muted' : track.enabled ? track.readyState : 'disabled';
  const peerConnection = localSimulatorConnected
    ? localSimulatorMedia?.session.rtcPeerConnection
    : hostHandle?.reachy.peerConnection;
  const receiver = peerConnection?.getReceivers().find((item) => item.track === track);
  if (!receiver) {
    setMicDetail(`WebRTC ${trackState} · receiver unavailable`);
    return;
  }

  try {
    const report = await receiver.getStats();
    if (activeRobotMicTrack !== track) return;
    let audio: RTCInboundRtpStreamStats | undefined;
    report.forEach((stat) => {
      if (stat.type === 'inbound-rtp' && (stat.kind ?? stat.mediaType) === 'audio') audio = stat;
    });
    if (!audio) {
      setMicDetail(`WebRTC ${trackState} · waiting for audio packets`);
      return;
    }
    const previous = previousMicRtp?.id === audio.id ? previousMicRtp : null;
    previousMicRtp = audio;
    const duration = (audio.totalSamplesDuration ?? 0) - (previous?.totalSamplesDuration ?? 0);
    const energy = (audio.totalAudioEnergy ?? 0) - (previous?.totalAudioEnergy ?? 0);
    const rms = previous && duration > 0 && energy >= 0 ? Math.sqrt(energy / duration) : audio.audioLevel;
    const db = rms === undefined ? 'level n/a' : rms === 0 ? 'silent' : `${Math.round(20 * Math.log10(rms))} dBFS`;
    setMicDetail(`WebRTC ${trackState} · ${audio.packetsReceived ?? 0} RTP packets · ${db}`);
  } catch {
    if (activeRobotMicTrack === track) setMicDetail(`WebRTC ${trackState} · statistics unavailable`);
  }
}

/**
 * Connects a robot/simulator mic track to PCM processing without opening the computer's browser mic.
 * 将机器人或模拟器麦克风轨接入 PCM 处理链，不直接打开电脑的浏览器麦克风。
 */
function bindRobotMicTrack(track: MediaStreamTrack | null): void {
  if (track?.readyState === 'ended') track = null;
  if (track === activeRobotMicTrack) return;

  micTrackEvents?.abort();
  micTrackEvents = null;
  if (robotMicPlayback) {
    robotMicPlayback.pause();
    robotMicPlayback.srcObject = null;
    robotMicPlayback.remove();
    robotMicPlayback = null;
  }
  robotMicSource?.disconnect();
  micProcessor?.port.close();
  micProcessor?.disconnect();
  robotMicSource = null;
  micProcessor = null;
  activeRobotMicTrack = null;
  previousMicRtp = null;
  resetMicMeter('Waiting for robot microphone');
  setMicDetail('WebRTC audio track waiting');
  if (!track || !audioContext || !micMutedSink) return;

  const stream = new MediaStream([track]);
  const source = audioContext.createMediaStreamSource(stream);
  const processor = new AudioWorkletNode(audioContext, 'reachy-mic-pcm', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCountMode: 'max',
    channelInterpretation: 'discrete',
  });
  processor.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (activeRobotMicTrack === track) sendRobotMicFrame(event.data);
  };
  source.connect(processor);
  processor.connect(micMutedSink);
  activeRobotMicTrack = track;
  robotMicSource = source;
  micProcessor = processor;

  // Keep a native media renderer active for browsers that need one to pull WebRTC audio.
  const playback = document.createElement('audio');
  playback.hidden = true;
  playback.muted = true;
  playback.autoplay = true;
  playback.srcObject = stream;
  requireRoot().append(playback);
  robotMicPlayback = playback;
  void playback.play().catch(() => {
    if (robotMicPlayback === playback) appendLog('[audio] The browser blocked the microphone media element.');
  });

  micTrackEvents = new AbortController();
  const options = { signal: micTrackEvents.signal };
  track.addEventListener('ended', () => bindRobotMicTrack(null), options);
  track.addEventListener('mute', () => { void refreshMicDiagnostics(); }, options);
  track.addEventListener('unmute', () => { void refreshMicDiagnostics(); }, options);
  void refreshMicDiagnostics();
}

function currentRobotMicTrack(handle: HostHandle): MediaStreamTrack | null {
  const receiverTracks = handle.reachy.peerConnection?.getReceivers().map((receiver) => receiver.track);
  const candidates = [handle.reachy.robotAudioTrack, ...(handle.media.robotStream?.getAudioTracks() ?? [])];
  return candidates.find((track) => track?.readyState === 'live'
    && (!receiverTracks || receiverTracks.includes(track))) ?? null;
}

function updatePlaybackCursor(): void {
  if (!audioContext) return;
  const activeEndTimes = [...playbackStates.values()]
    .filter((state) => !state.cancelled)
    .map((state) => state.endTime);
  nextAudioStartTime = Math.max(audioContext.currentTime + 0.02, ...activeEndTimes);
}

/**
 * Decodes a backend Base64 signed-16-bit PCM chunk into a Web Audio buffer.
 * 将后端 Base64 编码的有符号 16 位 PCM 数据块解码为 Web Audio 缓冲区。
 */
function decodeAudioChunk(chunk: AudioChunk): AudioBuffer | null {
  if (!audioContext || chunk.bitsPerSample !== undefined && chunk.bitsPerSample !== 16) return null;
  const channels = chunk.channels ?? 1;
  const sampleRate = chunk.sampleRate ?? 24000;
  if (!Number.isInteger(channels) || channels < 1 || !Number.isInteger(sampleRate) || sampleRate < 1) return null;

  const binary = atob(chunk.b64);
  const raw = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) raw[index] = binary.charCodeAt(index);
  const bytesPerFrame = 2 * channels;
  if (raw.byteLength === 0 || raw.byteLength % bytesPerFrame !== 0) return null;

  const frameCount = raw.byteLength / bytesPerFrame;
  const output = audioContext.createBuffer(1, frameCount, sampleRate);
  const samples = output.getChannelData(0);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let mono = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      mono += view.getInt16((frame * channels + channel) * 2, true) / 32768;
    }
    samples[frame] = mono / channels;
  }
  return output;
}

/**
 * Queues a speech chunk in order and routes it to the selected robot/simulator output track.
 * 按顺序排队语音数据块，并将其路由到所选机器人或模拟器的输出音轨。
 */
function playAudioChunk(chunk: AudioChunk): void {
  if (cancelledResponseIds.has(chunk.responseId)) return;
  if (!robotAudioEnabled || !audioContext || !speakerDestination || audioContext.state !== 'running') {
    if (pendingAudioChunks.length < 120) pendingAudioChunks.push(chunk);
    else appendLog('[audio] Speech queue is full; enable robot audio and reconnect before trying again.');
    return;
  }

  const buffer = decodeAudioChunk(chunk);
  if (!buffer) {
    appendLog('[audio] Ignored an unsupported or malformed speech chunk.');
    return;
  }

  let state = playbackStates.get(chunk.responseId);
  if (!state) {
    state = { sources: new Set(), started: false, cancelled: false, lastSource: null, endTime: audioContext.currentTime };
    playbackStates.set(chunk.responseId, state);
  }
  if (!state.started) {
    state.started = true;
    sendTtsPlayback(chunk.responseId, 'started');
  }

  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.connect(speakerDestination);
  const startTime = Math.max(nextAudioStartTime, audioContext.currentTime + 0.02);
  const endTime = startTime + buffer.duration;
  source.start(startTime);
  nextAudioStartTime = endTime;
  state.endTime = endTime;
  state.sources.add(source);
  if (chunk.last) state.lastSource = source;
  source.onended = () => {
    state?.sources.delete(source);
    if (!state || state.cancelled || state.lastSource !== source) return;
    sendTtsPlayback(chunk.responseId, 'finished');
    playbackStates.delete(chunk.responseId);
    cancelledResponseIds.delete(chunk.responseId);
    updatePlaybackCursor();
  };
}

function receiveAudioChunk(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  const chunk = value as Partial<AudioChunk>;
  if (typeof chunk.b64 !== 'string' || !Number.isInteger(chunk.responseId)) {
    appendLog('[audio] Received an invalid speech chunk.');
    return;
  }
  playAudioChunk(chunk as AudioChunk);
}

function cancelAudio(value: unknown): void {
  const data = typeof value === 'object' && value !== null ? value as { responseIds?: unknown } : {};
  const explicitIds = Array.isArray(data.responseIds)
    ? data.responseIds.filter((id): id is number => Number.isInteger(id))
    : [];
  const ids = explicitIds.length > 0
    ? explicitIds
    : [...new Set([
        ...playbackStates.keys(),
        ...pendingAudioChunks.map((chunk) => chunk.responseId),
      ])];

  for (const responseId of ids) {
    cancelledResponseIds.add(responseId);
    pendingAudioChunks = pendingAudioChunks.filter((chunk) => chunk.responseId !== responseId);
    const state = playbackStates.get(responseId);
    if (!state) continue;
    state.cancelled = true;
    for (const source of state.sources) {
      try { source.stop(); } catch { /* It may already have ended. */ }
    }
    if (state.started) sendTtsPlayback(responseId, 'interrupted');
    playbackStates.delete(responseId);
  }
  updatePlaybackCursor();
}

/**
 * Enables the physical robot's mic and outgoing speech track through the Reachy SDK.
 * 通过 Reachy SDK 启用实体机器人的麦克风和语音输出音轨。
 */
async function enableRobotAudio(): Promise<void> {
  if (robotAudioEnabled) {
    await stopRobotAudio();
    return;
  }
  if (localSimulatorConnected) {
    await enableLocalSimulatorAudio();
    return;
  }
  const handle = hostHandle;
  if (!handle) return;
  setAudioStatus('Starting robot audio…');

  let context: AudioContext | null = null;
  try {
    await ensureWakeWorker();
    context = new AudioContext();
    audioContext = context;
    await context.resume();
    await context.audioWorklet.addModule(micProcessorUrl);
    if (audioContext !== context) return;

    micMutedSink = context.createGain();
    micMutedSink.gain.value = 0;
    micMutedSink.connect(context.destination);

    sentMicFrames = 0;
    resetMicMeter('Waiting for robot microphone');
    setMicDetail('WebRTC audio track waiting');
    audioSessionEvents = new AbortController();
    const options = { signal: audioSessionEvents.signal };
    const updateMicTrack = () => {
      try {
        bindRobotMicTrack(currentRobotMicTrack(handle));
      } catch (error) {
        setMicDetail('Could not attach the robot microphone');
        appendLog(`[audio] ${error instanceof Error ? error.message : String(error)}`);
      }
    };
    handle.reachy.addEventListener('audioTrack', updateMicTrack, options);
    handle.reachy.addEventListener('sessionReconnecting', () => bindRobotMicTrack(null), options);
    handle.reachy.addEventListener('sessionReconnected', updateMicTrack, options);
    handle.reachy.addEventListener('sessionStopped', () => bindRobotMicTrack(null), options);
    updateMicTrack();

    speakerDestination = context.createMediaStreamDestination();
    const speakerTrack = speakerDestination.stream.getAudioTracks()[0];
    const speakerSupported = await handle.reachy.setOutgoingAudioTrack(speakerTrack);
    if (audioContext !== context) return;
    robotAudioEnabled = true;
    if (backendErrorMessage) setConnectionState('backend-error', backendErrorMessage);
    else setConnectionState('connected');
    setAudioStatus(speakerSupported
      ? 'Robot audio enabled · local wake word ready'
      : 'Robot mic enabled · local wake word ready; speaker unavailable', !speakerSupported);
    micStatsTimer = window.setInterval(() => { void refreshMicDiagnostics(); }, 1000);

    const queued = pendingAudioChunks;
    pendingAudioChunks = [];
    for (const chunk of queued) playAudioChunk(chunk);
  } catch (error) {
    if (context && audioContext !== context) return;
    await stopRobotAudio();
    const message = error instanceof Error ? error.message : String(error);
    setAudioStatus(`Could not enable robot audio: ${message}`, true);
    appendLog(`[audio] ${message}`);
  }
}

/**
 * Starts local wake-word processing and opens the simulator's bidirectional GStreamer WebRTC audio.
 * 启动本地唤醒词处理，并打开模拟器的双向 GStreamer WebRTC 音频。
 */
async function enableLocalSimulatorAudio(): Promise<void> {
  setAudioStatus('Starting simulator audio…');
  let context: AudioContext | null = null;
  try {
    await ensureWakeWorker();
    context = new AudioContext();
    audioContext = context;
    await context.resume();
    await context.audioWorklet.addModule(micProcessorUrl);
    if (audioContext !== context) return;

    micMutedSink = context.createGain();
    micMutedSink.gain.value = 0;
    micMutedSink.connect(context.destination);
    speakerDestination = context.createMediaStreamDestination();
    resetMicMeter('Waiting for simulator microphone');
    setMicDetail('Local simulator WebRTC audio track waiting');

    const outgoingTrack = speakerDestination.stream.getAudioTracks()[0];
    if (!outgoingTrack) throw new Error('Could not create the simulator speaker audio track.');
    const media = await connectLocalSimulatorMedia(outgoingTrack);
    if (audioContext !== context) {
      media.close();
      return;
    }

    localSimulatorMedia = media;
    robotAudioEnabled = true;
    bindRobotMicTrack(media.audioTrack);
    setConnectionState(backendErrorMessage ? 'backend-error' : 'connected', backendErrorMessage ?? undefined);
    setAudioStatus('Simulator mic & speaker enabled · local wake word ready');
    micStatsTimer = window.setInterval(() => { void refreshMicDiagnostics(); }, 1000);

    const queued = pendingAudioChunks;
    pendingAudioChunks = [];
    for (const chunk of queued) playAudioChunk(chunk);
  } catch (error) {
    if (context && audioContext !== context) return;
    await stopRobotAudio();
    const message = error instanceof Error ? error.message : String(error);
    setAudioStatus(`Could not enable simulator audio: ${message}`, true);
    appendLog(`[audio] ${message}`);
  }
}

/**
 * Stops mic processing and playback, closes simulator media, and releases Web Audio resources.
 * 停止麦克风处理和播放、关闭模拟器媒体会话，并释放 Web Audio 资源。
 */
async function stopRobotAudio(): Promise<void> {
  setAudioStatus(localSimulatorConnected ? 'Stopping simulator audio…' : 'Stopping robot audio…');
  robotAudioEnabled = false;
  queuedStandbyFrames = [];
  if (interactionState === 'waking') queuedWakeFrames = [];
  wakeWorker?.postMessage({ type: 'reset' });
  if (micStatsTimer !== null) window.clearInterval(micStatsTimer);
  micStatsTimer = null;
  audioSessionEvents?.abort();
  audioSessionEvents = null;
  bindRobotMicTrack(null);
  localSimulatorMedia?.close();
  localSimulatorMedia = null;
  resetMicMeter(localSimulatorConnected ? 'Simulator mic input waiting' : 'Mic input waiting');
  setMicDetail(localSimulatorConnected ? 'Local simulator WebRTC input waiting' : 'WebRTC input waiting');
  for (const [responseId, state] of playbackStates) {
    state.cancelled = true;
    for (const source of state.sources) {
      try { source.stop(); } catch { /* It may already have ended. */ }
    }
    if (state.started) sendTtsPlayback(responseId, 'interrupted');
  }
  playbackStates.clear();
  pendingAudioChunks = [];
  nextAudioStartTime = 0;

  try { micMutedSink?.disconnect(); } catch { /* Already disconnected. */ }
  const context = audioContext;
  audioContext = null;
  speakerDestination?.stream.getTracks().forEach((track) => track.stop());
  micMutedSink = null;
  speakerDestination = null;
  try { await hostHandle?.reachy.setOutgoingAudioTrack(null); } catch { /* Session may already be closing. */ }
  if (context && context.state !== 'closed') await context.close();
  setAudioStatus(localSimulatorConnected ? 'Simulator audio off' : 'Robot audio off');
  if (!hostReady) setConnectionState('robot-error');
  else if (backendErrorMessage) setConnectionState('backend-error', backendErrorMessage);
  else setConnectionState('connected');
}

/**
 * Dispatches backend status, transcript, response, audio, and conversation lifecycle events.
 * 分发后端状态、转写、回复、音频及对话生命周期事件。
 */
function handleBackendMessage(payload: ChatPayload): void {
  const { type, data } = payload;
  if (type === 'proxy_status' && data === 'connected') {
    backendConnected = true;
    backendErrorMessage = null;
    setConnectionState('connected');
    backendConnectionResolve?.();
    backendConnectionResolve = null;
    backendConnectionReject = null;
    backendConnectionPromise = null;
    appendLog('[backend] Connected to chat backend.');
  } else if (type === 'proxy_error') {
    backendConnected = false;
    const message = typeof data === 'string' ? data : 'Connection failed.';
    backendErrorMessage = message;
    setConnectionState('backend-error', message);
    backendConnectionReject?.(new Error(message));
    backendConnectionResolve = null;
    backendConnectionReject = null;
    backendConnectionPromise = null;
    appendLog(`[backend] ${message}`);
  } else if (type === 'user_utt' && typeof data === 'string') {
    handleUserTranscript(data);
  } else if (type === 'message' && typeof data === 'object' && data !== null) {
    const message = data as { role?: unknown; content?: unknown };
    if (message.role === 'user' && typeof message.content === 'string') handleUserTranscript(message.content);
  } else if (type === 'audio_chunk') {
    receiveAudioChunk(data);
  } else if (type === 'cancel_audio') {
    cancelAudio(data);
  } else if (type === 'stream_status' && typeof data === 'object' && data !== null) {
    const status = (data as { status?: unknown }).status;
    if (status === 'paused') backendListeningAllowed = false;
    else if (status === 'active') backendListeningAllowed = true;
  } else if (type === 'llm_response') {
    const text = typeof data === 'object' && data !== null
      ? (data as { text?: unknown }).text
      : data;
    if (typeof text === 'string' && text.trim()) appendLog(`Reachy: ${text}`);
  } else if (type === 'robot_action') {
    const action = typeof data === 'object' && data !== null
      ? data as { kind?: unknown; value?: unknown }
      : {};
    appendLog(`[robot action] ${String(action.kind ?? 'action')}: ${String(action.value ?? '')}`);
  } else if (type === 'chat_ended') {
    appendLog('[backend] The backend ended this conversation.');
    if (interactionState === 'active') void requestRest('Backend ended the conversation.');
  }
}

/**
 * Opens the local chat WebSocket proxy and resolves only after backend setup succeeds.
 * 连接本地聊天 WebSocket 代理，并在后端初始化成功后才完成连接 Promise。
 */
function connectBackend(): Promise<void> {
  if (backendConnected && backendSocket?.readyState === WebSocket.OPEN) return Promise.resolve();
  if (backendConnectionPromise) return backendConnectionPromise;
  backendSocket?.close();
  backendConnected = false;
  backendListeningAllowed = true;
  cancelledResponseIds.clear();
  pendingAudioChunks = [];
  setConnectionState('connecting', 'Signing in to the chat backend…');

  let resolveConnection!: () => void;
  let rejectConnection!: (error: Error) => void;
  const connectionPromise = new Promise<void>((resolve, reject) => {
    resolveConnection = resolve;
    rejectConnection = reject;
  });
  backendConnectionPromise = connectionPromise;
  backendConnectionResolve = () => {
    if (backendConnectionTimer !== null) window.clearTimeout(backendConnectionTimer);
    backendConnectionTimer = null;
    backendConnectionResolve = null;
    backendConnectionReject = null;
    backendConnectionPromise = null;
    resolveConnection();
  };
  backendConnectionReject = (error) => {
    if (backendConnectionTimer !== null) window.clearTimeout(backendConnectionTimer);
    backendConnectionTimer = null;
    backendConnectionResolve = null;
    backendConnectionReject = null;
    backendConnectionPromise = null;
    rejectConnection(error);
  };
  backendConnectionTimer = window.setTimeout(() => {
    const error = new Error('Timed out while connecting to the chat backend.');
    backendErrorMessage = error.message;
    setConnectionState('backend-error', error.message);
    backendConnectionReject?.(error);
    backendSocket?.close();
  }, 20_000);

  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${scheme}//${window.location.host}/chat-ws`);
  backendSocket = socket;

  socket.addEventListener('open', () => {
    appendLog('[backend] Connecting to chat backend…');
  });
  socket.addEventListener('message', (event) => {
    try {
      handleBackendMessage(JSON.parse(String(event.data)) as ChatPayload);
    } catch {
      appendLog('[backend] Received an unreadable response.');
    }
  });
  socket.addEventListener('error', () => {
    backendConnected = false;
    const error = new Error('Could not connect to the chat backend.');
    backendErrorMessage = error.message;
    setConnectionState('backend-error', error.message);
    backendConnectionReject?.(error);
  });
  socket.addEventListener('close', () => {
    if (backendSocket !== socket) return;
    backendConnected = false;
    const error = new Error('The chat connection closed. You can reconnect.');
    backendErrorMessage = error.message;
    if (hostHandle || localSimulatorConnected) setConnectionState('backend-error', error.message);
    backendConnectionReject?.(error);
  });
  return connectionPromise;
}

function submitMessage(event: SubmitEvent): void {
  event.preventDefault();
  const input = document.querySelector<HTMLTextAreaElement>('#message-input');
  if (!input || !hostReady) return;
  const text = input.value.trim();
  if (!text || text.length > 4000) return;

  input.value = '';
  input.style.height = 'auto';
  input.focus();
  void startConversation(text);
}

/**
 * Connects to a robot selected through Host Shell and initializes the embedded chat app.
 * 连接通过 Host Shell 选择的机器人，并初始化嵌入式聊天应用。
 */
export async function bootEmbed(): Promise<void> {
  renderShell();
  setConnectionState('connecting');
  try {
    hostHandle = await connectToHost();
    const connectedHost = hostHandle;
    setConnectionState('connected', `Connected as ${hostHandle.userName ?? 'Hugging Face user'}; preparing local wake-word standby…`);
    appendLog(`[robot] Connected to Reachy Mini${hostHandle.hostName ? ` via ${hostHandle.hostName}` : ''}.`);
    setInteractionState('standby');
    hostHandle.onLeave(async () => {
      conversationGeneration += 1;
      clearInactivityTimer();
      backendConnectionReject?.(new Error('Robot session ended.'));
      await stopRobotAudio();
      if (backendSocket?.readyState === WebSocket.OPEN) {
        backendSocket.send(JSON.stringify({ type: 'end_chat' }));
      }
      backendSocket?.close();
      backendSocket = null;
      backendConnected = false;
      backendErrorMessage = null;
      hostReady = false;
      hostHandle = null;
      wakeWorker?.terminate();
      wakeWorker = null;
      wakeWorkerReady = null;
      setConnectionState('left');
    });
    await putReachyToSleep(connectedHost.reachy, 'Could not enter standby pose');
    if (hostHandle !== connectedHost) return;
    hostReady = true;
    setConnectionState('connected');
    void connectBackend().catch(() => undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setConnectionState('robot-error', `Robot connection did not start: ${message}`);
    appendLog(`[robot] ${message}`);
  }
}

/**
 * Calls the same-origin Vite API to wake or sleep the local simulator.
 * 通过同源 Vite API 唤醒或休眠本地模拟器。
 */
async function localSimulatorAction(action: 'wake' | 'sleep'): Promise<void> {
  const response = await fetch(`/api/local-simulator/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  let result: { error?: string } = {};
  try {
    result = await response.json() as { error?: string };
  } catch {
    // Keep a useful fallback if the local route returned a non-JSON error.
  }
  if (!response.ok) throw new Error(result.error ?? `Local simulator ${action} failed (HTTP ${response.status}).`);
}

/**
 * Verifies the local daemon, initializes simulator mode, and connects the chat backend.
 * 验证本地 daemon、初始化模拟器模式并连接聊天后端。
 */
export async function bootLocalSimulator(): Promise<void> {
  renderShell();
  setConnectionState('connecting', 'Checking for a local Reachy Mini Simulator…');
  try {
    const response = await fetch('/api/local-simulator', { cache: 'no-store' });
    const simulator = await response.json() as { available?: boolean; name?: string; mediaEnabled?: boolean };
    if (!response.ok || !simulator.available) {
      throw new Error('No running local Reachy Mini Simulator was found. Start the simulator and try again.');
    }

    localSimulatorConnected = true;
    localSimulatorMediaAvailable = simulator.mediaEnabled === true;
    const audioControl = document.querySelector<HTMLElement>('.audio-control');
    if (audioControl) audioControl.hidden = false;
    const subtitle = document.querySelector<HTMLElement>('.subtitle');
    if (subtitle) subtitle.textContent = localSimulatorMediaAvailable
      ? 'Enable simulator audio to speak, or type a message.'
      : 'Type a message to wake the local simulator.';
    const footer = document.querySelector<HTMLElement>('.app-footer');
    if (footer) footer.textContent = localSimulatorMediaAvailable
      ? 'Simulator audio streams over the local GStreamer WebRTC server. The browser receives the simulator microphone and sends assistant voice to its speaker.'
      : 'Simulator daemon media is disabled. Restart it without --no-media to enable microphone and speaker streaming.';
    const hint = document.querySelector<HTMLElement>('.form-hint');
    if (hint) hint.textContent = 'A message wakes the simulator from standby · Enter to send · Shift + Enter for a new line';
    const emptyMessage = document.querySelector<HTMLElement>('#empty-state span:last-child');
    if (emptyMessage) emptyMessage.textContent = localSimulatorMediaAvailable
      ? 'Enable simulator audio for wake-word voice chat, or type a message.'
      : 'Type a message to wake the local simulator and start chatting.';
    setAudioStatus(localSimulatorMediaAvailable ? 'Simulator audio off' : 'Simulator media disabled (--no-media)', !localSimulatorMediaAvailable);

    setInteractionState('standby');
    const simulatorName = simulator.name || 'Reachy Mini Simulator';
    setConnectionState('connected', `${simulatorName} found on this computer.`);
    appendLog(`[robot] Connected to local ${simulatorName}.`);
    try {
      await localSimulatorAction('sleep');
    } catch (error) {
      appendLog(`[robot] Simulator connected, but could not enter standby: ${error instanceof Error ? error.message : String(error)}`);
    }
    hostReady = true;
    setConnectionState('connected');
    void connectBackend().catch(() => undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setConnectionState('robot-error', message);
    appendLog(`[robot] ${message}`);
  }
}
