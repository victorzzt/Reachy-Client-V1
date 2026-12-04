import { connectToHost } from '@pollen-robotics/reachy-mini-sdk/host/embed';
import micProcessorUrl from './mic-pcm-processor.js?url&no-inline';
import './style.css';

type ChatPayload = {
  type?: string;
  data?: unknown;
};

type HostHandle = Awaited<ReturnType<typeof connectToHost>>;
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

const root = document.querySelector<HTMLDivElement>('#root');
const seenUserMessages = new Set<string>();
let backendSocket: WebSocket | null = null;
let backendConnected = false;
let hostHandle: HostHandle | null = null;
let audioContext: AudioContext | null = null;
let robotMicSource: MediaStreamAudioSourceNode | null = null;
let micProcessor: AudioWorkletNode | null = null;
let micMutedSink: GainNode | null = null;
let speakerDestination: MediaStreamAudioDestinationNode | null = null;
let robotAudioEnabled = false;
let backendListeningAllowed = true;
let sentMicFrames = 0;
let lastMicMeterUpdate = 0;
let nextAudioStartTime = 0;
let pendingAudioChunks: AudioChunk[] = [];
const playbackStates = new Map<number, PlaybackState>();
const cancelledResponseIds = new Set<number>();

function requireRoot(): HTMLDivElement {
  if (!root) throw new Error('Missing #root element');
  return root;
}

function renderShell(): void {
  requireRoot().innerHTML = `
    <main class="app-shell">
      <header class="app-header">
        <div class="brand-mark" aria-hidden="true">💬</div>
        <div class="brand-copy">
          <p class="eyebrow">POLLEN ROBOTICS · REACHY MINI</p>
          <h1>Reachy Chat</h1>
          <p class="subtitle">A text window into your Reachy conversation.</p>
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
            <span>Connect a robot, then send a message below.</span>
          </div>
        </div>
        <form class="message-form" id="message-form">
          <label class="sr-only" for="message-input">Message Reachy</label>
          <textarea id="message-input" name="message" rows="1" maxlength="4000" placeholder="Write a message…" autocomplete="off" disabled></textarea>
          <button class="send-button" type="submit" disabled>
            <span>Send</span><span aria-hidden="true">↗</span>
          </button>
        </form>
        <p class="form-hint">Enter to send · Shift + Enter for a new line</p>
      </section>
      <footer class="app-footer">Enable robot audio for spoken conversation · The app uses Reachy's mic, not your laptop mic.</footer>
    </main>
  `;

  document.querySelector<HTMLButtonElement>('#clear-log')?.addEventListener('click', clearLog);
  document.querySelector<HTMLButtonElement>('#backend-retry')?.addEventListener('click', connectBackend);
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
    connected: 'Robot and chat backend connected',
    'backend-error': 'Chat backend unavailable',
    'robot-error': 'Robot connection failed',
    left: 'Robot session ended',
  };
  title.textContent = labels[state];
  description.textContent = detail ?? (
    state === 'connecting'
      ? 'Waiting for the robot and chat backend.'
      : state === 'connected'
        ? 'You can send a text message.'
        : state === 'left'
          ? 'Select a robot again from the host window to start another session.'
          : state === 'robot-error'
            ? 'Return to the host window and select an online robot.'
          : 'Check src/chat/.env, then reconnect the chat backend.'
  );
  if (retry) retry.hidden = state !== 'backend-error';
  if (audioButton) audioButton.hidden = state !== 'connected';
  input.disabled = state !== 'connected';
  send.disabled = state !== 'connected';
}

