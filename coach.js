// Ensayo: "profe". Compara tu toma con la melodía, sugiere tonalidad y ejercicios. Todo en el dispositivo.
const RKEY = 'ensayo.registro', NKEY = 'ensayo.necesidades';
export function loadRange() { try { const r = JSON.parse(localStorage.getItem(RKEY) || 'null'); return r && r.hi > r.lo ? r : null; } catch { return null; } }
export function saveRange(r) { try { localStorage.setItem(RKEY, JSON.stringify(r)); } catch {} }

const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * p)))];
function melodyRange(midi) {
  // saco los errores de octava del detector: comparo cada nota con la mediana de los 2 segundos que la rodean
  const idx = [], val = [];
  for (let i = 0; i < midi.length; i++) if (!isNaN(midi[i])) { idx.push(i); val.push(midi[i]); }
  if (val.length < 40) return null;
  const W = 43, fixed = [];
  for (let k = 0; k < val.length; k++) {
    const w = val.slice(Math.max(0, k - W), Math.min(val.length, k + W + 1)).sort((a, b) => a - b), med = w[w.length >> 1];
    let m = val[k]; while (m - med > 8) m -= 12; while (med - m > 8) m += 12; fixed.push(m);
  }
  fixed.sort((a, b) => a - b);
  return { lo: pct(fixed, 0.08), hi: pct(fixed, 0.92), mid: pct(fixed, 0.5) };
}

/**
 * Tono sugerido por registro (complemento de la prueba cantando). Prefiere no mover: solo cambia si la melodía
 * sale de la zona cómoda (el registro medido con sirenas llega más alto de lo que conviene cantar).
 * Normalmente ±3 como máximo; más solo si la canción queda muy afuera.
 */
export function suggestKey(guideMidi, range) {
  const m = melodyRange(guideMidi); if (!m) return null;
  const cLo = range.lo + 2, cHi = range.hi - 3, ideal = (cLo + cHi) / 2 - 1;
  const cands = [];
  for (const octave of [0, -12, 12]) for (let s = -7; s <= 7; s++) {
    const lo = m.lo + s + octave, hi = m.hi + s + octave, mid = m.mid + s + octave;
    const over = Math.max(0, cLo - lo) + Math.max(0, hi - cHi);
    const score = over * 4 + Math.abs(s) * 1.1 + Math.abs(mid - ideal) * 0.12 + (octave ? 12 : 0);
    cands.push({ shift: s, octave, lo: Math.round(lo), hi: Math.round(hi), over: Math.round(over), score });
  }
  cands.sort((a, b) => a.score - b.score);
  let best = cands[0];
  if (Math.abs(best.shift) > 3) { // más de 3 solo si con 3 todavía queda bastante afuera
    const capped = cands.find((c) => Math.abs(c.shift) <= 3 && c.octave === best.octave && Math.sign(c.shift) === Math.sign(best.shift) && Math.abs(c.shift) === 3);
    if (capped && capped.over <= 2) best = capped;
  }
  return best;
}

/** Cuántos semitonos se sale la melodía de la zona cómoda del registro en un tono dado (probando también una octava arriba o abajo). */
export function rangeOver(guideMidi, range, semis) {
  const m = melodyRange(guideMidi); if (!m || !range) return null;
  const cLo = range.lo + 2, cHi = range.hi - 3;
  let best = Infinity;
  for (const o of [0, -12, 12]) { const lo = m.lo + semis + o, hi = m.hi + semis + o; best = Math.min(best, Math.max(0, cLo - lo) + Math.max(0, hi - cHi) + (o ? 0.5 : 0)); }
  return Math.round(best);
}

