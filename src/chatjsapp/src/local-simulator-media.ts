/**
 * Creates a bidirectional browser WebRTC session with the local GStreamer media server.
 * 与本机 GStreamer 媒体服务建立浏览器双向 WebRTC 会话。
 */
type GstProducer = {
  id: string;
  meta: Record<string, unknown>;
};

type GstConsumerSession = EventTarget & {
  rtcPeerConnection: RTCPeerConnection | null;
  streams: MediaStream[];
  connect(): boolean;
  close(): void;
};

type GstWebRTCClient = {
  getAvailableProducers(): GstProducer[];
  registerConnectionListener(listener: { connected(clientId: string): void; disconnected(): void }): boolean;
  unregisterConnectionListener(listener: { connected(clientId: string): void; disconnected(): void }): boolean;
  registerProducersListener(listener: { producerAdded(producer: GstProducer): void; producerRemoved(producer: GstProducer): void }): boolean;
  unregisterProducersListener(listener: { producerAdded(producer: GstProducer): void; producerRemoved(producer: GstProducer): void }): boolean;
  createConsumerSession(producerId: string): GstConsumerSession | null;
};

type GstWebRTCClientConstructor = new (config: {
  meta: Record<string, unknown>;
  signalingServerUrl: string;
  webrtcConfig: RTCConfiguration;
}) => GstWebRTCClient;

declare global {
  interface Window {
    GstWebRTCAPI?: GstWebRTCClientConstructor;
  }
}

export type LocalSimulatorMediaConnection = {
  session: GstConsumerSession;
  audioTrack: MediaStreamTrack;
  close(): void;
};

/**
 * Finds the Reachy media producer advertised by the signaling server.
 * 查找 signaling server 广播的 Reachy 媒体 producer。
 */
function findReachyProducer(api: GstWebRTCClient): GstProducer | null {
  const producers = api.getAvailableProducers();
  return producers.find((producer) => producer.meta.name === 'reachymini')
    ?? (producers.length === 1 ? producers[0] : null);
}

/**
 * Waits until signaling is connected and a Reachy producer is available.
 * 等待信令连接完成并发现 Reachy producer。
 */
function waitForReachyProducer(api: GstWebRTCClient): Promise<GstProducer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (producer?: GstProducer, error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      api.unregisterConnectionListener(connectionListener);
      api.unregisterProducersListener(producersListener);
      if (error) reject(error);
      else if (producer) resolve(producer);
    };
    const check = () => {
      const producer = findReachyProducer(api);
      if (producer) finish(producer);
    };
    const connectionListener = {
      connected: () => check(),
      disconnected: () => finish(undefined, new Error('Lost the local simulator media signaling connection.')),
    };
    const producersListener = {
      producerAdded: () => check(),
      producerRemoved: () => finish(undefined, new Error('The local simulator media stream stopped.')),
    };
    const timer = window.setTimeout(() => {
      finish(undefined, new Error('Timed out waiting for the local simulator media stream on port 8443.'));
    }, 12_000);

    api.registerConnectionListener(connectionListener);
    api.registerProducersListener(producersListener);
    check();
  });
}

function signalingApiError(event: Event): Error {
  const errorEvent = event as ErrorEvent;
  return errorEvent.error instanceof Error
    ? errorEvent.error
    : new Error(errorEvent.message || 'The local simulator WebRTC session failed.');
}

/**
 * Connects simulator microphone audio to the browser and adds browser audio for simulator playback.
 * 将模拟器麦克风音频接入浏览器，并把浏览器音频轨加入会话以供模拟器播放。
 * @param outgoingAudioTrack Audio produced by the app for the simulator speaker. / 应用提供给模拟器扬声器的音频轨。
 * @returns The live session, incoming microphone track, and cleanup function. / 活动会话、输入麦克风轨及清理函数。
 */
export async function connectLocalSimulatorMedia(
  outgoingAudioTrack: MediaStreamTrack,
): Promise<LocalSimulatorMediaConnection> {
  const GstWebRTCAPI = window.GstWebRTCAPI;
  if (!GstWebRTCAPI) throw new Error('The GStreamer browser WebRTC API did not load.');

  const signalingProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const api = new GstWebRTCAPI({
    meta: { name: 'Reachy Chat local simulator' },
    signalingServerUrl: `${signalingProtocol}//${window.location.host}/webrtc`,
    // The app and simulator are on the same computer, so host ICE candidates are enough.
    webrtcConfig: { iceServers: [] },
  });

  let session: GstConsumerSession | null = null;
  try {
    const producer = await waitForReachyProducer(api);
    session = api.createConsumerSession(producer.id);
    if (!session) throw new Error('Could not create a local simulator media session.');

    let outgoingTrackAdded = false;
    const addOutgoingAudio = () => {
      const peerConnection = session?.rtcPeerConnection;
      if (!peerConnection || outgoingTrackAdded) return;
      peerConnection.addTrack(outgoingAudioTrack, new MediaStream([outgoingAudioTrack]));
      outgoingTrackAdded = true;
    };
    session.addEventListener('rtcPeerConnectionChanged', addOutgoingAudio);

    const audioTrack = await new Promise<MediaStreamTrack>((resolve, reject) => {
      let settled = false;
      const finish = (track?: MediaStreamTrack, error?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        session?.removeEventListener('streamsChanged', checkAudio);
        session?.removeEventListener('error', fail);
        session?.removeEventListener('closed', closed);
        if (error) reject(error);
        else if (track) resolve(track);
      };
      const checkAudio = () => {
        const track = session?.streams.flatMap((stream) => stream.getAudioTracks())
          .find((candidate) => candidate.readyState === 'live');
        if (track) finish(track);
      };
      const fail = (event: Event) => finish(undefined, signalingApiError(event));
      const closed = () => finish(undefined, new Error('The local simulator media session closed before audio started.'));
      const timer = window.setTimeout(() => {
        finish(undefined, new Error('The simulator connected, but no microphone audio track arrived.'));
      }, 18_000);

      session?.addEventListener('streamsChanged', checkAudio);
      session?.addEventListener('error', fail);
      session?.addEventListener('closed', closed);
      if (!session?.connect()) {
        finish(undefined, new Error('Could not start the local simulator media session.'));
        return;
      }
      checkAudio();
    });

    return {
      session,
      audioTrack,
      close: () => session?.close(),
    };
  } catch (error) {
    session?.close();
    const channel = (api as GstWebRTCClient & { _channel?: { close(): void } })._channel;
    channel?.close();
    throw error;
  }
}
