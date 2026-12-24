// Ensayo: vocal separation worker (Hybrid Transformer Demucs v4 via ONNX Runtime Web).
import * as ort from './ort/ort.min.mjs';
import { HTDemucsModel, TensorChunk, applyInference } from './sep/apply.js';

ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
let model = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      let ep = m.ep, session;
      try {
        session = await ort.InferenceSession.create(m.model, { executionProviders: [ep], graphOptimizationLevel: 'all' });
      } catch (err) {
        if (ep !== 'webgpu') throw err;
        ep = 'wasm';
        session = await ort.InferenceSession.create(m.model, { executionProviders: ['wasm'] });
      }
      model = new HTDemucsModel(ort, session);
      self.postMessage({ type: 'ready', ep });
    } else if (m.type === 'chunk') {
      // m.data: Float32Array planar [L..., R...] of length 2*n
      const n = m.n;
      const mix = { data: m.data, shape: [1, 2, n] };
      const chunk = new TensorChunk(mix, 0, n);
      const t0 = performance.now();
      const out = await applyInference(model, chunk);
      const cl = out.shape[out.shape.length - 1];
      const base = 3 * 2 * cl; // vocals = source 3
      const v = new Float32Array(2 * cl);
      v.set(out.data.subarray(base, base + 2 * cl));
      self.postMessage({ type: 'done', idx: m.idx, offset: m.offset, cl, vocals: v, ms: performance.now() - t0 }, [v.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', idx: m.idx, message: String(err && err.message || err) });
  }
};
