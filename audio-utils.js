// Ensayo: small audio helpers (pitch tracking, key detection, WAV, note names).
export const NOTE_ES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
export const NOTE_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_ES = ['Do', 'Reb', 'Re', 'Mib', 'Mi', 'Fa', 'Solb', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
const FLAT_EN = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export function noteName(midi, withOctave = true) {
  const m = Math.round(midi), pc = ((m % 12) + 12) % 12, oct = Math.floor(m / 12) - 1;
  return NOTE_ES[pc] + (withOctave ? oct : '');
}
export function keyName(pc, mode, flats) {
  pc = ((pc % 12) + 12) % 12;
  const es = (flats ? FLAT_ES : NOTE_ES)[pc], en = (flats ? FLAT_EN : NOTE_EN)[pc];
  return `${es} ${mode === 'major' ? 'mayor' : 'menor'} (${en}${mode === 'major' ? '' : 'm'})`;
}

/** YIN pitch estimate for one frame. Returns Hz or 0 if unvoiced. */
export let yinConf = 1; // aperiodicidad del último cuadro (0 = muy claro)
export function yin(buf, sr, fmin = 70, fmax = 1100, thresh = 0.15, scratch) {
  yinConf = 1;
  const W = buf.length >> 1;
  const tmin = Math.max(2, Math.floor(sr / fmax)), tmax = Math.min(W - 1, Math.ceil(sr / fmin));
  const d = scratch && scratch.length >= tmax + 2 ? scratch : new Float32Array(tmax + 2);
  for (let t = tmin; t <= tmax; t++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + t]; s += x * x; }
    d[t] = s;
  }
  // cumulative mean normalized difference
  let run = 0;
  for (let t = 1; t < tmin; t++) { let s = 0; for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + t]; s += x * x; } run += s; }
  let best = -1, bestVal = 1;
  for (let t = tmin; t <= tmax; t++) {
    run += d[t];
    const v = run > 0 ? d[t] * t / run : 1;
    d[t] = v;
  }
  for (let t = tmin; t <= tmax; t++) {
    if (d[t] < thresh) {
      while (t + 1 <= tmax && d[t + 1] < d[t]) t++;
      best = t; bestVal = d[t]; break;
    }
  }
  if (best < 0) return 0;
  yinConf = bestVal;
  const a = d[best - 1] ?? d[best], b = d[best], c = d[best + 1] ?? d[best];
  const den = a + c - 2 * b;
  const shift = den !== 0 ? 0.5 * (a - c) / den : 0;
  return sr / (best + shift);
}

/** Pitch track of a mono signal. Returns {hop (s), midi: Float32Array (NaN = silence)}. */
export function pitchTrack(x, sr, onProgress, strict = false) {
  // decimate by 2 with a simple low-pass
  const D = sr > 32000 ? 2 : 1;
  const n = Math.floor(x.length / D), y = new Float32Array(n);
  for (let i = 0; i < n; i++) { const j = i * D; y[i] = D === 2 ? 0.25 * (x[j - 1] || 0) + 0.5 * x[j] + 0.25 * (x[j + 1] || 0) : x[j]; }
  const fs = sr / D, W = 1024, hop = 512;
  const frames = Math.max(0, Math.floor((n - W) / hop));
  const midi = new Float32Array(frames).fill(NaN);
  let peak = 0;
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0; const o = f * hop; for (let i = 0; i < W; i++) s += y[o + i] * y[o + i];
    rms[f] = Math.sqrt(s / W); if (rms[f] > peak) peak = rms[f];
  }
  // para la melodía de referencia (voz separada) el umbral es relativo al nivel típico de la voz,
  // así no toma como melodía los restos de instrumentos ni la reverberación
  let gate = peak * 0.06;
  if (strict) { const v = Array.from(rms).filter((r) => r > peak * 0.02).sort((a, b) => a - b); if (v.length) gate = Math.max(gate, v[Math.floor(v.length * 0.8)] * 0.22); }
  const scratch = new Float32Array(W), conf = strict ? new Float32Array(frames).fill(1) : null;
  for (let f = 0; f < frames; f++) {
    if (rms[f] < gate) continue;
    const hz = yin(y.subarray(f * hop, f * hop + W), fs, 75, 1000, 0.12, scratch);
    if (hz > 0) { midi[f] = hzToMidi(hz); if (conf) conf[f] = yinConf; }
    if (onProgress && f % 2000 === 0) onProgress(f / frames);
  }
  // con dos voces a la vez (coros pegados a la voz principal) el cuadro sale menos claro: lo saco,
  // siempre que no se pierda demasiada melodía
  if (strict) {
    let all = 0, keep = 0; for (let f = 0; f < frames; f++) if (!isNaN(midi[f])) { all++; if (conf[f] < 0.07) keep++; }
    if (keep >= all * 0.75) for (let f = 0; f < frames; f++) if (conf[f] >= 0.07) midi[f] = NaN;
  }
  // median-of-3 cleanup of octave blips
  const out = midi.slice();
  for (let f = 1; f < frames - 1; f++) {
    const a = midi[f - 1], b = midi[f], c = midi[f + 1];
    if (!isNaN(a) && !isNaN(b) && !isNaN(c)) out[f] = [a, b, c].sort((p, q) => p - q)[1];
    else if (isNaN(a) && isNaN(c)) out[f] = NaN;
  }
  return { hop: hop * D / sr, midi: out };
}

