// Ensayo: MP3 encoder worker (lamejs, LGPL).
importScripts('lib/lame.min.js');
self.onmessage = (e) => {
  const { id, channels, sr, kbps } = e.data;
  try {
    const nCh = Math.min(2, channels.length);
    const enc = new lamejs.Mp3Encoder(nCh, sr, kbps || 192);
    const toI16 = (f, o, n) => { const a = new Int16Array(n); for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, f[o + i])); a[i] = s < 0 ? s * 32768 : s * 32767; } return a; };
    const parts = [], B = 1152 * 20, len = channels[0].length;
    for (let o = 0; o < len; o += B) {
      const n = Math.min(B, len - o);
      const l = toI16(channels[0], o, n), r = nCh > 1 ? toI16(channels[1], o, n) : undefined;
      const b = nCh > 1 ? enc.encodeBuffer(l, r) : enc.encodeBuffer(l);
      if (b.length) parts.push(new Uint8Array(b));
      if ((o / B) % 50 === 0) self.postMessage({ type: 'progress', id, p: o / len });
    }
    const f = enc.flush(); if (f.length) parts.push(new Uint8Array(f));
    self.postMessage({ type: 'done', id, blob: new Blob(parts, { type: 'audio/mpeg' }) });
  } catch (err) { self.postMessage({ type: 'error', id, message: String(err && err.message || err) }); }
};
