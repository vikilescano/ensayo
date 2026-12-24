// Ensayo: analysis worker (guide pitch track + key).
import { pitchTrack, detectKey } from './audio-utils.js';
self.onmessage = (e) => {
  const { id, kind, mono, sr } = e.data;
  try {
    if (kind === 'pitch') { const r = pitchTrack(mono, sr); self.postMessage({ id, ok: true, hop: r.hop, midi: r.midi }, [r.midi.buffer]); }
    else if (kind === 'key') { self.postMessage({ id, ok: true, key: detectKey(mono, sr) }); }
  } catch (err) { self.postMessage({ id, ok: false, message: String(err && err.message || err) }); }
};