/** Krumhansl-Schmuckler key estimate from a mono signal. */
export function detectKey(x, sr) {
  const N = 8192, chroma = new Float64Array(12);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
  const step = Math.max(N, Math.floor(sr * 0.5));
  const binPc = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) { const f = k * sr / N; if (f > 65 && f < 2100) binPc[k] = ((Math.round(hzToMidi(f)) % 12) + 12) % 12; }
  const re = new Float32Array(N), im = new Float32Array(N);
  for (let o = 0; o + N < x.length; o += step) {
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fftInPlace(re, im);
    const frame = new Float64Array(12);
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) frame[binPc[k]] += Math.log1p(100 * Math.hypot(re[k], im[k]));
    let mx = 0; for (const v of frame) mx = Math.max(mx, v);
    if (mx > 0) for (let p = 0; p < 12; p++) chroma[p] += frame[p] / mx;
  }
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const corr = (a, b) => { const ma = a.reduce((s, v) => s + v, 0) / 12, mb = b.reduce((s, v) => s + v, 0) / 12; let s = 0, sa = 0, sb = 0; for (let i = 0; i < 12; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; } return s / Math.sqrt(sa * sb || 1); };
  let best = { score: -2, pc: 0, mode: 'major' };
  for (let pc = 0; pc < 12; pc++) {
    const rot = Array.from({ length: 12 }, (_, i) => chroma[(i + pc) % 12]);
    const a = corr(rot, MAJ), b = corr(rot, MIN);
    if (a > best.score) best = { score: a, pc, mode: 'major' };
    if (b > best.score) best = { score: b, pc, mode: 'minor' };
  }
  return best;
}

export function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < h; j++) {
        const a = i + j, b = a + h;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/** Encode channels as 16-bit PCM WAV. Returns Uint8Array. */
export function encodeWav(channels, sr) {
  const nCh = channels.length, n = channels[0].length, bytes = 44 + n * nCh * 2;
  const buf = new ArrayBuffer(bytes), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, bytes - 8, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nCh, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nCh * 2, true); v.setUint16(32, nCh * 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * nCh * 2, true);
  const out = new Int16Array(buf, 44);
  for (let i = 0, k = 0; i < n; i++) for (let c = 0; c < nCh; c++) { const s = Math.max(-1, Math.min(1, channels[c][i])); out[k++] = s < 0 ? s * 32768 : s * 32767; }
  return new Uint8Array(buf);
}
export const toI16 = (f) => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const s = Math.max(-1, Math.min(1, f[i])); o[i] = s < 0 ? s * 32768 : s * 32767; } return o; };
export const fromI16 = (a) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] / 32768; return o; };

/**
 * Limpia la melodía de referencia: corrige saltos de octava del detector, saca notas sueltas muy cortas,
 * las transiciones entre notas y los desvíos cortos fuera de la escala. Donde queda NaN no se evalúa.
 */
export function cleanGuide(midiIn, hop, key) {
  const n = midiIn.length, m = Float32Array.from(midiIn);
  // 1. octava: comparo con la mediana de los 2 segundos que rodean
  const R = Math.round(1 / hop), idx = [];
  for (let i = 0; i < n; i++) if (!isNaN(m[i])) idx.push(i);
  const vals = idx.map((i) => m[i]);
  for (let k = 0; k < idx.length; k++) {
    const w = []; for (let j = k - 1; j >= 0 && idx[k] - idx[j] <= R; j--) w.push(vals[j]); for (let j = k + 1; j < idx.length && idx[j] - idx[k] <= R; j++) w.push(vals[j]);
    if (w.length < 8) continue; w.sort((a, b) => a - b); const med = w[w.length >> 1];
    let v = m[idx[k]]; while (v - med > 8) v -= 12; while (med - v > 8) v += 12; m[idx[k]] = v;
  }
  // 2. mediana de 5
  const sm = new Float32Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (isNaN(m[i])) continue; const w = [];
    for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < n && !isNaN(m[j])) w.push(m[j]);
    if (w.length >= 3) { w.sort((a, b) => a - b); sm[i] = w[w.length >> 1]; }
  }
  // 3. me quedo con los tramos estables (notas), no con los pasos entre una y otra
  const out = new Float32Array(n).fill(NaN), K = 3;
  for (let i = 0; i < n; i++) {
    if (isNaN(sm[i])) continue; let lo = Infinity, hi = -Infinity, c = 0;
    for (let j = i - K; j <= i + K; j++) if (j >= 0 && j < n && !isNaN(sm[j])) { lo = Math.min(lo, sm[j]); hi = Math.max(hi, sm[j]); c++; }
    if (c >= 5 && hi - lo < 1.3) out[i] = sm[i];
  }
  // 4. notas: tramos seguidos; saco los muy cortos y los cortos fuera de la escala
  const sc = key ? (key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11]) : null;
  for (let i = 0; i < n;) {
    if (isNaN(out[i])) { i++; continue; }
    let j = i; const vals2 = [];
    while (j < n && !isNaN(out[j]) && Math.abs(out[j] - out[i]) < 1.5) { vals2.push(out[j]); j++; }
    const dur = (j - i) * hop; vals2.sort((a, b) => a - b); const med = vals2[vals2.length >> 1];
    const outScale = sc && !sc.includes(((Math.round(med) - key.pc) % 12 + 12) % 12);
    if (dur < 0.1 || (outScale && dur < 0.3)) for (let k = i; k < j; k++) out[k] = NaN;
    i = j;
  }
  return out;
}