function setAudioStatus(message: string, isError = false): void {
  const status = document.querySelector<HTMLElement>('#audio-status');
  const button = document.querySelector<HTMLButtonElement>('#audio-enable');
  if (status) {
    status.textContent = message;
    status.classList.toggle('error', isError);
  }
  if (button) {
    button.disabled = message === 'Starting robot audio…';
    button.textContent = robotAudioEnabled ? 'Disable robot audio' : 'Enable robot mic & voice';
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
  empty.innerHTML = '<span class="empty-icon" aria-hidden="true">✦</span><strong>Your conversation will appear here</strong><span>Connect a robot, then send a message below.</span>';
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

function sendRobotMicFrame(buffer: ArrayBuffer): void {
  const bytes = new Uint8Array(buffer);
  const pcm = new Int16Array(buffer);
  let sumSquares = 0;
  for (const sample of pcm) {
    const normalized = sample / 32768;
    sumSquares += normalized * normalized;
  }
  const rms = pcm.length ? Math.sqrt(sumSquares / pcm.length) : 0;
  const now = performance.now();
  if (now - lastMicMeterUpdate >= 250) {
    const level = document.querySelector<HTMLElement>('#mic-meter-fill');
    const label = document.querySelector<HTMLElement>('#mic-meter-label');
    if (level) level.style.width = `${Math.min(100, Math.max(rms > 0.001 ? 2 : 0, rms * 500))}%`;
    if (label) {
      const route = !backendConnected ? 'backend disconnected' : !backendListeningAllowed ? 'backend paused' : `${sentMicFrames} chunks sent`;
      label.textContent = `Mic ${Math.round(rms * 100)}% · ${route}`;
    }
    lastMicMeterUpdate = now;
  }

  if (!robotAudioEnabled || !backendListeningAllowed || !backendConnected
    || backendSocket?.readyState !== WebSocket.OPEN) return;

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

function updatePlaybackCursor(): void {
  if (!audioContext) return;
  const activeEndTimes = [...playbackStates.values()]
    .filter((state) => !state.cancelled)
    .map((state) => state.endTime);
  nextAudioStartTime = Math.max(audioContext.currentTime + 0.02, ...activeEndTimes);
}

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

async function enableRobotAudio(): Promise<void> {
  if (robotAudioEnabled) {
    await stopRobotAudio();
    return;
  }
  if (!hostHandle || !backendConnected) return;
  setAudioStatus('Starting robot audio…');

  try {
    audioContext = new AudioContext();
    await audioContext.resume();
    await audioContext.audioWorklet.addModule(micProcessorUrl);

    const robotStream = hostHandle.media.robotStream;
    const robotMicTrack = robotStream?.getAudioTracks()[0] ?? hostHandle.reachy.robotAudioTrack;
    if (!robotMicTrack) throw new Error('Reachy Mini did not provide a microphone audio track.');
    robotMicTrack.addEventListener('mute', () => appendLog('[audio] Reachy microphone track is muted.'));
    robotMicTrack.addEventListener('unmute', () => appendLog('[audio] Reachy microphone track resumed.'));
    robotMicTrack.addEventListener('ended', () => appendLog('[audio] Reachy microphone track ended.'));

    robotMicSource = audioContext.createMediaStreamSource(new MediaStream([robotMicTrack]));
    micProcessor = new AudioWorkletNode(audioContext, 'reachy-mic-pcm', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    });
    micProcessor.port.onmessage = (event: MessageEvent<ArrayBuffer>) => sendRobotMicFrame(event.data);
    micMutedSink = audioContext.createGain();
    micMutedSink.gain.value = 0;
    robotMicSource.connect(micProcessor);
    micProcessor.connect(micMutedSink);
    micMutedSink.connect(audioContext.destination);

    speakerDestination = audioContext.createMediaStreamDestination();
    const speakerTrack = speakerDestination.stream.getAudioTracks()[0];
    const speakerSupported = await hostHandle.reachy.setOutgoingAudioTrack(speakerTrack);
    robotAudioEnabled = true;
    setConnectionState('connected');
    setAudioStatus(speakerSupported
      ? 'Robot mic + speaker audio enabled'
      : 'Robot mic enabled; this robot has no speaker audio channel', !speakerSupported);
    sentMicFrames = 0;
    lastMicMeterUpdate = 0;
    appendLog('[audio] Streaming Reachy Mini microphone audio to the chat backend.');

    const queued = pendingAudioChunks;
    pendingAudioChunks = [];
    for (const chunk of queued) playAudioChunk(chunk);
  } catch (error) {
    await stopRobotAudio();
    const message = error instanceof Error ? error.message : String(error);
    setAudioStatus(`Could not enable robot audio: ${message}`, true);
    appendLog(`[audio] ${message}`);
  }
}

async function stopRobotAudio(): Promise<void> {
  robotAudioEnabled = false;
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

  try { robotMicSource?.disconnect(); } catch { /* Already disconnected. */ }
  try { micProcessor?.disconnect(); } catch { /* Already disconnected. */ }
  try { micMutedSink?.disconnect(); } catch { /* Already disconnected. */ }
  try { await hostHandle?.reachy.setOutgoingAudioTrack(null); } catch { /* Session may already be closing. */ }
  speakerDestination?.stream.getTracks().forEach((track) => track.stop());
  const context = audioContext;
  audioContext = null;
  robotMicSource = null;
  micProcessor = null;
  micMutedSink = null;
  speakerDestination = null;
  if (context && context.state !== 'closed') await context.close();
  setAudioStatus('Robot audio off');
  setConnectionState(backendConnected ? 'connected' : 'backend-error');
}

function handleBackendMessage(payload: ChatPayload): void {
  const { type, data } = payload;
  if (type === 'proxy_status' && data === 'connected') {
    backendConnected = true;
    setConnectionState('connected');
    appendLog('[backend] Connected to chat backend.');
  } else if (type === 'proxy_error') {
    backendConnected = false;
    setConnectionState('backend-error', typeof data === 'string' ? data : undefined);
    appendLog(`[backend] ${typeof data === 'string' ? data : 'Connection failed.'}`);
  } else if (type === 'user_utt' && typeof data === 'string') {
    recordUserText(data);
  } else if (type === 'message' && typeof data === 'object' && data !== null) {
    const message = data as { role?: unknown; content?: unknown };
    if (message.role === 'user' && typeof message.content === 'string') recordUserText(message.content);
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
  }
}

function connectBackend(): void {
  backendSocket?.close();
  backendConnected = false;
  backendListeningAllowed = true;
  cancelledResponseIds.clear();
  pendingAudioChunks = [];
  setConnectionState('connecting', 'Signing in to the chat backend…');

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
    setConnectionState('backend-error');
  });
  socket.addEventListener('close', () => {
    if (backendSocket !== socket) return;
    backendConnected = false;
    if (hostHandle) setConnectionState('backend-error', 'The chat connection closed. You can reconnect.');
  });
}

