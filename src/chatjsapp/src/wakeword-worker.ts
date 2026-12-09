/**
 * Runs the local openWakeWord ONNX pipeline off the UI thread and reports wake detections.
 * 在独立于界面的 worker 中运行本地 openWakeWord ONNX 流程，并上报唤醒结果。
 */
import * as ort from 'onnxruntime-web/wasm';
import melModelUrl from '../../chat/models/openwakeword/melspectrogram.onnx?url';
import embeddingModelUrl from '../../chat/models/openwakeword/embedding_model.onnx?url';
import wakewordModelUrl from '../../chat/models/reechy-spk150-steps100k-acc98.15-rec97.50.onnx?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

declare const __CHAT_WAKEWORD_THRESHOLD__: number;
declare const __CHAT_WAKEWORD_REQUIRED_HITS__: number;

const FRAME_SAMPLES = 1280;
const SAMPLE_HISTORY = 3 * 160;
const MEL_FRAMES = 76;
const MEL_BINS = 32;
const EMBEDDING_SIZE = 96;
const EMBEDDING_WINDOW = 16;
const THRESHOLD = __CHAT_WAKEWORD_THRESHOLD__;
const REQUIRED_HITS = __CHAT_WAKEWORD_REQUIRED_HITS__;
const INITIAL_PREDICTIONS_TO_IGNORE = 5;
const MODEL_CHECKSUMS = {
  mel: 'ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f',
  embedding: '70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f',
  wakeword: 'bcd551a49315e443b11877ff52e11f30e42ecdf024b6c051dcaad80faee1e14f',
};

type WorkerRequest = { type: 'frame'; buffer: ArrayBuffer } | { type: 'reset' };
type WorkerResponse = { type: 'ready' } | { type: 'wake'; score: number } | { type: 'error'; message: string };

let melSession: ort.InferenceSession | null = null;
let embeddingSession: ort.InferenceSession | null = null;
let wakewordSession: ort.InferenceSession | null = null;
let rawHistory = new Float32Array(SAMPLE_HISTORY);
let pendingSamples = new Int16Array(0);
let melHistory: number[] = new Array(MEL_FRAMES * MEL_BINS).fill(1);
let embeddingHistory: number[] = [];
let consecutiveHits = 0;
let predictionCount = 0;
let detected = false;
let workQueue = Promise.resolve();

function post(message: WorkerResponse): void {
  self.postMessage(message);
}

/**
 * Clears rolling audio/features and resets the consecutive-hit detector.
 * 清空滚动音频与特征缓存，并重置连续命中检测器。
 */
function resetPipeline(): void {
  rawHistory = new Float32Array(SAMPLE_HISTORY);
  pendingSamples = new Int16Array(0);
  melHistory = new Array(MEL_FRAMES * MEL_BINS).fill(1);
  embeddingHistory = [];
  consecutiveHits = 0;
  predictionCount = 0;
  detected = false;
}

