// Ensayo: "profe". Compara tu toma con la melodía, sugiere tonalidad y ejercicios. Todo en el dispositivo.
const RKEY = 'ensayo.registro', NKEY = 'ensayo.necesidades';
export function loadRange() { try { const r = JSON.parse(localStorage.getItem(RKEY) || 'null'); return r && r.hi > r.lo ? r : null; } catch { return null; } }
export function saveRange(r) { try { localStorage.setItem(RKEY, JSON.stringify(r)); } catch {} }

const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * p)))];
function melodyRange(midi) {
  const v = []; for (const m of midi) if (!isNaN(m)) v.push(m);
  if (v.length < 40) return null;
  v.sort((a, b) => a - b);
  return { lo: pct(v, 0.05), hi: pct(v, 0.95), mid: pct(v, 0.5) };
}

/** Best transposition (semitones, -7..+7) so the melody fits the singer's comfortable range. */
export function suggestKey(guideMidi, range) {
  const m = melodyRange(guideMidi); if (!m) return null;
  const cLo = range.lo + 1, cHi = range.hi - 1, ideal = cLo + (cHi - cLo) * 0.45;
  let best = null;
  for (const octave of [0, -12, 12]) for (let s = -7; s <= 7; s++) {
    const lo = m.lo + s + octave, hi = m.hi + s + octave, mid = m.mid + s + octave;
    const over = Math.max(0, cLo - lo) + Math.max(0, hi - cHi);
    const score = over * 10 + Math.abs(mid - ideal) * 0.6 + Math.abs(s) * 0.35 + (octave ? 1.5 : 0);
    if (!best || score < best.score) best = { shift: s, octave, lo: Math.round(lo), hi: Math.round(hi), over: Math.round(over), score };
  }
  return best;
}

/** take: {hop, midi} of the recording; guide: {hop, midi} of the song's voice. */
export function analyzeTake(take, guide, { startPos = 0, speed = 1, semis = 0, range = null, key = null } = {}) {
  const rows = [];
  let guideVoiced = 0, sung = 0;
  for (let i = 0; i < take.midi.length; i++) {
    const tSong = startPos + i * take.hop * speed;
    const g = guide.midi[Math.floor(tSong / guide.hop)];
    if (isNaN(g)) continue;
    guideVoiced++;
    const y = take.midi[i];
    if (isNaN(y)) continue;
    sung++;
    const target = g + semis;
    let d = (y - target) % 12; if (d > 6) d -= 12; if (d < -6) d += 12;
    rows.push({ t: tSong, d, target, y });
  }
  if (rows.length < 60) return null;
  const inTune = (r) => Math.abs(r.d) < 0.5;
  // adornos (melismas, giros cortos): un desvío breve que sale de la nota y vuelve a ella no cuenta como error
  let ornaments = 0;
  for (let i = 0; i < rows.length;) {
    if (inTune(rows[i])) { i++; continue; }
    let j = i; while (j < rows.length && !inTune(rows[j])) j++;
    const dur = (rows[Math.min(j, rows.length - 1)].t - rows[i].t);
    const before = i > 0 && inTune(rows[i - 1]) && rows[i].t - rows[i - 1].t < 0.15;
    const after = j < rows.length && rows[j].t - rows[j - 1].t < 0.15;
    const maxDev = Math.max(...rows.slice(i, j).map((r) => Math.abs(r.d)));
    if (dur <= 0.45 && before && after && maxDev <= 3) { ornaments++; for (let k = i; k < j; k++) rows[k].orn = true; }
    i = j;
  }
  const counted = rows.filter((r) => !r.orn);
  // ¿los adornos usan notas de la escala de la canción? (si sabemos la tonalidad)
  let ornInScale = null;
  if (key && ornaments) {
    const scale = key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11];
    const root = ((key.pc + semis) % 12 + 12) % 12;
    const orn = rows.filter((r) => r.orn && Math.abs(r.d) > 0.6);
    if (orn.length >= 10) ornInScale = orn.filter((r) => scale.includes(((Math.round(r.y) - root) % 12 + 12) % 12)).length / orn.length;
  }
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
  if (ornaments >= 3) {
    let t = `Hiciste ${ornaments} adornos cortos (giros que salen de la nota y vuelven). No los conté como error.`;
    if (ornInScale != null) t += ornInScale >= 0.8 ? ' Usan notas de la escala de la canción, así que van con la armonía.' : ornInScale >= 0.6 ? ' La mayoría usa notas de la escala; algunos pasan por notas de afuera, que pueden sonar raras.' : ' Varios pasan por notas que no son de la escala de la canción: probá adornos más cortos o con notas vecinas.';
    tips.push(t + ' Si cambiás una nota a propósito y la sostenés, eso sí lo cuento, porque no puedo saber si fue a propósito.');
  }
  if (bias < -22) { tips.push(`Tendés a quedarte un poco abajo de la nota (unos ${Math.round(-bias)} centésimos). Apoyá más el aire y pensá la nota "desde arriba".`); exercises.push('Staccato "ja"'); needs.push('calante'); }
  else if (bias > 22) { tips.push(`Tendés a pasarte un poco arriba de la nota (unos ${Math.round(bias)} centésimos). Aflojá la fuerza en las notas largas.`); exercises.push('Nota larga y pareja'); needs.push('alto'); }
  if (accHigh != null && accHigh < accAll - 0.12) {
    tips.push('Las notas agudas son las que más te cuestan.');
    exercises.push('Sirena de octava'); needs.push('agudos');
    if (range) { const topNeeded = highCut; if (topNeeded > range.hi - 1) { suggestShift = -Math.min(3, Math.ceil(topNeeded - (range.hi - 1))); tips.push(`Esta tonalidad te lleva arriba de tu registro cómodo: probá bajarla ${-suggestShift}.`); } }
  }
  if (accLow != null && accLow < accAll - 0.12) {
    tips.push('Las notas graves son las que más te cuestan.'); exercises.push('Trino de labios en 5 notas'); needs.push('graves');
    if (range && !suggestShift && lowCut < range.lo + 1) { suggestShift = Math.min(3, Math.ceil(range.lo + 1 - lowCut)); tips.push(`Esta tonalidad te lleva abajo de tu registro: probá subirla ${suggestShift}.`); }
  }
  if (wobble > 28) { tips.push('En las notas largas la voz tiembla un poco. Practicá sostenerlas parejas, sin empujar.'); exercises.push('Nota larga y pareja'); needs.push('estabilidad'); }
  if (sung / guideVoiced < 0.55) tips.push('En algunas partes casi no te escuché: acercá el celular o cantá un poco más fuerte.');
  if (worst && worstAcc < accAll - 0.1) tips.push(`El tramo que más te costó va de ${fmt(worst[0])} a ${fmt(worst[1])}. Repetilo más lento.`);
  else worst = null;
  // puntaje para comparar canciones: afinación general (60%), notas altas (25%) y estabilidad (15%)
  const points = Math.max(0, Math.min(100, Math.round(0.6 * score + 25 * (accHigh != null ? accHigh : accAll) + 0.15 * Math.max(0, 100 - wobble * 2))));
  return { score, points, ornaments, ornInScale, bias, accHigh, accLow, wobble, worst, tips, exercises: [...new Set(exercises)], needs, suggestShift };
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