function submitMessage(event: SubmitEvent): void {
  event.preventDefault();
  const input = document.querySelector<HTMLTextAreaElement>('#message-input');
  if (!input || !backendConnected || backendSocket?.readyState !== WebSocket.OPEN) return;
  const text = input.value.trim();
  if (!text || text.length > 4000) return;

  recordUserText(text);
  backendSocket.send(JSON.stringify({ type: 'transcription', data: text, time: Date.now() / 1000 }));
  input.value = '';
  input.style.height = 'auto';
  input.focus();
}

export async function bootEmbed(): Promise<void> {
  renderShell();
  setConnectionState('connecting');
  try {
    hostHandle = await connectToHost();
    setConnectionState('connecting', `Connected as ${hostHandle.userName ?? 'Hugging Face user'}; starting chat…`);
    appendLog(`[robot] Connected to Reachy Mini${hostHandle.hostName ? ` via ${hostHandle.hostName}` : ''}.`);
    hostHandle.onLeave(async () => {
      await stopRobotAudio();
      if (backendSocket?.readyState === WebSocket.OPEN) {
        backendSocket.send(JSON.stringify({ type: 'end_chat' }));
      }
      backendSocket?.close();
      backendSocket = null;
      backendConnected = false;
      hostHandle = null;
      setConnectionState('left');
    });
    connectBackend();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setConnectionState('robot-error', `Robot connection did not start: ${message}`);
    appendLog(`[robot] ${message}`);
  }
}