function appendFloatHistory(target: number[], values: ArrayLike<number>, limit: number): number[] {
  const next = target.concat(Array.from(values));
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/**
 * Converts one 16 kHz PCM frame into mel features, embeddings, and a wake-word score.
 * 将一帧 16 kHz PCM 依次转换为 mel 特征、embedding 和唤醒词分数。
 */
async function processFrame(frame: Int16Array): Promise<void> {
  if (!melSession || !embeddingSession || !wakewordSession || detected) return;
  const melInput = new Float32Array(SAMPLE_HISTORY + FRAME_SAMPLES);
  melInput.set(rawHistory, 0);
  for (let index = 0; index < FRAME_SAMPLES; index += 1) melInput[SAMPLE_HISTORY + index] = frame[index];
  rawHistory = melInput.slice(melInput.length - SAMPLE_HISTORY);

  const melOutput = await melSession.run({
    [melSession.inputNames[0]]: new ort.Tensor('float32', melInput, [1, melInput.length]),
  });
  const melTensor = melOutput[melSession.outputNames[0]];
  const melValues = melTensor.data as Float32Array;
  const completeMelFrames = Math.floor(melValues.length / MEL_BINS);
  for (let index = 0; index < completeMelFrames * MEL_BINS; index += 1) {
    melValues[index] = melValues[index] / 10 + 2;
  }
  melHistory = appendFloatHistory(melHistory, melValues.subarray(0, completeMelFrames * MEL_BINS), MEL_FRAMES * MEL_BINS);

  const embeddingInput = Float32Array.from(melHistory);
  const embeddingOutput = await embeddingSession.run({
    [embeddingSession.inputNames[0]]: new ort.Tensor('float32', embeddingInput, [1, MEL_FRAMES, MEL_BINS, 1]),
  });
  const embedding = embeddingOutput[embeddingSession.outputNames[0]].data as Float32Array;
  if (embedding.length < EMBEDDING_SIZE) throw new Error(`Unexpected embedding size: ${embedding.length}`);
  embeddingHistory = appendFloatHistory(embeddingHistory, embedding.subarray(embedding.length - EMBEDDING_SIZE), EMBEDDING_WINDOW * EMBEDDING_SIZE);
  if (embeddingHistory.length < EMBEDDING_WINDOW * EMBEDDING_SIZE) return;

  const wakeOutput = await wakewordSession.run({
    [wakewordSession.inputNames[0]]: new ort.Tensor('float32', Float32Array.from(embeddingHistory), [1, EMBEDDING_WINDOW, EMBEDDING_SIZE]),
  });
  predictionCount += 1;
  const scores = wakeOutput[wakewordSession.outputNames[0]].data as Float32Array;
  const score = predictionCount <= INITIAL_PREDICTIONS_TO_IGNORE ? 0 : Math.max(0, ...scores);
  consecutiveHits = score >= THRESHOLD ? consecutiveHits + 1 : 0;
  if (consecutiveHits >= REQUIRED_HITS) {
    detected = true;
    post({ type: 'wake', score });
  }
}

/**
 * Configures ONNX Runtime, verifies the bundled model hashes, and loads all three models.
 * 配置 ONNX Runtime、校验三个模型的哈希值，并加载模型。
 */
async function initialize(): Promise<void> {
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  const options: ort.InferenceSession.SessionOptions = { executionProviders: ['wasm'] };
  const loadVerifiedModel = async (url: string, expectedChecksum: string): Promise<ort.InferenceSession> => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ONNX model (${response.status}).`);
    const model = new Uint8Array(await response.arrayBuffer());
    const digest = await crypto.subtle.digest('SHA-256', model);
    const checksum = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (checksum !== expectedChecksum) throw new Error('An ONNX model checksum did not match its pinned SHA-256.');
    return ort.InferenceSession.create(model, options);
  };
  [melSession, embeddingSession, wakewordSession] = await Promise.all([
    loadVerifiedModel(melModelUrl, MODEL_CHECKSUMS.mel),
    loadVerifiedModel(embeddingModelUrl, MODEL_CHECKSUMS.embedding),
    loadVerifiedModel(wakewordModelUrl, MODEL_CHECKSUMS.wakeword),
  ]);
  post({ type: 'ready' });
}

/**
 * Serializes frame inference and reset requests to preserve model-state order.
 * 按顺序处理推理帧与重置请求，确保模型状态不会乱序。
 */
self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === 'reset') {
    workQueue = workQueue.then(() => { resetPipeline(); });
    return;
  }
  workQueue = workQueue.then(async () => {
    const incoming = new Int16Array(request.buffer);
    const combined = new Int16Array(pendingSamples.length + incoming.length);
    combined.set(pendingSamples);
    combined.set(incoming, pendingSamples.length);
    let offset = 0;
    while (combined.length - offset >= FRAME_SAMPLES) {
      await processFrame(combined.subarray(offset, offset + FRAME_SAMPLES));
      offset += FRAME_SAMPLES;
    }
    pendingSamples = combined.slice(offset);
  }).catch((error: unknown) => {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  });
};

void initialize().catch((error: unknown) => {
  post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
});
