// Ensayo: pitch/tempo worker (Rubber Band Library v3, R3 "finer" engine, GPL-2.0).
import Rubberband from './rb/rubberband.js';
import { pitchShift } from './rb/rb-core.js';
let M = null;
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (!M) M = await Rubberband({ locateFile: (p) => new URL('./rb/' + p, import.meta.url).href });
    const out = await pitchShift(M, m.channels, m.sr, m.semitones, {
      formants: m.formants, timeRatio: m.timeRatio,
      onProgress: (p) => self.postMessage({ type: 'progress', id: m.id, p })
    });
    self.postMessage({ type: 'done', id: m.id, channels: out }, out.map(a => a.buffer));
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String(err && err.message || err) });
  }
};
