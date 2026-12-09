/**
 * Polls the local Vite API and renders a connection card for a running simulator.
 * 轮询本地 Vite API，并为运行中的模拟器显示连接卡片。
 */
import './local-simulator-picker.css';

type LocalSimulator = {
  available?: boolean;
  name?: string;
  version?: string | null;
  mediaEnabled?: boolean;
};

let pollTimer: number | null = null;

/**
 * Refreshes or hides the simulator card using the daemon's current status.
 * 根据 daemon 当前状态刷新或隐藏模拟器卡片。
 */
async function refreshLocalSimulator(): Promise<void> {
  const panel = document.querySelector<HTMLDivElement>('#local-simulator-picker');
  if (!panel || new URLSearchParams(window.location.search).get('localSimulator') === '1') return;

  try {
    const response = await fetch('/api/local-simulator', { cache: 'no-store' });
    if (!response.ok) throw new Error('Discovery unavailable');
    const simulator = await response.json() as LocalSimulator;
    if (!simulator.available) {
      panel.hidden = true;
      return;
    }

    panel.hidden = false;
    panel.replaceChildren();
    const card = document.createElement('section');
    card.className = 'local-simulator-card';
    const copy = document.createElement('div');
    copy.className = 'local-simulator-copy';
    const eyebrow = document.createElement('span');
    eyebrow.className = 'local-simulator-eyebrow';
    eyebrow.textContent = 'LOCAL SIMULATOR';
    const title = document.createElement('strong');
    title.textContent = simulator.name || 'Reachy Mini Simulator';
    const detail = document.createElement('span');
    detail.textContent = simulator.mediaEnabled === false
      ? 'Simulator detected · media disabled'
      : `Simulator detected${simulator.version ? ` · v${simulator.version}` : ''}`;
    copy.append(eyebrow, title, detail);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'local-simulator-connect';
    button.textContent = 'Connect';
    button.addEventListener('click', () => {
      window.location.assign('/?localSimulator=1');
    });
    card.append(copy, button);
    panel.append(card);
  } catch {
    panel.hidden = true;
  }
}

/**
 * Starts periodic local-simulator discovery on localhost pages.
 * 在 localhost 页面启动定时的本地模拟器探测。
 */
export function startLocalSimulatorDiscovery(): void {
  void refreshLocalSimulator();
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => { void refreshLocalSimulator(); }, 5000);
}
