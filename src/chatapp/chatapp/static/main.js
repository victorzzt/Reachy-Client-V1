/**
 * Drives the Python chat page: renders conversation events, refreshes robot status, and sends text.
 * 驱动 Python 聊天页面：渲染对话事件、更新机器人状态并发送文本。
 */
const $ = (selector) => document.querySelector(selector);
const logWindow = $('#log-window');
const emptyState = $('#empty-state');
const form = $('#message-form');
const input = $('#message-input');
const sendButton = $('.send-button');
const seenEvents = new Set();

/**
 * Renders one user, assistant, or system entry and suppresses duplicate event IDs.
 * 渲染一条用户、助手或系统日志，并按事件 ID 去重。
 */
function appendLog(text, id = null) {
  if (id !== null && seenEvents.has(id)) return;
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return;
  if (id !== null) seenEvents.add(id);
  emptyState.hidden = true;

  const entry = document.createElement('article');
  const match = trimmed.match(/^(You|Reachy):\s*([\s\S]*)$/);
  const role = match?.[1] === 'You' ? 'user' : match?.[1] === 'Reachy' ? 'assistant' : 'system';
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
  logWindow.append(entry);
  logWindow.scrollTop = logWindow.scrollHeight;
}

/**
 * Maps the backend status payload onto the robot label and connection indicators.
 * 将后端状态映射到机器人名称、聊天状态和连接指示器。
 */
function applyStatus(status) {
  const indicator = $('#connection-status');
  const label = $('#connection-label');
  const state = status.chat_state || 'starting';
  $('#robot-name').textContent = status.robot_name || 'Reachy Mini';
  $('#chat-state').textContent = state === 'active'
    ? 'Conversation active'
    : state === 'connecting'
      ? 'Connecting to conversation…'
      : state === 'standby'
        ? 'Connected · listening for “Reachy”'
        : state === 'starting'
          ? 'Starting chat engine…'
          : state;
  indicator.classList.toggle('connected', status.robot_connected);
  indicator.classList.toggle('error', !status.robot_connected && state !== 'starting');
  label.textContent = status.robot_connected ? 'Robot connected' : 'Connecting to robot…';
  $('.robot-pulse').style.background = status.robot_connected ? '#70a678' : '#d1a556';
}

async function refreshStatus() {
  try {
    const response = await fetch('./api/status', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    applyStatus(await response.json());
  } catch {
    applyStatus({ robot_connected: false, chat_state: 'unavailable' });
  }
}

async function loadHistory() {
  try {
    const response = await fetch('./api/history', { cache: 'no-store' });
    if (!response.ok) return 0;
    const history = await response.json();
    for (const event of history.events || []) appendLog(event.data, event.id);
    return history.cursor || 0;
  } catch {
    return 0;
  }
}

/**
 * Loads stored history, then follows new log events through Server-Sent Events.
 * 先载入历史记录，再通过 Server-Sent Events 接收新增日志。
 */
async function connectLogStream() {
  const cursor = await loadHistory();
  const stream = new EventSource(`./api/events?after=${cursor}`);
  stream.onmessage = (message) => {
    try {
      const event = JSON.parse(message.data);
      if (event.kind === 'log') appendLog(event.data, event.id);
    } catch {
      // Ignore malformed or partial events; EventSource reconnects automatically.
    }
  };
}

/**
 * Posts the trimmed text to the Python chat API and restores the form after completion.
 * 将去除首尾空白的文本提交给 Python 聊天 API，并在请求后恢复表单状态。
 */
async function sendMessage() {
  const text = input.value.trim();
  if (!text) return;
  sendButton.disabled = true;
  try {
    const response = await fetch('./api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.detail || `HTTP ${response.status}`);
    input.value = '';
    input.style.height = 'auto';
    input.focus();
  } catch (error) {
    appendLog(`[web] ${error.message}`);
  } finally {
    sendButton.disabled = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  sendMessage();
});

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage();
  }
});

input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
});

$('#clear-log').addEventListener('click', () => {
  for (const entry of logWindow.querySelectorAll('.log-entry')) entry.remove();
  emptyState.hidden = false;
});

refreshStatus();
setInterval(refreshStatus, 2500);
connectLogStream();
