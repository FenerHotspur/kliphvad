// Danish speech-to-text worker (Whisper via transformers.js, runs fully on the phone).
import { pipeline, env } from '@huggingface/transformers';

env.allowLocalModels = false;
env.useBrowserCache = true;
const base = self.location.origin + '/ort/';
env.backends.onnx.wasm.wasmPaths = {
  mjs: base + 'ort-wasm-simd-threaded.asyncify.mjs',
  wasm: base + 'ort-wasm-simd-threaded.asyncify.wasm',
};
env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(4, (self.navigator.hardwareConcurrency || 2) - 1));

const MODELS = { fast: 'Xenova/whisper-base', quality: 'Xenova/whisper-small' };
let asr = null, loadedKey = null, device = 'wasm', fallbackFor = null;

async function load(quality, gpu) {
  const key = MODELS[quality] || MODELS.fast;
  if (asr && (loadedKey === key || fallbackFor === key)) return;
  const progress_callback = (p) => self.postMessage({ type: 'progress', p });
  const tryLoad = (dev) => pipeline('automatic-speech-recognition', key, {
    device: dev,
    dtype: dev === 'webgpu' ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
    progress_callback,
  });
  asr = null;
  if (gpu && self.navigator.gpu) {
    try { asr = await tryLoad('webgpu'); device = 'webgpu'; } catch (e) { asr = null; }
  }
  if (!asr) {
    try { asr = await tryLoad('wasm'); device = 'wasm'; }
    catch (e) {
      if (key === MODELS.fast) throw e;
      // phone too weak for the big model → fall back to the small one
      const fb = MODELS.fast;
      asr = await pipeline('automatic-speech-recognition', fb, { device: 'wasm', dtype: 'q8', progress_callback });
      device = 'wasm (hızlı model)'; loadedKey = fb; fallbackFor = key; return;
    }
  }
  loadedKey = key;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      await load(m.quality, m.gpu);
      self.postMessage({ type: 'loaded', device });
    } else if (m.type === 'run') {
      await load(m.quality, m.gpu);
      const out = await asr(m.audio, {
        language: 'danish', task: 'transcribe', return_timestamps: true,
        chunk_length_s: 30, stride_length_s: 5,
      });
      self.postMessage({ type: 'result', id: m.id, out: { text: out.text, chunks: out.chunks || [] } });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, error: String(err && err.message || err) });
  }
};
