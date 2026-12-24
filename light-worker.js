// Ensayo: separación rápida sin inteligencia artificial (extrae lo que suena "al centro" en la franja de la voz).
import { fftInPlace } from './audio-utils.js';
self.onmessage = (e) => {
  const { L, R, sr } = e.data;
  const N = 4096, H = 1024, n = L.length, half = N / 2;
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const out = new Float32Array(n); // un solo canal: la voz del centro es igual en los dos lados (ahorra memoria en temas largos)
  const lr = new Float32Array(N), li = new Float32Array(N), rr = new Float32Array(N), ri = new Float32Array(N);
  const gain = new Float32Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const f = k * sr / N;
    const lo = Math.min(1, Math.max(0, (f - 110) / 80)), hi = Math.min(1, Math.max(0, (9000 - f) / 2000));
    gain[k] = lo * hi;
  }
  const frames = Math.ceil(n / H) + 1;
  for (let fr = 0; fr < frames; fr++) {
    const o = fr * H - N / 2;
    for (let i = 0; i < N; i++) { const j = o + i, w = win[i]; const a = j >= 0 && j < n ? L[j] : 0, b = j >= 0 && j < n ? R[j] : 0; lr[i] = a * w; rr[i] = b * w; li[i] = 0; ri[i] = 0; }
    fftInPlace(lr, li); fftInPlace(rr, ri);
    for (let k = 0; k <= half; k++) {
      const pl = lr[k] * lr[k] + li[k] * li[k], pr = rr[k] * rr[k] + ri[k] * ri[k];
      const c = 2 * (lr[k] * rr[k] + li[k] * ri[k]) / (pl + pr + 1e-12);
      let m = Math.min(1, Math.max(0, (c - 0.55) / 0.4)); m = m * m * gain[k];
      const cr = 0.5 * (lr[k] + rr[k]) * m, ci = 0.5 * (li[k] + ri[k]) * m;
      lr[k] = cr; li[k] = ci;
      if (k > 0 && k < half) { lr[N - k] = cr; li[N - k] = -ci; }
    }
    // inverse FFT via conjugate trick
    for (let i = 0; i < N; i++) li[i] = -li[i];
    fftInPlace(lr, li);
    for (let i = 0; i < N; i++) { const j = o + i; if (j < 0 || j >= n) continue; out[j] += lr[i] / N * win[i] * 0.5; } // ventana Hann con salto N/4: suma 2
    if (fr % 400 === 0) self.postMessage({ type: 'progress', p: fr / frames });
  }
  self.postMessage({ type: 'done', vocals: out }, [out.buffer]);
};
