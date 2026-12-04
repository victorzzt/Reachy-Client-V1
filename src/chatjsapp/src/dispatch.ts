import { ReachyMini } from '@pollen-robotics/reachy-mini-sdk';

declare global {
  interface Window {
    ReachyMini?: typeof ReachyMini;
  }
}

window.ReachyMini = ReachyMini;
window.dispatchEvent(new Event('reachymini:ready'));

const embedded = new URLSearchParams(window.location.search).get('embedded') === '1';

if (embedded) {
  void import('./embed').then(({ bootEmbed }) => bootEmbed());
} else {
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
