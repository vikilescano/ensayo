// Ensayo: armonías sugeridas. Arma 4 voces a partir de la melodía (guía), la escala y los acordes.
// Todo en el dispositivo. La guía es { hop, midi } con NaN donde no hay voz.

const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10];

function median5(a) {
  const n = a.length, o = new Float32Array(n).fill(NaN), w = [];
  for (let i = 0; i < n; i++) {
    w.length = 0;
    for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < n && !isNaN(a[j])) w.push(a[j]);
    if (!isNaN(a[i]) && w.length >= 3) { w.sort((x, y) => x - y); o[i] = w[w.length >> 1]; }
  }
  return o;
}

// melodía limpia: notas redondeadas y pegadas a la escala, sin vibrato
function cleanMelody(guide, key) {
  const sc = key.mode === 'minor' ? MINOR : MAJOR, root = key.pc;
  const sm = median5(guide.midi), o = new Float32Array(sm.length).fill(NaN);
  for (let i = 0; i < sm.length; i++) {
    if (isNaN(sm[i])) continue;
    let m = Math.round(sm[i]);
    const rel = ((m - root) % 12 + 12) % 12;
    if (!sc.includes(rel) && Math.abs(sm[i] - m) > 0.3) m = sc.includes((rel + 1) % 12) && sm[i] > m ? m + 1 : sc.includes((rel + 11) % 12) ? m - 1 : m;
    o[i] = m;
  }
  return o;
}

// sube o baja k grados de la escala
function diatonic(m, k, key) {
  const sc = key.mode === 'minor' ? MINOR : MAJOR, root = key.pc;
  const rel = ((m - root) % 12 + 12) % 12;
  let idx = sc.indexOf(rel);
  if (idx < 0) { // nota de afuera de la escala: intervalo fijo
    const iv = { 2: 4, '-2': -3, 4: 7 }[k] ?? 0; return m + iv;
  }
  const base = m - rel;
  let j = idx + k, oct = Math.floor(j / 7); j = ((j % 7) + 7) % 7;
  return base + oct * 12 + sc[j];
}

// notas: tramos seguidos con el mismo valor (para saber cuáles son largas)
function segments(mel, hop) {
  const segs = []; let s = -1;
  for (let i = 0; i <= mel.length; i++) {
    const v = i < mel.length ? mel[i] : NaN;
    if (s >= 0 && (isNaN(v) || v !== mel[s])) {
      // perdonamos huecos de hasta 2 cuadros con la misma nota
      if (!isNaN(mel[s]) && i + 2 < mel.length && isNaN(v) && (mel[i + 1] === mel[s] || mel[i + 2] === mel[s])) { mel[i] = mel[s]; continue; }
      segs.push({ a: s, b: i, m: mel[s], dur: (i - s) * hop }); s = -1;
    }
    if (s < 0 && !isNaN(v)) s = i;
  }
  return segs;
}

// acordes de la pista: croma con Goertzel cada medio segundo y plantillas mayor/menor
export function detectChords(mono, sr, key, win = 0.5) {
  const dec = 4, x = new Float32Array(Math.floor(mono.length / dec));
  for (let i = 0; i < x.length; i++) { let s = 0; for (let j = 0; j < dec; j++) s += mono[i * dec + j]; x[i] = s / dec; }
  const fs = sr / dec, N = Math.round(win * fs), frames = Math.floor(x.length / N);
  const coefs = []; for (let m = 40; m <= 83; m++) coefs.push({ pc: m % 12, c: 2 * Math.cos(2 * Math.PI * (440 * Math.pow(2, (m - 69) / 12)) / fs) });
  const sc = key.mode === 'minor' ? MINOR : MAJOR;
  const chords = []; // {root, minor}
  for (let r = 0; r < 12; r++) for (const minor of [false, true]) {
    const rel = ((r - key.pc) % 12 + 12) % 12;
    const diat = sc.includes(rel) && sc.includes((rel + (minor ? 3 : 4)) % 12) && sc.includes((rel + 7) % 12);
    chords.push({ root: r, minor, tones: [r, (r + (minor ? 3 : 4)) % 12, (r + 7) % 12], bonus: diat ? 1.12 : 1 });
  }
  const labels = new Int16Array(frames).fill(-1), conf = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const chroma = new Float32Array(12); let tot = 0;
    for (const { pc, c } of coefs) {
      let s1 = 0, s2 = 0;
      for (let i = f * N; i < (f + 1) * N; i += 2) { const s0 = x[i] + c * s1 - s2; s2 = s1; s1 = s0; }
      const p = s1 * s1 + s2 * s2 - c * s1 * s2; chroma[pc] += Math.sqrt(Math.max(0, p)); tot += Math.sqrt(Math.max(0, p));
    }
    if (tot < 1e-3) continue;
    let best = -1, bv = 0;
    chords.forEach((ch, k) => { const v = (chroma[ch.tones[0]] * 1.0 + chroma[ch.tones[1]] * 0.9 + chroma[ch.tones[2]] * 0.8) / tot * ch.bonus; if (v > bv) { bv = v; best = k; } });
    labels[f] = best; conf[f] = bv;
  }
  // suavizado: mayoría en ventanas de 3 y cambios de al menos 1 segundo
  const sm = Int16Array.from(labels);
  for (let f = 1; f < frames - 1; f++) if (labels[f - 1] === labels[f + 1] && labels[f] !== labels[f - 1]) sm[f] = labels[f - 1];
  const segs = []; let s = 0;
  for (let f = 1; f <= frames; f++) if (f === frames || sm[f] !== sm[s]) { segs.push({ t0: s * win, t1: f * win, k: sm[s] }); s = f; }
  const merged = [];
  for (const g of segs) { const last = merged[merged.length - 1]; if (last && (g.t1 - g.t0 < 0.99 || g.k === last.k)) last.t1 = g.t1; else merged.push({ ...g }); }
  return merged.map((g) => ({ t0: g.t0, t1: g.t1, chord: g.k >= 0 ? chords[g.k] : null }));
}