/** Tono sugerido por la toma: compara cómo te fue en agudos y graves. Devuelve el cambio respecto del tono de la toma. */
export function shiftFromTake(fit) {
  if (!fit) return null;
  const { accHigh: h, accLow: l, bias } = fit;
  if (h == null && l == null) return null;
  const hb = h != null && h < 0.55, lb = l != null && l < 0.55;
  if ((hb || bias < -30) && !lb) return { delta: h != null && h < 0.35 ? -2 : -1, why: 'las notas agudas te costaron más que las graves' };
  if (lb && !hb) return { delta: l < 0.35 ? 2 : 1, why: 'las notas graves te costaron más que las agudas' };
  if (hb && lb) return { delta: 0, why: 'costaron tanto agudos como graves, así que conviene practicar la melodía antes que cambiar el tono' };
  return { delta: 0, why: 'agudos y graves salieron bien' };
}

// centro de la nota: saca el vibrato y el ruido del detector (mediana de 5 y promedio de ~0.15 s dentro de cada tramo)
function vibratoCenter(midi, hop) {
  const n = midi.length, md = new Float32Array(n).fill(NaN), out = new Float32Array(n).fill(NaN), w = [];
  for (let i = 0; i < n; i++) { if (isNaN(midi[i])) continue; w.length = 0; for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < n && !isNaN(midi[j]) && Math.abs(midi[j] - midi[i]) < 3) w.push(midi[j]); w.sort((a, b) => a - b); md[i] = w[w.length >> 1]; }
  const K = Math.max(1, Math.round(0.075 / hop));
  for (let i = 0; i < n; i++) { if (isNaN(md[i])) continue; let s = 0, c = 0; for (let j = i - K; j <= i + K; j++) if (j >= 0 && j < n && !isNaN(md[j]) && Math.abs(md[j] - md[i]) < 1.5) { s += md[j]; c++; } out[i] = s / c; }
  return out;
}

