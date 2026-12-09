/**
 * Publishes the Reachy SDK to the page and selects the app's startup mode.
 * 将 Reachy SDK 提供给页面，并根据 URL 选择应用启动模式。
 */
import { ReachyMini } from '@pollen-robotics/reachy-mini-sdk';

declare global {
  interface Window {
    ReachyMini?: typeof ReachyMini;
  }
}

window.ReachyMini = ReachyMini;
window.dispatchEvent(new Event('reachymini:ready'));

const embedded = new URLSearchParams(window.location.search).get('embedded') === '1';
const localSimulator = new URLSearchParams(window.location.search).get('localSimulator') === '1';

// Use the matching host, local-simulator, or standalone startup path.
// 按运行环境分别启动 Host Shell、本地模拟器或独立应用模式。
if (embedded) {
  void import('./embed').then(({ bootEmbed }) => bootEmbed());
} else if (localSimulator) {
  void import('./embed').then(({ bootLocalSimulator }) => bootLocalSimulator());
} else {
  if (['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
    void import('./local-simulator-picker').then(({ startLocalSimulatorDiscovery }) => {
      startLocalSimulatorDiscovery();
    });
  }
  void import('@pollen-robotics/reachy-mini-sdk/host/auto').then(({ mountHost }) => {
    mountHost({
      appName: 'Reachy Chat',
      appIconUrl: '/icon.svg',
      appEmoji: '💬',
      // This app uses the robot's remote mic track; it does not need the user's laptop mic.
      enableMicrophone: false,
      devToken:
        import.meta.env.VITE_HF_TOKEN && import.meta.env.VITE_HF_USERNAME
          ? {
              token: import.meta.env.VITE_HF_TOKEN,
              userName: import.meta.env.VITE_HF_USERNAME,
            }
          : undefined,
    });
  });
}