/**
 * Devuelve las 4 armonías: [{ id, name, desc, midi: Float32Array (mismo hop que la guía) }]
 * lo/hi: registro cómodo de quien canta (midi, ya llevado al tono original de la canción).
 */
export function buildHarmonies(guide, key, instMono, sr, lo = 55, hi = 74) {
  const center = Math.round((lo + hi) / 2);
  const hop = guide.hop, mel = cleanMelody(guide, key), segs = segments(mel, hop);
  const make = () => new Float32Array(mel.length).fill(NaN);
  const up = make(), down = make(), fifth = make(), pad = make();
  for (const s of segs) {
    if (s.dur < 0.06) continue;
    const u = diatonic(s.m, 2, key), d = diatonic(s.m, -2, key), f5 = diatonic(s.m, 4, key);
    for (let i = s.a; i < s.b; i++) { up[i] = u; down[i] = d; if (s.dur >= 0.6) fifth[i] = f5; }
  }
  // voz que sigue los acordes, solo donde canta la voz principal
  const chords = detectChords(instMono, sr, key);
  let prev = center;
  for (const c of chords) {
    if (!c.chord) continue;
    const a = Math.floor(c.t0 / hop), b = Math.min(mel.length, Math.floor(c.t1 / hop) - Math.round(0.08 / hop));
    let voiced = 0; for (let i = a; i < b; i++) if (!isNaN(mel[i])) voiced++;
    if (b - a < 3 || voiced < (b - a) * 0.25) continue;
    let best = null, bd = 1e9;
    for (let m = center - 7; m <= center + 7; m++) {
      const pc = ((m % 12) + 12) % 12; if (!c.chord.tones.includes(pc)) continue;
      const d = Math.abs(m - prev) + (pc === c.chord.tones[1] ? -0.5 : 0) + Math.abs(m - center) * 0.15;
      if (d < bd) { bd = d; best = m; }
    }
    if (best == null) continue;
    for (let i = a; i < b; i++) pad[i] = best;
    prev = best;
  }
  // si la línea queda fuera del registro, la muevo de octava (si no, queda donde está, arriba o abajo de la melodía)
  const fit = (arr) => {
    const v = []; for (const m of arr) if (!isNaN(m)) v.push(m);
    if (!v.length) return arr; v.sort((x, y) => x - y);
    const med = v[v.length >> 1];
    let k = 0; while (med + k > hi - 2) k -= 12; while (med + k < lo + 2) k += 12;
    if (k) for (let i = 0; i < arr.length; i++) if (!isNaN(arr[i])) arr[i] += k;
    return arr;
  };
  return [
    { id: 'tercera-arriba', name: 'Tercera arriba', desc: 'Va siempre por encima de la melodía. La clásica de los dúos.', midi: fit(up) },
    { id: 'tercera-abajo', name: 'Tercera abajo', desc: 'Va por debajo de la melodía, acompañándola.', midi: fit(down) },
    { id: 'quinta', name: 'Quinta en notas largas', desc: 'Más abierta. Solo aparece en las notas largas.', midi: fit(fifth) },
    { id: 'acordes', name: 'Voz de coro con los acordes', desc: 'Notas largas tipo "uuu" que siguen los acordes de la canción.', midi: pad },
  ].filter((h) => { let n = 0; for (const m of h.midi) if (!isNaN(m)) n++; return n > 40; });
}

/** Sonido suave de la armonía, ya en el tono (semis) y velocidad (ratio = 1/speed) actuales. */
export function synthHarmony(h, hop, semis, ratio, sr, len) {
  const out = new Float32Array(len);
  let ph = 0, f = 0, amp = 0;
  const glide = Math.exp(-1 / (0.03 * sr)), ramp = 1 / (0.05 * sr);
  let li = -1, ft = 0, on = false;
  const k = 1 / (sr * ratio * hop);
  for (let n = 0; n < len; n++) {
    const i = Math.floor(n * k);
    if (i !== li) { li = i; const m = h.midi[i]; on = i < h.midi.length && !isNaN(m); if (on) ft = 440 * Math.pow(2, (m + semis - 69) / 12); }
    if (on) f = f ? ft + (f - ft) * glide : ft;
    amp = on ? Math.min(1, amp + ramp) : Math.max(0, amp - ramp);
    if (amp > 0 && f) {
      ph += 2 * Math.PI * f / sr; if (ph > 6.283185307179586) ph -= 6.283185307179586;
      out[n] = 0.16 * amp * (Math.sin(ph) + 0.28 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph));
    }
  }
  return out;
}