/** take: {hop, midi} of the recording; guide: {hop, midi} of the song's voice. */
export function analyzeTake(take, guide, { startPos = 0, speed = 1, semis = 0, range = null, key = null, marks = null } = {}) {
  // dónde estaba la canción en cada momento de la grabación (si adelantaste, atrasaste o repetiste un tramo)
  const ms = Array.isArray(marks) && marks.length ? marks : null;
  const posAt = (tau) => {
    if (!ms) return startPos + tau * speed;
    let m = ms[0]; for (const x of ms) { if (x.rt <= tau) m = x; else break; }
    let b = m.off + (tau - m.rt);
    if (m.loop) { const a = m.loop[0] * m.ratio, e = m.loop[1] * m.ratio; if (b > e) b = a + ((b - a) % (e - a)); }
    return b / m.ratio;
  };
  // justo después de un salto le doy un momento para volver a entrar
  const settling = (tau) => ms ? ms.some((x, k) => k > 0 && tau >= x.rt && tau < x.rt + 0.8) : false;
  const y = vibratoCenter(take.midi, take.hop);
  const wrap = (v) => { let d = v % 12; if (d > 6) d -= 12; if (d < -6) d += 12; return d; };
  // nota de la guía más cercana a lo que cantaste dentro de ±tol segundos (la gente no canta clavada al tiempo)
  const nearG = (tSong, yi, tol) => {
    const c = Math.floor(tSong / guide.hop), w = Math.round(tol / guide.hop); let best = null;
    for (let k = c - w; k <= c + w; k++) { const g = guide.midi[k]; if (k < 0 || isNaN(g)) continue; const d = wrap(yi - (g + semis)); if (best == null || Math.abs(d) < Math.abs(best.d)) best = { d, g }; }
    return best;
  };
  // demora entre tu voz y la música (auriculares Bluetooth, celular lento): busco la que mejor encaja
  const fit = (lag, step) => { let n = 0, ok = 0; for (let i = 0; i < y.length; i += step) { if (isNaN(y[i])) continue; const tau = i * take.hop - lag; if (settling(tau)) continue; const b = nearG(posAt(tau), y[i], 0); if (!b) continue; n++; if (Math.abs(b.d) < 0.5) ok++; } return n > 30 ? ok / n : 0; };
  let lag = 0, base = fit(0, 3), bestF = base;
  for (let L = -0.3; L <= 1.0001; L += 0.02) { const f = fit(L, 3); if (f > bestF) { bestF = f; lag = L; } }
  if (bestF - base < 0.06) lag = 0; else lag = Math.round(lag * 100) / 100;
  const rows = [];
  let guideVoiced = 0, sung = 0;
  for (let i = 0; i < take.midi.length; i++) {
    const tau = i * take.hop - lag; if (settling(tau)) continue;
    const tSong = posAt(tau);
    const g0 = guide.midi[Math.floor(tSong / guide.hop)];
    if (isNaN(g0)) continue;
    guideVoiced++;
    if (isNaN(y[i])) continue;
    sung++;
    const b = nearG(tSong, y[i], 0.1);
    rows.push({ t: tSong, d: b.d, target: b.g + semis, y: y[i] });
  }
  if (rows.length < 60) return null;
  const inTune = (r) => Math.abs(r.d) < 0.5;
  // desvíos cortos que salen de la nota y vuelven: si pasan por notas de la escala de la canción, quedaron bien
  // y no cuentan como error; si pasan por notas de afuera, sí cuentan. No se informan en la devolución.
  const scale = key ? (key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11]) : null;
  const root = key ? ((key.pc + semis) % 12 + 12) % 12 : 0;
  const inScale = (r) => !scale || Math.abs(r.d) <= 0.6 || scale.includes(((Math.round(r.y) - root) % 12 + 12) % 12);
  let ornaments = 0;
  for (let i = 0; i < rows.length;) {
    if (inTune(rows[i])) { i++; continue; }
    let j = i; while (j < rows.length && !inTune(rows[j])) j++;
    const dur = (rows[Math.min(j, rows.length - 1)].t - rows[i].t);
    const before = i > 0 && inTune(rows[i - 1]) && rows[i].t - rows[i - 1].t < 0.15;
    const after = j < rows.length && rows[j].t - rows[j - 1].t < 0.15;
    const maxDev = Math.max(...rows.slice(i, j).map((r) => Math.abs(r.d)));
    if (dur <= 0.45 && before && after && maxDev <= 3 && rows.slice(i, j).every(inScale)) { ornaments++; for (let k = i; k < j; k++) rows[k].orn = true; }
    i = j;
  }
  const counted = rows.filter((r) => !r.orn);
  const ornInScale = null;
  const score = Math.round(100 * counted.filter(inTune).length / Math.max(1, counted.length));
  const near = rows.filter((r) => Math.abs(r.d) < 1.5);
  const bias = near.length ? near.reduce((a, r) => a + r.d, 0) / near.length * 100 : 0; // cents
  const targets = rows.map((r) => r.target).sort((a, b) => a - b), highCut = pct(targets, 0.8), lowCut = pct(targets, 0.2);
  const acc = (f) => { const x = rows.filter((r) => !r.orn && f(r)); return x.length > 20 ? x.filter(inTune).length / x.length : null; };
  const accHigh = acc((r) => r.target >= highCut), accLow = acc((r) => r.target <= lowCut), accAll = score / 100;
  // stability on held notes: frames where the target barely moves
  let devs = [];
  for (let i = 4; i < rows.length; i++) {
    const seg = rows.slice(i - 4, i + 1);
    if (seg[4].t - seg[0].t > 0.2) continue;
    const tr = Math.max(...seg.map((r) => r.target)) - Math.min(...seg.map((r) => r.target));
    if (tr < 0.3) { const mean = seg.reduce((a, r) => a + r.y, 0) / 5; devs.push(Math.sqrt(seg.reduce((a, r) => a + (r.y - mean) ** 2, 0) / 5) * 100); }
  }
  const wobble = devs.length > 30 ? devs.sort((a, b) => a - b)[Math.floor(devs.length / 2)] : 0;
  // worst 8-second window
  let worst = null, worstAcc = 1;
  const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
  for (let a = t0; a + 6 <= t1; a += 2) {
    const w = rows.filter((r) => !r.orn && r.t >= a && r.t < a + 8);
    if (w.length < 40) continue;
    const ac = w.filter(inTune).length / w.length;
    if (ac < worstAcc) { worstAcc = ac; worst = [Math.max(0, a - 0.5), a + 8]; }
  }
  const tips = [], exercises = [], needs = [];
  let suggestShift = 0;
  if (score >= 80) tips.push('Muy afinada en general. Seguí así.');
  else if (score >= 60) tips.push('Bastante afinada. Hay detalles para pulir.');
  else tips.push('Hay varias partes que se van de la melodía; vamos de a poco.');
  if (bias < -22) { tips.push(`Tendés a quedarte un poco abajo de la nota (unos ${Math.round(-bias)} centésimos). Apoyá más el aire y pensá la nota "desde arriba".`); exercises.push('Staccato "ja"'); needs.push('calante'); }
  else if (bias > 22) { tips.push(`Tendés a pasarte un poco arriba de la nota (unos ${Math.round(bias)} centésimos). Aflojá la fuerza en las notas largas.`); exercises.push('Nota larga y pareja'); needs.push('alto'); }
  if (accHigh != null && accHigh < accAll - 0.12) {
    tips.push('Las notas agudas son las que más te cuestan.');
    exercises.push('Sirena de octava'); needs.push('agudos');
    if (range) { const topNeeded = highCut; if (topNeeded > range.hi - 1) { suggestShift = -Math.min(3, Math.ceil(topNeeded - (range.hi - 1))); } }
  }
  if (accLow != null && accLow < accAll - 0.12) {
    tips.push('Las notas graves son las que más te cuestan.'); exercises.push('Trino de labios en 5 notas'); needs.push('graves');
    if (range && !suggestShift && lowCut < range.lo + 1) { suggestShift = Math.min(3, Math.ceil(range.lo + 1 - lowCut)); }
  }
  if (wobble > 20) { tips.push('En las notas largas la voz tiembla un poco. Practicá sostenerlas parejas, sin empujar.'); exercises.push('Nota larga y pareja'); needs.push('estabilidad'); }
  if (sung / guideVoiced < 0.55) tips.push('En algunas partes casi no te escuché: acercá el celular o cantá un poco más fuerte.');
  if (worst && worstAcc < accAll - 0.1) tips.push(`El tramo que más te costó va de ${fmt(worst[0])} a ${fmt(worst[1])}. Repetilo más lento.`);
  else worst = null;
  // puntaje para comparar canciones: afinación general (60%), notas altas (25%) y estabilidad (15%)
  const points = Math.max(0, Math.min(100, Math.round(0.6 * score + 25 * (accHigh != null ? accHigh : accAll) + 0.15 * Math.max(0, 100 - wobble * 2))));
  return { score, points, lag, ornaments, ornInScale, bias, accHigh, accLow, wobble, worst, tips, exercises: [...new Set(exercises)], needs, suggestShift };
}
const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

const NEED_INFO = {
  calante: { text: 'Te quedás un poco abajo de la nota.', exercise: 'Staccato "ja"' },
  alto: { text: 'Te pasás un poco arriba de la nota.', exercise: 'Nota larga y pareja' },
  agudos: { text: 'Te cuestan las notas agudas.', exercise: 'Sirena de octava' },
  graves: { text: 'Te cuestan las notas graves.', exercise: 'Trino de labios en 5 notas' },
  estabilidad: { text: 'Las notas largas tiemblan.', exercise: 'Nota larga y pareja' },
};
export function recordNeeds(needs) {
  try {
    const h = JSON.parse(localStorage.getItem(NKEY) || '[]');
    h.push({ at: Date.now(), needs }); while (h.length > 10) h.shift();
    localStorage.setItem(NKEY, JSON.stringify(h));
  } catch {}
}
export function needsSummary() {
  let h = []; try { h = JSON.parse(localStorage.getItem(NKEY) || '[]'); } catch {}
  const c = {}; for (const e of h) for (const n of e.needs) c[n] = (c[n] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ key: k, count: n, ...NEED_INFO[k] })).filter((x) => x.text);
}
