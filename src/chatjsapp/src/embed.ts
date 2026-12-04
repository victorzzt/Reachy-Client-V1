import { connectToHost } from '@pollen-robotics/reachy-mini-sdk/host/embed';
import './style.css';

type ChatPayload = {
  type?: string;
  data?: unknown;
};

type HostHandle = Awaited<ReturnType<typeof connectToHost>>;

const root = document.querySelector<HTMLDivElement>('#root');
const seenUserMessages = new Set<string>();
let backendSocket: WebSocket | null = null;
let backendConnected = false;
let hostHandle: HostHandle | null = null;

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
      <footer class="app-footer">Text chat · Backend conversation events appear in this log.</footer>
    </main>
  `;

  document.querySelector<HTMLButtonElement>('#clear-log')?.addEventListener('click', clearLog);
  document.querySelector<HTMLButtonElement>('#backend-retry')?.addEventListener('click', connectBackend);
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
  input.disabled = state !== 'connected';
  send.disabled = state !== 'connected';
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
    hostHandle.onLeave(() => {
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
