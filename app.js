// Ensayo: karaoke, cambio de tono y práctica de canto. Todo corre en el navegador.
import { noteName, keyName, midiToHz, hzToMidi, yin, toI16, fromI16, cleanGuide } from './audio-utils.js?v=23';
import { SERVER_SPACE, SUPABASE_URL, SUPABASE_KEY } from './config.js';
const SEP_FN = SUPABASE_URL && SUPABASE_KEY ? SUPABASE_URL.replace(/\/+$/, '') + '/functions/v1/separar' : '';
import { analyzeTake, suggestKey, shiftFromTake, rangeOver, loadRange, saveRange, needsSummary, recordNeeds } from './coach.js?v=23';
import { buildHarmonies, synthHarmony } from './harmony.js?v=23';

{
const $ = (id) => document.getElementById(id);
const APP_VERSION = '23';
// si hay una versión más nueva en el sitio, recargamos una vez para no quedar con la guardada
(async () => {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return;
    const v = String((await r.json()).v || '');
    if (v && v !== APP_VERSION && sessionStorage.getItem('ensayo.reload') !== v) { sessionStorage.setItem('ensayo.reload', v); location.replace(location.pathname + '?v=' + v + location.hash); }
  } catch {}
})();
const SR = 44100;
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMobile = isIOS || /Android|Mobile/i.test(navigator.userAgent);
const inClaude = () => !!(window.claude && typeof window.claude.use === 'function');

// ---------- toast ----------
let toastT = 0;
function toast(msg, ms = 4200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms); }

// ---------- tabs ----------
const tabs = [['tab-song', 'v-song'], ['tab-warm', 'v-warm'], ['tab-group', 'v-group'], ['tab-help', 'v-help']];
function showTab(id) {
  if (id !== 'tab-warm') { try { stopWarm(); } catch {} }
  for (const [t, v] of tabs) { const on = t === id; const tb = $(t); if (!tb) continue; tb.setAttribute('aria-selected', on); $(v).hidden = !on; }
  if (id === 'tab-song' && $('player').hidden) renderLibrary();
  $('backHome').hidden = !(id === 'tab-song' && !$('player').hidden);
  window.scrollTo(0, 0);
  if (id === 'tab-warm') { requestAnimationFrame(drawKbd); renderForYou(); }
  if (id === 'tab-group') window.EnsayoGroup?.refresh?.();
  try { if (!/unirme=/.test(location.hash)) history.replaceState(null, '', id === 'tab-song' ? location.pathname : '#' + id.slice(4)); } catch {}
}
for (const [t] of tabs) $(t)?.addEventListener('click', () => showTab(t));
const startTab = { '#warm': 'tab-warm', '#help': 'tab-help', '#group': 'tab-group' }[location.hash];
if (startTab) showTab(startTab);

// ---------- IndexedDB (optional) ----------
let dbP = null;
function db() {
  if (dbP) return dbP;
  dbP = new Promise((res) => {
    try {
      const r = indexedDB.open('ensayo', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('songs', { keyPath: 'id' }); d.createObjectStore('takes', { keyPath: 'id', autoIncrement: true }); d.createObjectStore('models'); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
    } catch { res(null); }
  });
  return dbP;
}
async function idb(store, mode, fn) {
  const d = await db(); if (!d) return undefined;
  return new Promise((res) => {
    try {
      const tx = d.transaction(store, mode), st = tx.objectStore(store); let out;
      const r = fn(st); if (r) r.onsuccess = () => { out = r.result; };
      tx.oncomplete = () => res(out); tx.onerror = tx.onabort = () => res(undefined);
    } catch { res(undefined); }
  });
}
const idbGet = (s, k) => idb(s, 'readonly', (st) => st.get(k));
const idbPut = (s, v, k) => idb(s, 'readwrite', (st) => (k === undefined ? st.put(v) : st.put(v, k)));
const idbDel = (s, k) => idb(s, 'readwrite', (st) => st.delete(k));
const idbAll = (s) => idb(s, 'readonly', (st) => st.getAll());

// ---------- audio context ----------
let ctx = null, master = null;
function audio() {
  if (!ctx) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    master = ctx.createGain(); master.connect(ctx.destination);
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}

// ---------- file saving ----------
async function saveFile(filename, blob) {
  if (inClaude()) {
    const d = await window.claude.use('downloads').catch(() => null);
    if (!d) { toast('En esta vista no se pueden descargar archivos. Abrí la app en el navegador de tu compu.'); return false; }
    try { await d.save({ filename, data: blob }); return true; }
    catch (e) { if (e && e.code !== 'declined') toast('No se pudo descargar: ' + (e.message || e.code)); return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return true;
}
let mp3W = null, mp3Id = 0; const mp3Jobs = new Map();
function encodeMp3(channels, sr, onP, kbps = 192) {
  if (!mp3W) {
    mp3W = new Worker(new URL('./mp3-worker.js', import.meta.url));
    mp3W.onmessage = (e) => { const j = mp3Jobs.get(e.data.id); if (!j) return; if (e.data.type === 'progress') j.onP?.(e.data.p); else { mp3Jobs.delete(e.data.id); e.data.type === 'done' ? j.res(e.data.blob) : j.rej(new Error(e.data.message)); } };
  }
  return new Promise((res, rej) => { const id = ++mp3Id; mp3Jobs.set(id, { res, rej, onP }); mp3W.postMessage({ id, channels: channels.map((c) => c.slice()), sr, kbps }); });
}

// ---------- analysis worker ----------
let anW = null, anId = 0; const anJobs = new Map();
function analyze(kind, mono, sr) {
  if (!anW) { anW = new Worker(new URL('./analysis-worker.js?v=23', import.meta.url), { type: 'module' }); anW.onmessage = (e) => { const j = anJobs.get(e.data.id); anJobs.delete(e.data.id); e.data.ok ? j.res(e.data) : j.rej(new Error(e.data.message)); }; }
  return new Promise((res, rej) => { const id = ++anId; anJobs.set(id, { res, rej }); anW.postMessage({ id, kind, mono, sr }); });
}
const monoOf = (ch) => { const n = ch[0].length, m = new Float32Array(n); const r = ch[1] || ch[0]; for (let i = 0; i < n; i++) m[i] = 0.5 * (ch[0][i] + r[i]); return m; };

// ---------- song state ----------
const S = {
  song: null,          // {id, name, file(Blob), duration}
  mix: null,           // [L,R] Float32 @44.1k
  voc: null,           // [L,R] or null
  back: null,          // [L,R] coros (si se separaron)
  inst: null,          // [L,R] (mix - voc) or mix
  key: null,           // {pc, mode}
  guide: null,         // {hop, midi}
  semis: 0, speed: 1, formants: true,
  harms: null, harm: null, bufHarm: null, // armonías sugeridas y la elegida
  bufInst: null, bufVoc: null, bufBack: null, ratio: 1, // current rendered AudioBuffers + time ratio (1/speed)
  peaks: null,
};

// ---------- player ----------
const P = { playing: false, srcs: [], gInst: null, gVoc: null, gBack: null, gHarm: null, startCtx: 0, startBuf: 0, loop: false, A: 0, B: 0, pos: 0, onEnd: null };
const MUTE = { inst: false, voc: false, back: false, harm: false };
function syncMute() {
  for (const [k, id, row, name] of [['inst', 'mInst', 'gInst', 'la música'], ['voc', 'mVoc', 'vocFader', 'la voz'], ['back', 'mBack', 'backFader', 'los coros'], ['harm', 'mHarm', 'harmFader', 'la armonía']]) {
    const b = $(id); b.setAttribute('aria-pressed', MUTE[k]);
    b.setAttribute('aria-label', (MUTE[k] ? 'Activar ' : 'Silenciar ') + name);
    b.closest('.strip').classList.toggle('off', MUTE[k]);
  }
  const hint = !S.voc ? '' : MUTE.voc && !MUTE.inst ? 'Karaoke: solo música' : !MUTE.voc && MUTE.inst ? 'Solo la voz' : MUTE.voc && MUTE.inst ? 'Todo silenciado' : 'Voz y música';
  $('mixHint').textContent = hint;
  if (P.gInst) gains();
}
for (const [k, id] of [['inst', 'mInst'], ['voc', 'mVoc'], ['back', 'mBack'], ['harm', 'mHarm']]) $(id).onclick = () => { MUTE[k] = !MUTE[k]; syncMute(); };
function gains() {
  audio();
  if (!P.gInst) { P.gInst = ctx.createGain(); P.gVoc = ctx.createGain(); P.gBack = ctx.createGain(); P.gHarm = ctx.createGain(); P.gInst.connect(master); P.gVoc.connect(master); P.gBack.connect(master); P.gHarm.connect(master); }
  P.gInst.gain.value = MUTE.inst ? 0 : $('gInst').value / 100;
  P.gVoc.gain.value = S.bufVoc && !MUTE.voc ? $('gVoc').value / 100 : 0;
  P.gBack.gain.value = S.bufBack && !MUTE.back ? $('gBack').value / 100 : 0;
  P.gHarm.gain.value = S.bufHarm && !MUTE.harm ? $('gHarm').value / 100 : 0;
}
function songPos() {
  if (!P.playing) return P.pos;
  let b = P.startBuf + (ctx.currentTime - P.startCtx);
  if (P.loop) { const a = P.A * S.ratio, e = P.B * S.ratio; if (b > e) b = a + ((b - a) % (e - a)); }
  return Math.max(0, Math.min(S.song.duration, b / S.ratio));
}
function play(at = songPos(), when = 0) {
  if (!S.bufInst) return;
  stopSources(); gains();
  if (P.loop && (at < P.A || at >= P.B)) at = P.A;
  if (at >= S.song.duration - 0.05) at = 0;
  const t = when || ctx.currentTime + 0.03, off = at * S.ratio;
  for (const [buf, g] of [[S.bufInst, P.gInst], [S.bufVoc, P.gVoc], [S.bufBack, P.gBack], [S.bufHarm, P.gHarm]]) {
    if (!buf) continue;
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(g);
    if (P.loop) { s.loop = true; s.loopStart = P.A * S.ratio; s.loopEnd = P.B * S.ratio; }
    s.start(t, off); P.srcs.push(s);
  }
  const first = P.srcs[0];
  first.onended = () => { if (P.srcs[0] === first && P.playing) { P.playing = false; P.pos = 0; P.onEnd?.(); syncPlayBtn(); if (!R.on) keepAwake(false); } };
  P.playing = true; P.startCtx = t; P.startBuf = off; P.pos = at;
  if (R.on && R.marks) R.marks.push({ T: t, off, ratio: S.ratio, loop: P.loop ? [P.A, P.B] : null });
  keepAwake(true);
  syncPlayBtn();
  return t;
}
function stopSources() { for (const s of P.srcs) { try { s.onended = null; s.stop(); } catch {} s.disconnect(); } P.srcs = []; }
function pause() { if (!P.playing) return; P.pos = songPos(); stopSources(); P.playing = false; syncPlayBtn(); if (!R.on) keepAwake(false); }
// que no se apague la pantalla mientras suena la canción o grabás
let wakeLk = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLk && document.visibilityState === 'visible') { wakeLk = await navigator.wakeLock?.request('screen'); wakeLk?.addEventListener?.('release', () => { wakeLk = null; }); }
    else if (!on && wakeLk) { const w = wakeLk; wakeLk = null; await w.release(); }
  } catch { wakeLk = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (P.playing || R.on) keepAwake(true);
  // si el cambio de tono quedó frenado mientras la app estaba en segundo plano, lo retomo
  setTimeout(() => { if (!$('rbRun').hidden && Date.now() - (RB.lastProg || 0) > 8000) { toast('Retomo el cambio de tono.'); scheduleRender(0); } }, 4000);
});
function seek(t) { t = Math.max(0, Math.min(S.song.duration - 0.01, t)); trail.length = 0; if (P.playing) play(t); else P.pos = t; }
function syncPlayBtn() { const b = $('play'); b.textContent = P.playing ? '❚❚' : '▶'; b.setAttribute('aria-label', P.playing ? 'Pausa' : 'Reproducir'); }
$('play').onclick = () => { audio(); if (P.playing) { if (R.on) stopRecording(); else pause(); } else play(); };
$('back').onclick = () => seek(songPos() - 5);
$('fwd').onclick = () => seek(songPos() + 5);
for (const [id, out] of [['gInst', 'oInst'], ['gVoc', 'oVoc'], ['gBack', 'oBack'], ['gHarm', 'oHarm']]) $(id).oninput = () => { $(out).textContent = $(id).value; if (P.gInst) gains(); };
$('loopBtn').onclick = () => { if (P.loop) return setLoop(false); const t = songPos(); setLoop(true, Math.max(0, t - 1), Math.min(S.song.duration, t + 11)); if (!P.playing) play(P.A); };
$('loopOff').onclick = () => { setLoop(false); if (S.speed !== 1) setSpeedTo(1); };
for (const c of document.querySelectorAll('#loopBar [data-sp]')) c.onclick = () => setSpeedTo(+c.dataset.sp / 100);
function setSpeedTo(sp) {
  S.speed = sp; $('speed').value = Math.round(sp * 100); $('oSpeed').textContent = Math.round(sp * 100) + '%';
  for (const c of document.querySelectorAll('#loopBar [data-sp]')) c.setAttribute('aria-pressed', +c.dataset.sp === Math.round(sp * 100));
  scheduleRender(50);
}
setInterval(() => { if (!$('loopBar').hidden) $('loopNote').textContent = !$('rbRun').hidden ? 'Preparando la versión más lenta… unos segundos.' : 'Más lento no cambia el tono ni deforma la voz.'; }, 500);
function setLoop(on, a, b) {
  if (a !== undefined) { P.A = a; P.B = b; }
  if (on && !(P.B > P.A + 0.5)) { const t = songPos(); P.A = Math.max(0, t - 1); P.B = Math.min(S.song.duration, P.A + 12); }
  const was = P.playing, t = songPos(); P.loop = on;
  $('loopBtn').setAttribute('aria-pressed', on); $('loopBtn').textContent = on ? 'Repitiendo' : 'Repetir';
  $('loopBar').hidden = !on;
  if (on) { $('loopText').textContent = `Repitiendo de ${fmt(P.A)} a ${fmt(P.B)}. Para otro tramo, salí, mové la canción y tocá Repetir.`; for (const c of document.querySelectorAll('#loopBar [data-sp]')) c.setAttribute('aria-pressed', +c.dataset.sp === Math.round(S.speed * 100)); }
  if (was) play(on ? P.A : t);
  drawWave();
}

// ---------- loading a song ----------
const drop = $('drop');
$('file').onchange = (e) => { const f = e.target.files[0]; if (f) loadFile(f); e.target.value = ''; };
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
$('newSong').onclick = () => $('file').click();
function showPlayer(on) {
  $('home').hidden = on; $('player').hidden = !on; $('backHome').hidden = !on;
  if (!on) { renderLibrary(); }
  window.scrollTo(0, 0);
}
$('backHome').onclick = () => { if (R.on) stopRecording(); pause(); showPlayer(false); };
function openSheet(id) { const el = $(id); el.hidden = false; }
let closeSheets = function () { for (const el of document.querySelectorAll('.sheetbg')) el.hidden = true; };
for (const el of document.querySelectorAll('.sheetbg')) el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) closeSheets(); });
// cada hoja tiene una X arriba y se cierra deslizando hacia abajo desde arriba
for (const sh of document.querySelectorAll('.sheet')) {
  const x = document.createElement('button'); x.className = 'sheetx'; x.type = 'button'; x.setAttribute('aria-label', 'Cerrar'); x.textContent = '✕';
  x.onclick = () => closeSheets(); sh.prepend(x);
  let y0 = null, dy = 0;
  sh.addEventListener('touchstart', (e) => { y0 = sh.scrollTop <= 0 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  sh.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = e.touches[0].clientY - y0; if (dy > 0 && sh.scrollTop <= 0) sh.style.transform = `translateY(${dy}px)`; else { sh.style.transform = ''; if (dy < 0) y0 = null; } }, { passive: true });
  sh.addEventListener('touchend', () => { const close = y0 != null && dy > 90; sh.style.transform = ''; y0 = null; if (close) closeSheets(); }, { passive: true });
}
$('toneBtn').onclick = () => { renderScale(); openSheet('toneSheet'); if (S.guide) $('suggestBtn').onclick(); };
$('takesBtn').onclick = () => { renderTakes(); openSheet('takesSheet'); };
$('stReset').onclick = () => setSemis(0);
function renderScale() {
  const sc = $('scale'); sc.textContent = '';
  for (let i = -12; i <= 12; i += 1) { const t = document.createElement('i'); if (i === S.semis) t.className = 'on'; else if (i === 0) t.className = 'zero'; sc.appendChild(t); }
}

async function fileId(blob) {
  try { const h = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()); return [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join(''); }
  catch { return 'f' + blob.size + '-' + (blob.name || '').replace(/\W/g, ''); }
}
async function decode(blob) {
  const ab = await blob.arrayBuffer();
  const off = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 1, SR);
  const buf = await new Promise((res, rej) => { const p = off.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
  const L = buf.getChannelData(0).slice(), R = buf.numberOfChannels > 1 ? buf.getChannelData(1).slice() : L.slice();
  if (buf.sampleRate !== SR) throw new Error('sample rate');
  return [L, R];
}
async function loadFile(file, record) {
  audio();
  if (R.on) stopRecording();
  pause(); cancelSeparation(); cancelRender();
  showPlayer(true);
  $('songName').textContent = record?.name || file.name.replace(/\.[^.]+$/, '');
  $('keyTag').textContent = 'Cargando…'; $('sepTag').textContent = '';
  try { S.mix = await decode(file); }
  catch { toast('No pude leer ese archivo. Probá con un MP3 o un WAV.'); showPlayer(false); return; }
  const id = record?.id || await fileId(file);
  S.song = { id, name: $('songName').textContent, file, duration: S.mix[0].length / SR };
  S.voc = null; S.back = null; S.inst = S.mix; S.guide = null; S.guideRaw = null; S.quality = null; S.key = null; S.bufInst = S.bufVoc = null;
  S.semis = 0; S.speed = 1; S.bufBack = null; S.harms = null; S.harm = null; S.bufHarm = null; $('harmTag').hidden = true; $('harmFader').hidden = true; $('stOut').textContent = '0'; MUTE.voc = false; MUTE.inst = false; $('coach').hidden = true; $('speed').value = 100; $('oSpeed').textContent = '100%';
  P.pos = 0; P.loop = false; P.A = P.B = 0; setLoop(false); trail.length = 0;
  computePeaks();
  const rec = record || await idbGet('songs', id);
  S.lyrics = rec?.lyrics || ''; S.lyrSync = rec?.lyrSync || null; S.yt = rec?.yt || ''; S.lyrAuto = rec?.lyrAuto !== false; renderLyrics();
  if (rec && rec.vocL) {
    const vL = fromI16(new Int16Array(await rec.vocL.arrayBuffer())), vR = fromI16(new Int16Array(await rec.vocR.arrayBuffer()));
    let inst = null;
    if (rec.instL) inst = [fromI16(new Int16Array(await rec.instL.arrayBuffer())), fromI16(new Int16Array(await rec.instR.arrayBuffer()))];
    let back = null;
    if (rec.backL) back = [fromI16(new Int16Array(await rec.backL.arrayBuffer())), fromI16(new Int16Array(await rec.backR.arrayBuffer()))];
    if (vL.length === S.mix[0].length) { S.quality = rec.quality || 'alta'; setVocals([vL, vR], false, inst, back); }
    if (rec.key) S.key = rec.key;
    if (rec.guideMidi) setGuide(rec.guideHop, new Float32Array(await rec.guideMidi.arrayBuffer()));
    if (S.voc && rec.guideV !== GUIDE_V) { const sid = id; analyze('guide', monoOf(S.voc), SR).then((r) => { if (S.song?.id !== sid) return; setGuide(r.hop, r.midi); saveMeta({ guideHop: r.hop, guideMidi: new Blob([r.midi]), guideV: GUIDE_V }); }).catch(() => {}); }
  } else if (!rec) {
    idbPut('songs', { id, name: S.song.name, addedAt: Date.now(), duration: S.song.duration, file });
    try { navigator.storage?.persist?.(); } catch {}
  }
  updateSepUI();
  applyRaw();
  renderTakes();
  if (SEP_FN && !S.voc && loadPend(id)) setTimeout(() => { if (S.song?.id === id && !SEP.running) runSeparation(); }, 300);
  setTimeout(() => { if (S.song?.id === id) resumeLyrics(id); }, 600);
  if (!S.key) analyze('key', monoOf(S.inst), SR).then((r) => { S.key = r.key; refreshGuide(); updateKeyUI(); saveMeta({ key: S.key }); }).catch(() => {});
  updateKeyUI();
  if (pendingTone != null) { const t = pendingTone; pendingTone = null; if (t) setSemis(t); }
}
async function saveMeta(patch) {
  const rec = await idbGet('songs', S.song.id); if (!rec) return;
  Object.assign(rec, patch); await idbPut('songs', rec);
}
function fitLen(ch, n) { return ch.map((a) => { if (a.length === n) return a; const o = new Float32Array(n); o.set(a.subarray(0, Math.min(n, a.length))); return o; }); }
function setVocals(v, fresh, inst, back) {
  const n = S.mix[0].length;
  S.back = back ? fitLen(back, n) : null;
  if (back && v) v = [0, 1].map((c) => { const o = new Float32Array(n); const a = fitLen(v, n)[c], b = S.back[c]; for (let i = 0; i < n; i++) o[i] = a[i] - b[i]; return o; });
  S.voc = fitLen(v, n);
  if (inst) S.inst = fitLen(inst, n);
  else { S.inst = [new Float32Array(n), new Float32Array(n)]; for (let c = 0; c < 2; c++) { const m = S.mix[c], vv = S.voc[c], o = S.inst[c]; for (let i = 0; i < n; i++) o[i] = m[i] - vv[i]; } }
  v = S.voc;
  if (fresh) {
    analyze('guide', monoOf(v), SR).then((r) => { setGuide(r.hop, r.midi); saveMeta({ guideHop: r.hop, guideMidi: new Blob([r.midi]), guideV: GUIDE_V }); }).catch(() => {});
    analyze('key', monoOf(S.inst), SR).then((r) => { S.key = r.key; refreshGuide(); updateKeyUI(); saveMeta({ key: r.key }); }).catch(() => {});
    const meta = { vocL: new Blob([toI16(v[0])]), vocR: new Blob([toI16(v[1])]), quality: S.quality, instL: null, instR: null };
    if (inst) { meta.instL = new Blob([toI16(S.inst[0])]); meta.instR = new Blob([toI16(S.inst[1])]); }
    meta.backL = S.back ? new Blob([toI16(S.back[0])]) : null; meta.backR = S.back ? new Blob([toI16(S.back[1])]) : null;
    meta.renders = {}; // la voz cambió: los tonos guardados ya no sirven
    saveMeta(meta);
  }
}
function toBuffer(ch) { const b = ctx.createBuffer(2, ch[0].length, SR); b.copyToChannel(ch[0], 0); b.copyToChannel(ch[1], 1); return b; }
function applyRaw() {
  if (S.semis === 0 && S.speed === 1) { swapBuffers(S.inst, S.voc, 1, S.back); } else scheduleRender(0);
}
function swapBuffers(inst, voc, ratio, back) {
  const t = songPos(), was = P.playing;
  S.bufInst = toBuffer(inst); S.bufVoc = voc ? toBuffer(voc) : null; S.bufBack = back ? toBuffer(back) : null; S.ratio = ratio;
  S.bufHarm = harmBuffer();
  if (was) play(t); else P.pos = t;
  gains();
}
function canImproveEarly() { return S.quality === 'rapida'; }
function updateSepUI() {
  const has = !!S.voc;
  $('vocFader').hidden = !has; $('vocHelp').hidden = !has; $('backFader').hidden = !S.back;
  $('corosOpt').hidden = !!SEP_FN || (has && !canImproveEarly());
  $('sepTag').textContent = has ? (S.quality === 'rapida' ? 'Voz separada (versión rápida)' : 'Voz separada') : 'Con voz original';
  const canImprove = has && S.quality === 'rapida';
  $('sepIdle').hidden = (has && !canImprove) || SEP.running; $('sepRun').hidden = !SEP.running;
  $('sepBtn').textContent = canImprove ? 'Mejorar la separación' : 'Sacar la voz';
  $('sepNote').textContent = canImprove ? 'Con el servidor o en una compu queda con mejor calidad.' : 'Deja la pista de karaoke y la melodía para guiarte.';
  syncMute();
}
// melodía de referencia: guardo la cruda y uso la limpia (sin notas sueltas, saltos de octava ni pasos entre notas)
const GUIDE_V = 2;
function setGuide(hop, raw) { S.guideRaw = { hop, midi: raw }; refreshGuide(); }
function refreshGuide() { if (!S.guideRaw) return; S.guide = { hop: S.guideRaw.hop, midi: cleanGuide(S.guideRaw.midi, S.guideRaw.hop, S.key) }; S.harms = null; }
const flatKey = (pc, mode) => mode === 'major' ? [5, 10, 3, 8, 1].includes(pc) : [2, 7, 0, 5, 10].includes(pc);
const ES_SHARP = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'], ES_FLAT = ['Do', 'Reb', 'Re', 'Mib', 'Mi', 'Fa', 'Solb', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
function keyEs(pc, mode) { pc = ((pc % 12) + 12) % 12; return (flatKey(pc, mode) ? ES_FLAT : ES_SHARP)[pc] + (mode === 'minor' ? ' m' : ''); }
// "+2 (Re m)": semitonos respecto del original y la tonalidad que queda
function toneLabel(semis) {
  const n = (semis > 0 ? '+' : '') + semis;
  return S.key ? `${n} (${keyEs(S.key.pc + semis, S.key.mode)})` : n;
}
function updateKeyUI() {
  renderScale();
  const sgn = S.semis ? ` ${S.semis > 0 ? '+' : ''}${S.semis}` : '';
  if (!S.key) { $('keyTag').textContent = 'Tonalidad: analizando…'; $('keyLine').textContent = S.semis ? `${sgn.trim()} semitonos` : ''; $('keyFrom').textContent = '…'; $('keyTo').textContent = sgn.trim() || '0'; $('toneShort').textContent = sgn.trim() || '0'; return; }
  const from = keyName(S.key.pc, S.key.mode, flatKey(S.key.pc, S.key.mode));
  const np = (S.key.pc + S.semis + 120) % 12, to = keyName(np, S.key.mode, flatKey(np, S.key.mode));
  const short = (k) => k.match(/\(([^)]+)\)/)[1];
  $('keyFrom').textContent = from.split(' (')[0]; $('keyTo').textContent = keyEs(np, S.key.mode);
  $('toneShort').textContent = S.semis ? toneLabel(S.semis) : keyEs(np, S.key.mode); $('toneShort').classList.toggle('long', $('toneShort').textContent.length > 6);
  $('keyTag').textContent = S.semis ? `Tonalidad: ${from.split(' (')[0]} → ${to.split(' (')[0]} (${S.semis > 0 ? '+' : ''}${S.semis})` : 'Tonalidad: ' + from;
  $('keyLine').textContent = to.split(' (')[0] + ' · ' + (S.semis ? `${Math.abs(S.semis)} ${Math.abs(S.semis) === 1 ? 'semitono' : 'semitonos'} más ${S.semis > 0 ? 'agudo' : 'grave'} que el original` : 'tono original');
}
$('suggestBtn').onclick = () => suggestTone().catch((e) => { $('suggestOut').textContent = 'No pude calcular el tono: ' + (e.message || e); });
async function suggestTone() {
  const out = $('suggestOut');
  if (!S.guide) { out.textContent = 'Primero tocá "Sacar la voz": necesito la melodía para saber qué tan aguda o grave es.'; return; }
  const range = loadRange(), rec = S.song ? await idbGet('songs', S.song.id) : null, fit = rec?.fit || null;
  const r = range ? (suggestKey(S.guide.midi, range) || (S.guideRaw && suggestKey(S.guideRaw.midi, range))) : null;
  let target = null, text = '';
  const t = shiftFromTake(fit);
  if (t) { // manda la toma; el registro es un complemento
    target = Math.max(-7, Math.min(7, fit.semis + t.delta));
    text = `Tono sugerido: ${toneLabel(target)}${target === 0 ? ', el original' : ''}. Lo saco de tu última toma: ${t.why}` + (fit.semis !== S.semis ? ` (la grabaste en ${toneLabel(fit.semis)})` : '') + '.';
    if (r && Math.abs(r.shift - target) >= 2 && !r.octave) text += ` Por tu registro también podría andar ${toneLabel(r.shift)}; si querés, probalo y compará el puntaje.`;
  } else if (r) {
    target = r.shift;
    const oct = r.octave > 0 ? ', cantándola una octava más aguda' : r.octave < 0 ? ', cantándola una octava más grave' : '';
    text = `Tono sugerido: ${toneLabel(r.shift)}${r.shift === 0 ? ', el original' : ''}. Lo saco de tu registro${oct}: la melodía va de ${noteName(r.lo)} a ${noteName(r.hi)}.` +
      (r.over > 0 ? ` Igual quedan notas ${r.over} ${r.over === 1 ? 'semitono' : 'semitonos'} afuera de tu zona cómoda.` : '') + ' Para afinarlo mejor, tocá "Probar cantando": lo que cantás manda más que el registro.';
  } else {
    out.textContent = 'Tocá "Probar cantando": cantás 20 segundos de la parte más aguda y te digo qué tono te conviene. Si además medís tu voz en Calentar, pestaña "Mi voz", lo uso como complemento.';
    return;
  }
  out.textContent = text;
  if (target === S.semis) out.append(' Ya lo tenés puesto.');
  if (target !== S.semis) { const b = document.createElement('button'); b.className = 'btn small primary'; b.textContent = `Usar ${toneLabel(target)}`; b.onclick = () => { setSemis(target); b.remove(); }; out.append(' ', b); }
};

// ---------- separation ----------
const SEP = { running: false, workers: [], cancel: false };
const SEGMENT = Math.floor(7.8 * SR), OVERLAP = 0.25, STRIDE = Math.floor((1 - OVERLAP) * SEGMENT);
function setSep(text, frac) { $('sepStatus').textContent = text; if (frac !== undefined) $('sepBar').style.width = (100 * frac).toFixed(1) + '%'; }
async function getModel(onP) {
  const cached = await idbGet('models', 'htdemucs-v4');
  if (cached && cached.size > 1e8) return new Uint8Array(await cached.arrayBuffer());
  const man = await (await fetch(new URL('./model/manifest.json', import.meta.url))).json();
  const out = new Uint8Array(man.total); let got = 0;
  for (const p of man.parts) {
    const r = await fetch(new URL('./model/' + p.name, import.meta.url));
    if (!r.ok) throw new Error('modelo ' + r.status);
    const rd = r.body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done) break; out.set(value, got); got += value.length; onP(got / man.total); if (SEP.cancel) throw new Error('cancelled'); }
  }
  if (got !== man.total) throw new Error('modelo incompleto');
  idbPut('models', new Blob([out]), 'htdemucs-v4');
  return out;
}
async function pickBackend() {
  let gpu = false;
  try { if (navigator.gpu) { const a = await navigator.gpu.requestAdapter(); gpu = !!a; } } catch {}
  const cores = navigator.hardwareConcurrency || 2, mem = navigator.deviceMemory || 8;
  let cpuWorkers = Math.max(1, Math.min(4, cores - 1));
  if (mem <= 4 || isMobile) cpuWorkers = 1; else if (mem <= 8) cpuWorkers = Math.min(cpuWorkers, 3);
  return { gpu, cpuWorkers };
}
function startWorker(model, ep) {
  return new Promise((res, rej) => {
    const w = new Worker(new URL('./sep-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { if (e.data.type === 'ready') { w.ep = e.data.ep; res(w); } else if (e.data.type === 'error') rej(new Error(e.data.message)); };
    w.onerror = (e) => rej(new Error(e.message || 'worker'));
    const copy = model.slice(); w.postMessage({ type: 'init', model: copy, ep }, [copy.buffer]);
    SEP.workers.push(w);
  });
}
$('sepBtn').onclick = () => runSeparation();
if (SEP_FN) $('corosOpt').hidden = true;
$('sepCancel').onclick = () => { cancelSeparation(); toast('Separación cancelada.'); };
function cancelSeparation() { SEP.cancel = true; if (S.song) savePend(S.song.id, null); try { SEP.job?.cancel?.(); } catch {} for (const w of SEP.workers) w.terminate(); SEP.workers = []; if (SEP.running) { SEP.running = false; updateSepUI(); } }
async function runSeparation() {
  if (SEP.running || !S.mix) return;
  const songId = S.song.id;
  if ((SEP_FN || SERVER_SPACE) && navigator.onLine !== false) {
    SEP.running = true; SEP.cancel = false; updateSepUI();
    let err = null;
    try { await (SEP_FN ? runReplicate(songId) : runServer(songId)); SEP.running = false; updateSepUI(); return; }
    catch (e) { err = e; }
    SEP.running = false; updateSepUI();
    if (SEP.cancel || S.song?.id !== songId) return;
    const msg = String(err && (err.message || err) || '');
    if (err?.cupo) {
      const go = await choose('Por hoy no quedan separaciones', msg + ' La versión rápida saca bastante la voz, pero pueden quedar restos.', 'Esperar', 'Seguir con menos calidad');
      if (!go) return;
      return runLight(songId);
    }
    if (/quota|exceeded|cupo/i.test(msg)) {
      const m = msg.match(/(\d+):(\d\d):(\d\d)/); const when = m ? ` en ${+m[1] ? m[1] + ' h ' : ''}${+m[2]} min` : ' mañana';
      const go = await choose('Ya usaste las separaciones gratis de hoy',
        `Podés volver${when} y sacar la voz con la mejor calidad, o seguir ahora con ${isMobile ? 'una versión más simple: saca bastante la voz, pero pueden quedar restos' : 'esta compu: tarda unos minutos y la calidad es un poco menor'}.`,
        'Esperar', isMobile ? 'Seguir con menos calidad' : 'Seguir en esta compu');
      if (!go) { toast('Listo. Cuando vuelvas, tocá "Sacar la voz" de nuevo.'); return; }
    } else if (isMobile) {
      const go = await choose('El servidor no pudo separar esta canción', `Podés probar de nuevo en un rato, o seguir ahora con una versión más simple: saca bastante la voz, pero pueden quedar restos. (Motivo: ${msg.slice(0, 280) || 'sin respuesta'})`, 'Probar más tarde', 'Seguir con menos calidad');
      if (!go) return;
    } else {
      toast(`El servidor no pudo separarla (${msg.slice(0, 120) || 'sin respuesta'}). La separo en esta compu.`, 7000);
    }
  } else if (isMobile) {
    const go = await choose('¿Cómo saco la voz?', 'En el celular, la mejor calidad puede tardar mucho o no alcanzar la memoria. La versión rápida tarda segundos, pero pueden quedar restos de la voz.', 'Probar mejor calidad', 'Versión rápida');
    if (!go) return runLocal(songId);
  }
  return isMobile ? runLight(songId) : runLocal(songId);
}
function choose(title, text, a, b) {
  return new Promise((res) => {
    $('chTitle').textContent = title; $('chText').textContent = text; $('chA').textContent = a; $('chB').textContent = b;
    const dlg = $('choice'); dlg.hidden = false; $('chB').focus();
    const done = (v) => { dlg.hidden = true; $('chA').onclick = $('chB').onclick = null; res(v); };
    $('chA').onclick = () => done(false); $('chB').onclick = () => done(true);
  });
}
async function runServer(songId) {
  setSep('Conectando con el servidor…', 0.03);
  const { Client, handle_file } = await import('./lib/gradio-client.js?v=23');
  const app = await Promise.race([Client.connect(SERVER_SPACE, { events: ['data', 'status', 'log'] }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 60000))]);
  if (SEP.cancel) throw new Error('cancelled');
  setSep('Subiendo la canción…', 0.08);
  const coros = $('coros').checked;
  const src = S.song.file, nm = (src && src.name) || '';
  const upload = /\.(mp3|wav|m4a|aac|ogg|flac|opus|webm)$/i.test(nm) ? src : new File([src], 'cancion.' + ((src.type || '').split('/')[1] || 'mp3').replace('mpeg', 'mp3').replace(/[^a-z0-9]/gi, ''), { type: src.type || 'audio/mpeg' });
  const job = app.submit('/separar', [handle_file(upload), coros]);
  SEP.job = job;
  let data = null, lastLog = '', lastStage = ''; const t0 = performance.now();
  const est = 40 + (S.song.duration || 180) * (coros ? 2 : 1);
  let wake = null; try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  const tick = setInterval(() => { const s = (performance.now() - t0) / 1000; if (!data) setSep(`Sacando la voz en el servidor… ${fmt(s)} de unos ${Math.ceil(est / 60)} min. Dejá la pantalla prendida.`, Math.min(0.92, 0.1 + 0.82 * s / est)); }, 1000);
  try {
    for await (const ev of job) {
      if (SEP.cancel) throw new Error('cancelled');
      if (ev.type === 'log' && ev.log) lastLog = String(ev.log).slice(0, 200);
      if (ev.type === 'status' && ev.stage) lastStage = ev.stage + (ev.progress_data?.[0]?.desc ? ' ' + ev.progress_data[0].desc : '');
      if (ev.type === 'status') {
        if (ev.stage === 'error') throw new Error(((typeof ev.message === 'string' ? ev.message : ev.message ? JSON.stringify(ev.message) : '') || lastLog || 'error del servidor') + ` (a los ${Math.round((performance.now() - t0) / 1000)} s, v${APP_VERSION})`);
        if (ev.stage === 'pending' && ev.position > 0) setSep(`Esperando turno en el servidor (${ev.position} antes que vos)…`);
      } else if (ev.type === 'data') { data = ev.data; break; }
    }
  } finally { clearInterval(tick); SEP.job = null; try { wake?.release(); } catch {} }
  if (!data) throw new Error('el servidor cortó sin responder' + (lastLog ? ': ' + lastLog : '') + ` (a los ${Math.round((performance.now() - t0) / 1000)} s, último estado: ${lastStage || 'ninguno'}, v${APP_VERSION})`);
  if (!data[0]) throw new Error('el servidor no devolvió la voz');
  setSep('Bajando la voz y la pista…', 0.9);
  const get = async (fd) => decode(await (await fetch(fd.url)).blob());
  const [voc, inst, lead, back] = await Promise.all([get(data[0]), data[1] ? get(data[1]) : null, data[2] ? get(data[2]) : null, data[3] ? get(data[3]) : null]);
  if (S.song?.id !== songId) return;
  S.quality = 'alta';
  setVocals(lead && back ? lead : voc, true, inst, lead && back ? back : null);
  if (back) { $('gBack').value = 100; $('oBack').textContent = '100'; }
  $('gVoc').value = 100; $('oVoc').textContent = '100'; MUTE.voc = false; MUTE.inst = false; syncMute(); $('mixer').scrollIntoView({ behavior: 'smooth', block: 'center' });
  updateSepUI(); applyRaw();
  toast('Listo: la voz quedó separada. Tocá el micrófono para apagarla y cantar vos encima.', 6500);
}
// ---------- separación con Replicate (a través de la función "separar" de Supabase) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fnHeaders() {
  let tok = null; try { tok = await Promise.race([window.EnsayoGroup?.token?.(), sleep(6000).then(() => null)]); } catch {}
  return { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + (tok || SUPABASE_KEY) };
}
async function fnCall(path, init = {}) {
  const r = await fetch(SEP_FN + path, { ...init, headers: { ...(await fnHeaders()), ...(init.headers || {}) } });
  let d = null; try { d = await r.json(); } catch {}
  if (!r.ok || d?.error) { const e = new Error(d?.error || `el servidor respondió ${r.status}`); e.cupo = !!d?.cupo; e.status = r.status; throw e; }
  return d;
}
const pendKey = (id) => 'ensayo.sep.' + id;
function loadPend(id) { try { const p = JSON.parse(localStorage.getItem(pendKey(id)) || 'null'); return p && Date.now() - p.at < 50 * 60 * 1000 ? p : null; } catch { return null; } }
function savePend(id, p) { try { p ? localStorage.setItem(pendKey(id), JSON.stringify(p)) : localStorage.removeItem(pendKey(id)); } catch {} }
async function audioForUpload() {
  const f = S.song.file;
  if (f && f.size < 25 * 1024 * 1024 && /\.(mp3|m4a|aac|ogg|opus|flac)$/i.test(f.name || '')) return f;
  setSep('Preparando la canción…', 0.03);
  const mp3 = await encodeMp3(S.mix, SR, null, 192);
  return new File([mp3], 'cancion.mp3', { type: 'audio/mpeg' });
}
function silenceRatio(ch) {
  const x = ch[0], n = 2205, frames = Math.floor(x.length / n); if (!frames) return 0;
  const rms = []; for (let f = 0; f < frames; f++) { let e = 0; for (let i = f * n; i < (f + 1) * n; i++) e += x[i] * x[i]; rms.push(Math.sqrt(e / n)); }
  const peak = Math.max(...rms) || 1; return rms.filter((r) => r < peak * 0.01).length / frames;
}
async function runReplicate(songId, resume) {
  let wake = null; try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    let job = resume || loadPend(songId);
    if (!job) {
      const up = await audioForUpload(); if (SEP.cancel) throw new Error('cancelled');
      setSep('Subiendo la canción…', 0.06);
      const fd = new FormData(); fd.append('audio', up, up.name || 'cancion.mp3'); fd.append('duracion', String(Math.round(S.song.duration || 0))); try { const nm = window.EnsayoGroup?.myName?.(); if (nm) fd.append('nombre', nm); } catch {}
      let d = null;
      for (let i = 0; i < 3 && !d; i++) { try { d = await fnCall('', { method: 'POST', body: fd }); } catch (e) { if (e.cupo || e.status === 413 || e.status === 400 || i === 2) throw e; await sleep(2000 * (i + 1)); } }
      job = { ...d, at: Date.now() }; savePend(songId, job);
      if (d.quedan != null && d.quedan <= 5) toast(d.quedan ? `Este mes le quedan ${d.quedan} separaciones al grupo (de ${d.tope}).` : `Con esta canción el grupo usó las ${d.tope} separaciones del mes.`, 6000);
    }
    const t0 = performance.now(), est = 30 + (S.song.duration || 180) * 0.15;
    let fails = 0, res = null;
    while (!res) {
      if (SEP.cancel) throw new Error('cancelled');
      if (S.song?.id !== songId) return;
      let st = null;
      try { st = await fnCall('?id=' + encodeURIComponent(job.id)); fails = 0; }
      catch (e) { if (++fails > 20) throw e; await sleep(Math.min(15000, 2000 * fails)); continue; }
      const secs = (performance.now() - t0) / 1000;
      if (st.status === 'succeeded') { res = st; break; }
      if (st.status === 'failed' || st.status === 'canceled') {
        if (job.modelo !== 'demucs' && job.file) {
          setSep('Probando con el modelo de respaldo…', 0.3);
          const d = await fnCall('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reintentar: job.file }) });
          job = { ...d, at: Date.now() }; savePend(songId, job); continue;
        }
        throw new Error(st.error || 'el trabajo no terminó');
      }
      setSep(st.status === 'starting' ? `Preparando la separación… ${fmt(secs)}` : `Sacando la voz… ${fmt(secs)}. Podés apagar la pantalla: sigue en el servidor.`, Math.min(0.85, 0.1 + 0.75 * secs / est));
      await sleep(3000);
    }
    if (!res.voz) throw new Error('el servidor no devolvió la voz');
    setSep('Bajando la voz y la pista…', 0.9);
    const get = async (u) => {
      try { const r = await fetch(u); if (r.ok) return await decode(await r.blob()); } catch {}
      const r = await fetch(SEP_FN + '?descargar=' + encodeURIComponent(u), { headers: await fnHeaders() });
      if (!r.ok) throw new Error('no pude bajar el resultado');
      return decode(await r.blob());
    };
    let [voc, inst] = await Promise.all([get(res.voz), res.pista ? get(res.pista) : null]);
    // si el servidor no pudo saber cuál es la voz, la elegimos: la voz tiene más silencios que la música
    if (!res.seguro && inst && silenceRatio(inst) > silenceRatio(voc)) [voc, inst] = [inst, voc];
    savePend(songId, null);
    if (S.song?.id !== songId) return;
    S.quality = 'alta';
    setVocals(voc, true, inst, null);
    $('gVoc').value = 100; $('oVoc').textContent = '100'; MUTE.voc = false; MUTE.inst = false; syncMute(); $('mixer').scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateSepUI(); applyRaw();
    toast('Listo: la voz quedó separada. Tocá el micrófono para apagarla y cantar vos encima.', 6500);
  } finally { try { wake?.release(); } catch {} }
}
async function runLight(songId) {
  SEP.running = true; SEP.cancel = false; updateSepUI();
  setSep('Sacando la voz (versión rápida)…', 0.05);
  try {
    const w = new Worker(new URL('./light-worker.js', import.meta.url), { type: 'module' });
    SEP.workers.push(w);
    const voc = await new Promise((res, rej) => {
      w.onmessage = (e) => { if (e.data.type === 'progress') setSep('Sacando la voz (versión rápida)…', 0.05 + 0.9 * e.data.p); else res([e.data.vocals, e.data.vocals]); };
      w.onerror = (e) => rej(new Error(e.message || 'worker'));
      w.postMessage({ L: S.mix[0], R: S.mix[1], sr: SR });
    });
    w.terminate(); SEP.workers = [];
    if (S.song?.id !== songId) return;
    S.quality = 'rapida';
    setVocals(voc, true);
    $('gVoc').value = 100; $('oVoc').textContent = '100'; MUTE.voc = false; MUTE.inst = false; syncMute(); $('mixer').scrollIntoView({ behavior: 'smooth', block: 'center' });
    applyRaw();
    toast('Listo, con la versión rápida. Si quedan restos de voz, más tarde podés tocar "Mejorar la separación".', 6500);
  } catch (e) { if (!SEP.cancel) toast('No se pudo separar la voz: ' + (e.message || e)); }
  finally { SEP.running = false; SEP.cancel = false; updateSepUI(); }
}
async function runLocal(songId) {
  SEP.running = true; SEP.cancel = false; updateSepUI();
  try {
    setSep('Bajando el modelo de separación (una sola vez, unos 175 MB)…', 0);
    const model = await getModel((f) => setSep(`Bajando el modelo de separación (una sola vez): ${Math.round(f * 100)}%`, f * 0.15));
    setSep('Preparando el motor…', 0.15);
    const be = await pickBackend();
    const workers = [];
    if (be.gpu) {
      const w = await startWorker(model, 'webgpu'); workers.push(w);
      if (w.ep !== 'webgpu') for (let i = 1; i < be.cpuWorkers; i++) workers.push(await startWorker(model, 'wasm'));
    } else for (let i = 0; i < be.cpuWorkers; i++) workers.push(await startWorker(model, 'wasm'));
    const mode = workers[0].ep === 'webgpu' ? 'placa de video' : `procesador (${workers.length} ${workers.length > 1 ? 'núcleos' : 'núcleo'})`;
    const n = S.mix[0].length, L = S.mix[0], Rr = S.mix[1];
    const offsets = []; for (let o = 0; o < n; o += STRIDE) offsets.push(o);
    const voc = [new Float32Array(n), new Float32Array(n)], wsum = new Float32Array(n);
    const weight = new Float32Array(SEGMENT);
    for (let i = 0; i < Math.floor(SEGMENT / 2) + 1; i++) weight[i] = i + 1;
    for (let i = Math.floor(SEGMENT / 2) + 1; i < SEGMENT; i++) weight[i] = SEGMENT - i;
    const wmax = Math.floor(SEGMENT / 2) + 1; for (let i = 0; i < SEGMENT; i++) weight[i] /= wmax;
    let next = 0, done = 0; const t0 = performance.now();
    await new Promise((res, rej) => {
      const feed = (w) => {
        if (SEP.cancel) return rej(new Error('cancelled'));
        if (next >= offsets.length) { if (done === offsets.length) res(); return; }
        const idx = next++, off = offsets[idx], len = Math.min(SEGMENT, n - off);
        const data = new Float32Array(2 * len); data.set(L.subarray(off, off + len), 0); data.set(Rr.subarray(off, off + len), len);
        w.postMessage({ type: 'chunk', idx, offset: off, n: len, data }, [data.buffer]);
      };
      for (const w of workers) {
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'error') return rej(new Error(m.message));
          if (m.type !== 'done') return;
          const cl = m.cl;
          for (let c = 0; c < 2; c++) { const dst = voc[c], src = m.vocals.subarray(c * cl, (c + 1) * cl); for (let t = 0; t < cl; t++) dst[m.offset + t] += weight[t] * src[t]; }
          for (let t = 0; t < cl; t++) wsum[m.offset + t] += weight[t];
          done++;
          const el = (performance.now() - t0) / 1000, left = el / done * (offsets.length - done);
          setSep(`Separando la voz con ${mode}: ${Math.round(100 * done / offsets.length)}%${done > 1 ? ' · falta ' + fmtLeft(left) : ''}`, 0.18 + 0.82 * done / offsets.length);
          if (done === offsets.length) res(); else feed(w);
        };
        feed(w);
      }
    });
    for (let c = 0; c < 2; c++) { const v = voc[c]; for (let i = 0; i < n; i++) v[i] /= wsum[i] || 1; }
    cancelSeparation(); SEP.cancel = false;
    if (S.song?.id !== songId) return;
    S.quality = 'alta';
    setVocals(voc, true);
    $('gVoc').value = 100; $('oVoc').textContent = '100'; MUTE.voc = false; MUTE.inst = false; syncMute(); $('mixer').scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateSepUI(); applyRaw();
    toast('Listo: la voz quedó separada. Tocá el micrófono para apagarla y cantar vos encima.', 6500);
  } catch (e) {
    const msg = String(e.message || e);
    cancelSeparation(); SEP.cancel = false;
    if (msg !== 'cancelled') {
      const mem = /memory|alloc|OOM|RangeError/i.test(msg);
      toast(mem ? 'Al dispositivo no le alcanzó la memoria para separar la voz. En una computadora funciona mejor.' : 'No se pudo separar la voz: ' + msg, 8000);
    }
  } finally { SEP.running = false; updateSepUI(); }
}
const fmtLeft = (s) => s < 60 ? `${Math.max(5, Math.round(s / 5) * 5)} s` : `${Math.round(s / 60)} min`;

// ---------- pitch / tempo rendering ----------
const RB = { workers: [], token: 0, timer: 0 };
function rbWorker(i) {
  if (!RB.workers[i]) RB.workers[i] = new Worker(new URL('./rb-worker.js', import.meta.url), { type: 'module' });
  return RB.workers[i];
}
function cancelRender() { RB.token++; for (const w of RB.workers) w?.terminate(); RB.workers = []; $('rbRun').hidden = true; $('rbTag').hidden = true; }
function scheduleRender(delay = 450) { clearTimeout(RB.timer); RB.timer = setTimeout(render, delay); }
async function render() {
  if (!S.mix) return;
  const st = S.semis, sp = S.speed, fm = S.formants;
  if (st === 0 && sp === 1) { cancelRender(); swapBuffers(S.inst, S.voc, 1, S.back); return; }
  cancelRender(); const tok = ++RB.token;
  const what = st ? `tono a ${toneLabel(st)}` : 'velocidad';
  // si ya lo procesé antes para esta canción, lo uso al instante
  const key = `${st}|${sp}|${fm ? 1 : 0}|${S.voc ? 1 : 0}`, songId = S.song?.id;
  try {
    const rec = songId ? await idbGet('songs', songId) : null, c = rec?.renders?.[key];
    if (c && tok === RB.token && S.song?.id === songId) {
      const dec = async (pair) => pair ? [fromI16(new Int16Array(await pair[0].arrayBuffer())), fromI16(new Int16Array(await pair[1].arrayBuffer()))] : null;
      const outs = await Promise.all(c.stems.map(dec));
      if (tok !== RB.token || S.song?.id !== songId) return;
      swapBuffers(outs[0], outs[1], 1 / sp, outs[2]);
      c.at = Date.now(); saveMeta({ renders: rec.renders }).catch?.(() => {});
      toast(st ? `Ya suena en ${toneLabel(st)}.` : 'Ya suena a la nueva velocidad.');
      return;
    }
  } catch (e) { console.warn('render guardado', e); }
  $('rbRun').hidden = false; $('rbBar').style.width = '0%'; RB.lastProg = Date.now();
  $('rbTag').hidden = false; $('rbTag').textContent = `Cambiando ${what}… 0%`;
  toast(`Cambiando el ${what}. Tarda unos segundos; mientras tanto suena como antes.`, 4000);
  $('rbStatus').textContent = `Cambiando ${st ? 'el tono' : ''}${st && sp !== 1 ? ' y ' : ''}${sp !== 1 ? 'la velocidad' : ''}… (mientras tanto suena como antes)`;
  const present = [!!S.inst, !!S.voc, !!S.back];
  const jobs = [S.inst, S.voc, S.back].filter(Boolean), prog = jobs.map(() => 0);
  try {
    const outs = await Promise.all(jobs.map((ch, i) => new Promise((res, rej) => {
      const w = rbWorker(i);
      w.onmessage = (e) => {
        if (tok !== RB.token) return;
        if (e.data.type === 'progress') { RB.lastProg = Date.now(); prog[i] = e.data.p; const pc = 100 * prog.reduce((a, b) => a + b, 0) / prog.length; $('rbBar').style.width = pc.toFixed(1) + '%'; $('rbTag').textContent = `Cambiando ${what}… ${Math.round(pc)}%`; }
        else if (e.data.type === 'done') res(e.data.channels); else rej(new Error(e.data.message));
      };
      w.onerror = (e) => rej(new Error(e.message || 'worker'));
      w.postMessage({ id: tok, channels: ch.map((c) => c.slice()), sr: SR, semitones: st, timeRatio: 1 / sp, formants: fm });
    })));
    if (tok !== RB.token) return;
    swapBuffers(outs[0], outs[1] || null, 1 / sp, outs[2] || null);
    // lo guardo en el celular para que la próxima vez sea al instante (los últimos 3 tonos de cada canción)
    if (songId) (async () => {
      const rec = await idbGet('songs', songId); if (!rec) return;
      const pair = (ch) => ch ? [new Blob([toI16(ch[0])]), new Blob([toI16(ch[1] || ch[0])])] : null;
      const map = jobs.map((_, i) => outs[i]);
      const stems = present.map((x) => x ? pair(map.shift()) : null);
      const renders = { ...(rec.renders || {}), [key]: { at: Date.now(), stems } };
      const keep = Object.entries(renders).sort((a, b) => b[1].at - a[1].at).slice(0, 3);
      rec.renders = Object.fromEntries(keep); await idbPut('songs', rec);
    })().catch((e) => console.warn('no pude guardar el tono', e));
    $('rbRun').hidden = true; $('rbTag').hidden = true;
    toast(st ? `Listo: ya suena en ${toneLabel(st)}.` : 'Listo: ya suena a la nueva velocidad.');
  } catch (e) { if (tok === RB.token) { $('rbRun').hidden = true; $('rbTag').hidden = true; toast('No pude cambiar el tono: ' + e.message); } }
}
function setSemis(v) { if (v !== S.semis) S.recFromStart = true; S.semis = Math.max(-12, Math.min(12, v)); $('stOut').textContent = (S.semis > 0 ? '+' : '') + S.semis; updateKeyUI(); scheduleRender(); if (window.EnsayoGroup?.linked()) window.EnsayoGroup.saveTone(S.semis).catch?.(() => {}); }
$('stUp').onclick = () => setSemis(S.semis + 1);
$('stDown').onclick = () => setSemis(S.semis - 1);
$('speed').oninput = () => { $('oSpeed').textContent = $('speed').value + '%'; };
$('speed').onchange = () => { S.speed = $('speed').value / 100; scheduleRender(); };
$('formants').onchange = () => { S.formants = $('formants').checked; if (S.semis) scheduleRender(0); };
$('dlTrack').onclick = async () => {
  if (!S.bufInst) return;
  const b = $('dlTrack'); b.disabled = true;
  try {
    const ch = [S.bufInst.getChannelData(0), S.bufInst.getChannelData(1)];
    const blob = await encodeMp3(ch, SR, (p) => { $('dlNote').textContent = `Preparando MP3… ${Math.round(p * 100)}%`; });
    $('dlNote').textContent = '';
    const suf = (S.voc ? ' (pista)' : '') + (S.semis ? ` ${S.semis > 0 ? '+' : ''}${S.semis}` : '') + (S.speed !== 1 ? ` ${Math.round(S.speed * 100)}%` : '');
    await saveFile(`${S.song.name}${suf}.mp3`, blob);
  } catch (e) { toast('No pude preparar el MP3.'); $('dlNote').textContent = ''; }
  b.disabled = false;
};

// ---------- microphone & live pitch ----------
const M = { stream: null, src: null, an: null, buf: null, node: null, sp: null, worklet: false, lastHz: 0 };
async function micOn() {
  if (M.stream) return true;
  audio();
  try {
    try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch {}
    M.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    const n = e && e.name;
    toast(n === 'NotFoundError' ? 'No encontré un micrófono.' : 'No tengo permiso para usar el micrófono en esta vista. Si la abriste desde un link, probá en Safari o Chrome.', 7000);
    return false;
  }
  M.src = ctx.createMediaStreamSource(M.stream);
  M.an = ctx.createAnalyser(); M.an.fftSize = 2048; M.buf = new Float32Array(2048);
  M.src.connect(M.an);
  return true;
}
function micOff() {
  if (R.on) return;
  M.stream?.getTracks().forEach((t) => t.stop()); M.stream = null;
  try { M.src?.disconnect(); M.node?.disconnect(); M.sp?.disconnect(); } catch {}
  M.src = M.an = M.node = M.sp = null;
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
}
const yinScratch = new Float32Array(1100), dec = new Float32Array(1024);
function liveHz() {
  if (!M.an) return 0;
  M.an.getFloatTimeDomainData(M.buf);
  let s = 0; for (let i = 0; i < 2048; i++) s += M.buf[i] * M.buf[i];
  if (Math.sqrt(s / 2048) < 0.012) return 0;
  for (let i = 0; i < 1024; i++) dec[i] = 0.5 * (M.buf[2 * i] + M.buf[2 * i + 1]);
  return yin(dec, ctx.sampleRate / 2, 75, 1000, 0.15, yinScratch);
}
let monitor = false;
if ($('micBtn')) $('micBtn').onclick = async () => {
  if (monitor) { monitor = false; micOff(); }
  else if (await micOn()) { monitor = true; Sc.hit = Sc.n = 0; }
  $('micBtn').setAttribute('aria-pressed', monitor);
  $('scoreBox').hidden = !monitor && !R.on;
};

// ---------- recording ----------
const R = { on: false, blocks: [], startFrame: 0, startPos: 0, lat: 0 };
const Sc = { hit: 0, n: 0 };
async function ensureRecorderNode() {
  if (M.node || M.sp) return;
  try {
    await ctx.audioWorklet.addModule(new URL('./rec-worklet.js', import.meta.url));
    M.node = new AudioWorkletNode(ctx, 'ensayo-rec', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
    M.node.port.onmessage = (e) => { if (R.on) R.blocks.push(e.data); };
    const z = ctx.createGain(); z.gain.value = 0; M.src.connect(M.node); M.node.connect(z); z.connect(ctx.destination);
  } catch {
    M.sp = ctx.createScriptProcessor(2048, 1, 1);
    M.sp.onaudioprocess = (e) => { if (R.on) R.blocks.push({ f: Math.round(e.playbackTime * ctx.sampleRate), d: e.inputBuffer.getChannelData(0).slice() }); };
    const z = ctx.createGain(); z.gain.value = 0; M.src.connect(M.sp); M.sp.connect(z); z.connect(ctx.destination);
  }
}
$('recBtn').onclick = async () => { if (R.on) stopRecording(); else startRecording(); };
async function startRecording() {
  if (!S.bufInst) return;
  if (!(await micOn())) return;
  await ensureRecorderNode();
  if (M.node) M.node.port.postMessage({ on: true });
  R.blocks = []; R.marks = []; R.on = true; Sc.hit = Sc.n = 0; trail.length = 0; if (!R.trial) R.stopAt = 0;
  if (S.recFromStart && !P.loop && !R.trial) { P.pos = 0; if (P.playing) pause(); }
  S.recFromStart = false;
  const at = P.loop ? P.A : songPos();
  const t = play(at, ctx.currentTime + 0.25);
  R.startFrame = Math.round(t * ctx.sampleRate); R.startPos = P.loop ? P.A : at; R.t0 = t;
  const track = M.stream.getAudioTracks()[0]; const inLat = (track.getSettings && track.getSettings().latency) || 0.01;
  R.lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + inLat + Number($('lat').value) / 1000;
  P.onEnd = () => stopRecording();
  $('recBtn').classList.add('on'); $('recLabel').textContent = 'Parar'; $('scoreBox').hidden = false;
}
async function stopRecording() {
  if (!R.on) return;
  R.on = false; if (M.node) M.node.port.postMessage({ on: false });
  const marks = (R.marks || []).map((m) => ({ rt: Math.max(0, m.T - R.t0), off: m.off, ratio: m.ratio, loop: m.loop })); R.marks = null;
  if (R.vocWas !== undefined) { MUTE.voc = R.vocWas; R.vocWas = undefined; syncMute(); }
  P.onEnd = null; pause(); keepAwake(false);
  $('recBtn').classList.remove('on'); $('recLabel').textContent = 'Grabar';
  const sr = ctx.sampleRate, skip = Math.round(R.lat * sr), from = R.startFrame + skip;
  let end = 0; for (const b of R.blocks) end = Math.max(end, b.f + b.d.length);
  const len = end - from;
  if (len < sr * 1.5) { toast('La toma fue muy corta.'); if (!monitor) micOff(); $('scoreBox').hidden = !monitor; return; }
  const pcm = new Float32Array(len);
  for (const b of R.blocks) { const o = b.f - from; for (let i = 0; i < b.d.length; i++) { const j = o + i; if (j >= 0 && j < len) pcm[j] = b.d[i]; } }
  R.blocks = [];
  if (R.trial) { R.trial = false; R.stopAt = 0; if (!monitor) micOff(); $('scoreBox').hidden = !monitor; return trialResult(pcm, sr, R.startPos, marks); }
  // normalize gently
  let pk = 0; for (const v of pcm) pk = Math.max(pk, Math.abs(v)); if (pk > 0.02 && pk < 0.7) { const g = 0.7 / pk; for (let i = 0; i < len; i++) pcm[i] *= g; }
  const take = { songId: S.song.id, at: Date.now(), sr, pcm, startPos: R.startPos, marks, semis: S.semis, speed: S.speed, harm: S.harm?.id || null, score: Sc.n > 20 ? Math.round(100 * Sc.hit / Sc.n) : null };
  // se guarda comprimida en MP3 (un tema de 5 minutos ocupa unos 5 MB en vez de 60)
  const mp3 = await encodeMp3([pcm], sr, null, 128).catch(() => null);
  const id = await idbPut('takes', mp3 ? { ...take, pcm: undefined, mp3 } : { ...take, pcm: new Blob([pcm]) });
  take.id = id ?? ('m' + Date.now());
  memTakes.push(take);
  if (!monitor) micOff();
  $('scoreBox').hidden = !monitor;
  renderTakes();
  toast(take.score != null ? `Toma guardada. Afinación: ${take.score}%` : 'Toma guardada.');
  if (S.guide) coachTake(take);
}
const memTakes = [];
let playingTake = null;
async function takesFor(songId) {
  const all = (await idbAll('takes')) || [];
  const ids = new Set(all.map((t) => t.id));
  return [...all.filter((t) => t.songId === songId), ...memTakes.filter((t) => t.songId === songId && !ids.has(t.id))].sort((a, b) => a.at - b.at);
}
async function takePcm(t) {
  if (t.pcm instanceof Float32Array) return t.pcm;
  if (t.mp3) {
    const off = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, t.sr);
    const ab = await t.mp3.arrayBuffer();
    const buf = await new Promise((res, rej) => { const p = off.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
    return buf.getChannelData(0);
  }
  return new Float32Array(await t.pcm.arrayBuffer());
}
async function renderTakes() {
  updateTakesCount();
  const ul = $('takes'); ul.textContent = '';
  if (!S.song) return;
  const list = await takesFor(S.song.id);
  if (!list.length) { const li = document.createElement('li'); li.className = 'note'; li.textContent = 'Todavía no grabaste ninguna toma de esta canción.'; ul.appendChild(li); return; }
  const sc = list.filter((t) => t.score != null).sort((x, y) => x.at - y.at);
  if (sc.length >= 2) {
    const first = sc[0].score, last = sc[sc.length - 1].score, best = Math.max(...sc.map((t) => t.score));
    const li = document.createElement('li'); li.className = 'note';
    li.textContent = `Tu evolución en esta canción: empezaste con ${first}% de afinación, la última toma dio ${last}% y la mejor ${best}%.` + (last > first ? ' ¡Vas mejorando!' : '');
    ul.appendChild(li);
  }
  list.forEach((t, i) => {
    const li = document.createElement('li');
    const nm = document.createElement('span'); nm.className = 'nm';
    const d = new Date(t.at);
    nm.textContent = `Toma ${i + 1} · ${d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`;
    const meta = document.createElement('small'); meta.textContent = (t.points != null ? ` · puntaje ${t.points}` : t.score != null ? ` · afinación ${t.score}%` : '') + (t.semis ? ` · tono ${t.semis > 0 ? '+' : ''}${t.semis}` : '');
    nm.appendChild(meta);
    const pb = btn('Escuchar', () => playTake(t, pb));
    const db = btn('MP3', () => downloadTake(t, db));
    const xb = btn('Borrar', async () => { if (typeof t.id === 'number') await idbDel('takes', t.id); const k = memTakes.indexOf(t); if (k >= 0) memTakes.splice(k, 1); renderTakes(); });
    li.append(nm, pb, db);
    if (S.guide) li.append(btn('Devolución', () => coachTake(t)));
    if (window.EnsayoGroup?.linked()) { const gb = btn('Al grupo', () => shareTakeToGroup(t, gb)); gb.classList.add('primary'); li.append(gb); }
    li.append(xb); ul.appendChild(li);
  });
}
function btn(label, fn) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = label; b.onclick = fn; return b; }
async function playTake(t, b) {
  audio();
  if (playingTake) { try { playingTake.stop(); } catch {} playingTake = null; pause(); b.textContent = 'Escuchar'; return; }
  const pcm = await takePcm(t);
  const buf = ctx.createBuffer(1, pcm.length, t.sr); buf.copyToChannel(pcm, 0);
  const s = ctx.createBufferSource(); s.buffer = buf; const g = ctx.createGain(); g.gain.value = 1; s.connect(g); g.connect(master);
  const same = t.semis === S.semis && t.speed === S.speed;
  if (P.loop) setLoop(false);
  const when = ctx.currentTime + 0.1;
  if (same) play(t.startPos, when); else { pause(); toast(`Para escucharla con la pista, poné el tono en ${t.semis} y la velocidad en ${Math.round(t.speed * 100)}%. Ahora suena tu voz sola.`, 6000); }
  s.start(when); playingTake = s; b.textContent = 'Parar';
  s.onended = () => { if (playingTake === s) { playingTake = null; b.textContent = 'Escuchar'; if (same) pause(); } };
}
async function downloadTake(t, b) {
  b.disabled = true;
  try {
    const pcm = await takePcm(t);
    // mix voice with the current track if the settings match, else voice only
    let ch = [pcm, pcm], sr = t.sr;
    if (t.semis === S.semis && t.speed === S.speed && S.bufInst) {
      const ratio = sr / SR, off = Math.round(t.startPos * S.ratio * SR), L = S.bufInst.getChannelData(0), Rr = S.bufInst.getChannelData(1);
      const gi = $('gInst').value / 100 * 0.8;
      const mL = new Float32Array(pcm.length), mR = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) { const j = off + Math.floor(i / ratio); mL[i] = pcm[i] * 0.9 + (L[j] || 0) * gi; mR[i] = pcm[i] * 0.9 + (Rr[j] || 0) * gi; }
      ch = [mL, mR];
    }
    const blob = await encodeMp3(ch, sr);
    await saveFile(`${S.song.name} - mi toma.mp3`, blob);
  } catch { toast('No pude preparar el MP3.'); }
  b.disabled = false;
}
async function shareTakeToGroup(t, b) {
  b.disabled = true; b.textContent = 'Subiendo…';
  try {
    const pcm = await takePcm(t);
    const blob = await encodeMp3([pcm], t.sr, null, 64);
    await window.EnsayoGroup.shareTake(blob, pcm.length / t.sr);
    b.textContent = 'Compartida'; toast('Tu toma ya está en el grupo. Solo se sube tu voz, sin la pista.');
  } catch (e) { b.disabled = false; b.textContent = 'Al grupo'; toast('No pude subir la toma: ' + (e.message || e)); }
}
let pendingTone = null;
window.EnsayoApp = {
  link(gs, tone) {
    showTab('tab-song');
    $('linkBar').hidden = false;
    $('linkText').textContent = `Practicando "${gs.title}" del grupo. Tu tono y tus tomas se guardan para el grupo.`;
    if (!S.song) toast(`Agregá o abrí tu archivo de "${gs.title}" para practicarla.`, 6000);
    if (S.song) { if (tone != null && tone !== S.semis) setSemis(tone); renderTakes(); }
    else { pendingTone = tone ?? null; }
  },
};
$('linkClose').onclick = () => { window.EnsayoGroup?.unlink(); $('linkBar').hidden = true; renderTakes(); };

// ---------- vocal routine videos ----------
const DEFAULT_VIDS = [
  { youtube_id: 'ObtVFZ-phs8', title: 'Antes del show: vocalizá 30 minutos (Pili Noseda)', kind: 'preshow' },
  { youtube_id: 'UEjlCE6KR8Y', title: 'Vocalización general de 30 minutos (Pili Noseda)', kind: 'general' },
  { youtube_id: 'SZVRWvFjLkQ', title: 'Al levantarte: 15 minutos para la mañana (Pili Noseda)', kind: 'manana' },
  { youtube_id: 'jMXxnOiIcyA', title: 'Resonancia frontal, 10 minutos (Pili Noseda)', kind: 'especifica' },
  { youtube_id: 'TW9CB5jZwws', title: 'Voz de cabeza, 15 minutos (Pili Noseda)', kind: 'especifica' },
];
const KINDS = { all: 'Todas', preshow: 'Antes de cantar', manana: 'Al levantarse', general: 'Generales', especifica: 'Específicas' };
let vidKind = 'all';
const localVids = () => { try { return JSON.parse(localStorage.getItem('ensayo.videos') || '[]'); } catch { return []; } };
const saveLocalVids = (v) => { try { localStorage.setItem('ensayo.videos', JSON.stringify(v)); } catch {} };
function ytId(u) { const m = String(u).match(/(?:youtu\.be\/|v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/); return m ? m[1] : (/^[A-Za-z0-9_-]{11}$/.test(u.trim()) ? u.trim() : null); }
async function renderVideos() {
  const f = $('vidFilter'); f.textContent = '';
  for (const [k, label] of Object.entries(KINDS)) { const b = btn(label, () => { vidKind = k; renderVideos(); }); b.setAttribute('aria-pressed', vidKind === k); if (vidKind === k) b.classList.add('primary'); f.appendChild(b); }
  const group = (await window.EnsayoGroup?.groupVideos?.()) || [];
  const all = [...DEFAULT_VIDS.map((v) => ({ ...v, src: 'def' })), ...group.map((v) => ({ ...v, src: 'group' })), ...localVids().map((v, i) => ({ ...v, src: 'local', i }))];
  const box = $('vids'); box.textContent = '';
  for (const v of all.filter((x) => vidKind === 'all' || x.kind === vidKind)) {
    const card = document.createElement('div'); card.className = 'vid';
    const fr = document.createElement('div'); fr.className = 'frame';
    const play = document.createElement('button'); play.textContent = '▶ Ver acá';
    play.onclick = () => { const ifr = document.createElement('iframe'); ifr.src = `https://www.youtube-nocookie.com/embed/${v.youtube_id}?autoplay=1&rel=0`; ifr.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; ifr.allowFullscreen = true; ifr.title = v.title; fr.replaceChildren(ifr); };
    fr.appendChild(play);
    const info = document.createElement('div'); info.className = 'info';
    const b = document.createElement('b'); b.textContent = v.title;
    const a = document.createElement('a'); a.className = 'btn small'; a.href = `https://www.youtube.com/watch?v=${v.youtube_id}`; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Abrir en YouTube';
    info.append(b, a);
    if (v.src === 'local') info.append(btn('Quitar', () => { const l = localVids(); l.splice(v.i, 1); saveLocalVids(l); renderVideos(); }));
    if (v.src === 'group') info.append(btn('Quitar', async () => { await window.EnsayoGroup.delGroupVideo(v.id); renderVideos(); }));
    card.append(fr, info); box.appendChild(card);
  }
}
$('vidForm').onsubmit = async (e) => {
  e.preventDefault();
  const id = ytId($('vfUrl').value); if (!id) return toast('No reconozco ese link de YouTube.');
  const v = { youtube_id: id, title: $('vfTitle').value.trim() || 'Rutina de vocalización', kind: $('vfKind').value };
  try { if (window.EnsayoGroup?.inGroup()) await window.EnsayoGroup.addGroupVideo(v); else { const l = localVids(); l.push(v); saveLocalVids(l); } }
  catch { const l = localVids(); l.push(v); saveLocalVids(l); }
  $('vfUrl').value = ''; $('vfTitle').value = ''; renderVideos(); toast('Video agregado.');
};

async function updateTakesCount() { if (!S.song) return; const n = (await takesFor(S.song.id)).length; $('takesBtn').textContent = n ? `Mis tomas (${n})` : 'Mis tomas'; }
$('tryBtn').onclick = async () => {
  const out = $('suggestOut');
  if (!S.guide) { out.textContent = 'Para probar necesito la melodía: primero tocá "Sacar la voz".'; return; }
  // desde el comienzo: arranco 2 segundos antes de la primera nota cantada y grabo 40 segundos
  const g = S.guide; let first = 0; for (let i = 0; i < g.midi.length; i++) if (!isNaN(g.midi[i])) { first = i * g.hop; break; }
  if (P.loop) setLoop(false);
  const a = Math.max(0, first - 2), b = Math.min(S.song.duration, a + 40);
  closeSheets(); seek(a); P.pos = a;
  toast(`Cantá desde el comienzo: grabo 40 segundos y te digo qué tono te conviene. Podés parar antes.${MUTE.voc ? '' : ' Si cantás sin auriculares, apagá la voz original con el micrófono.'}`, 6000);
  R.trial = true; R.stopAt = b;
  await startRecording();
  if (!R.on) { R.trial = false; R.stopAt = 0; }
};
async function saveSongScore(points, semis, kind) {
  if (!S.song || points == null) return null;
  const rec = await idbGet('songs', S.song.id); const prevBest = rec?.best ?? null;
  const patch = { last: points, lastSemis: semis || 0, lastAt: Date.now(), tries: (rec?.tries || 0) + 1 };
  if (prevBest == null || points > prevBest) { patch.best = points; patch.bestSemis = semis || 0; }
  await saveMeta(patch);
  lastBestSemis = rec?.bestSemis || 0;
  return prevBest;
}
let lastBestSemis = 0;
function scoreWord(p) { return p >= 85 ? 'excelente' : p >= 70 ? 'muy bien' : p >= 55 ? 'bien' : 'para practicar'; }
async function trialResult(pcm, sr, startPos, marks) {
  openSheet('toneSheet'); const out = $('suggestOut'); out.textContent = 'Escuchando tu prueba…';
  try {
    const tr = await analyze('pitch', pcm, sr);
    const r = analyzeTake({ hop: tr.hop, midi: tr.midi }, S.guide, { startPos, marks, speed: S.speed, semis: S.semis, range: loadRange(), key: S.key });
    if (!r) { out.textContent = 'No te escuché lo suficiente. Probá de nuevo cantando más fuerte o más cerca del celular.'; return; }
    const prevBest = await saveSongScore(r.points, S.semis, 'prueba');
    await saveMeta({ fit: { semis: S.semis, accHigh: r.accHigh, accLow: r.accLow, bias: r.bias, at: Date.now() } });
    const t = shiftFromTake(r) || { delta: 0, why: 'no alcancé a comparar agudos y graves (cantá un poco más fuerte)' }, shift = t.delta;
    const head = `Puntaje de esta prueba: ${r.points} de 100 (${scoreWord(r.points)}).` + (prevBest != null ? (r.points > prevBest ? ` Es tu mejor marca en esta canción, en ${toneLabel(S.semis)}.` : ` Tu mejor marca acá es ${prevBest}, en ${toneLabel(lastBestSemis)}.`) : '') + ' ';
    const why = (shift ? `Tono sugerido: ${toneLabel(S.semis + shift)}, porque en la prueba ${t.why}.` : `Tono sugerido: ${toneLabel(S.semis)}, el que estás usando: en la prueba ${t.why}.`) + (r.score < 60 && !shift ? ' Conviene practicar la melodía.' : '');
    out.textContent = head + why + ' ';
    if (shift) { const b = document.createElement('button'); b.className = 'btn small primary'; b.textContent = `Pasar a ${toneLabel(S.semis + shift)} y probar de nuevo`; b.onclick = () => { setSemis(S.semis + shift); out.textContent = 'Listo. Cuando termine de procesar, tocá "Probar cantando" otra vez.'; }; out.append(b); }
  } catch (e) { out.textContent = 'No pude analizar la prueba: ' + (e.message || e); }
}
async function coachTake(t) {
  const box = $('coach'); box.hidden = false; box.textContent = 'Escuchando tu toma…';
  openSheet('takesSheet');
  try {
    const pcm = await takePcm(t);
    const tr = await analyze('pitch', pcm.slice(), t.sr);
    let G = S.guide;
    if (t.harm) { const h = getHarms()?.find((x) => x.id === t.harm); if (h) G = { hop: S.guide.hop, midi: h.midi }; }
    const r = analyzeTake({ hop: tr.hop, midi: tr.midi }, G, { startPos: t.startPos, marks: t.marks || null, speed: t.speed || 1, semis: t.semis || 0, range: loadRange(), key: S.key });
    if (!r) { box.textContent = 'No te escuché lo suficiente para darte una devolución. Probá acercar el celular o cantar más fuerte.'; return; }
    recordNeeds(r.needs);
    if (!t.harm && t.at >= ((await idbGet('songs', S.song.id))?.fit?.at || 0)) await saveMeta({ fit: { semis: t.semis || 0, accHigh: r.accHigh, accLow: r.accLow, bias: r.bias, at: t.at } });
    const prevBest = await saveSongScore(r.points, t.semis, 'toma');
    if (t.id != null && typeof t.id === 'number') { try { const rec = await idbGet('takes', t.id); if (rec) { rec.points = r.points; await idbPut('takes', rec); } } catch {} }
    t.points = r.points; renderTakes();
    box.textContent = '';
    const h = document.createElement('h3'); h.textContent = (t.harm ? 'Armonía · ' : '') + `Puntaje ${r.points} de 100 · ${scoreWord(r.points)}`;
    const hs = document.createElement('p'); hs.className = 'note'; hs.textContent = `Afinación ${r.score}%.` + (prevBest != null ? (r.points > prevBest ? ` ¡Tu mejor marca en esta canción, en ${toneLabel(t.semis || 0)}!` : ` Tu mejor marca acá: ${prevBest}, en ${toneLabel(lastBestSemis)}.`) : '') + ' El puntaje suma afinación, notas altas y notas largas parejas, así podés comparar canciones.';
    const ul = document.createElement('ul');
    for (const tip of r.tips) { const li = document.createElement('li'); li.textContent = tip; ul.appendChild(li); }
    const row = document.createElement('div'); row.className = 'row';
    if (r.worst) row.append(btn(`Repetir ${fmt(r.worst[0])} más lento`, () => { closeSheets(); setLoop(true, r.worst[0], r.worst[1]); setSpeedTo(0.85); if (!P.playing) play(r.worst[0]); }));
    for (const ex of r.exercises) row.append(btn(`Ejercicio: ${ex}`, () => { closeSheets(); showTab('tab-warm'); warmPane('wpEx'); selectExercise(ex); }));
    const adv = t.harm ? null : await toneAdvice(r, t);
    if (adv) { const li = document.createElement('li'); li.textContent = adv.text; ul.appendChild(li); if (adv.target != null && adv.target !== S.semis) row.append(btn(`Probar tono ${toneLabel(adv.target)}`, () => setSemis(adv.target))); }
    box.append(h, hs, ul, row);
    addProfeChat(box, r, t);
  } catch (e) { box.textContent = 'No pude analizar la toma: ' + (e.message || e); }
}

// Sugerencia de tono en la devolución: solo si es relevante (la canción se sale de tu registro, o fallás
// siempre las notas agudas o las graves) y una sola vez por canción, con el cambio concreto.
async function toneAdvice(r, t) {
  if (!S.song || !S.guide) return null;
  const rec = await idbGet('songs', S.song.id) || {}, semis = t.semis || 0;
  const patch = {};
  // si es la primera toma en un tono nuevo y ya hay tomas en otros tonos: en cuál te salió mejor
  const all = ((await takesFor(S.song.id)) || []).filter((x) => x.points != null && !x.harm && x !== t && x.id !== t.id);
  if (all.length && !all.some((x) => (x.semis || 0) === semis)) {
    const best = new Map(); for (const x of all) best.set(x.semis || 0, Math.max(best.get(x.semis || 0) ?? 0, x.points));
    let os = null, op = -1; for (const [k, v] of best) if (v > op) { op = v; os = k; }
    const cur = r.points;
    if (cur >= op + 5) return { text: `Te salió mejor en este tono, ${toneLabel(semis)}, con ${cur} puntos, que en ${toneLabel(os)}, con ${op}.`, target: null };
    if (op >= cur + 5) return { text: `Te salió mejor en ${toneLabel(os)}, con ${op} puntos, que en este tono, con ${cur}. Te conviene volver a ese.`, target: os };
    if (Math.abs(os - semis) >= 2) { const mid = Math.round((os + semis) / 2); return { text: `En ${toneLabel(semis)} y en ${toneLabel(os)} te salió parecido (${cur} y ${op} puntos). Probá uno intermedio: ${toneLabel(mid)}.`, target: mid }; }
    return { text: `En ${toneLabel(semis)} y en ${toneLabel(os)} te salió parecido (${cur} y ${op} puntos): cualquiera de los dos te queda bien.`, target: null };
  }
  if (rec.toneSaid) return null;
  const say = (to, why) => {
    to = Math.max(-7, Math.min(7, to)); if (to === semis) return null;
    const n = Math.abs(to - semis); patch.toneSaid = { from: semis, to, at: Date.now() };
    return { text: `${why} Probá ${n} ${n === 1 ? 'semitono' : 'semitonos'} más ${to > semis ? 'arriba' : 'abajo'}: ${toneLabel(to)}.`, target: to };
  };
  // 1) la canción se sale del registro que mediste con las sirenas
  const range = loadRange();
  if (range) {
    const over = rangeOver(S.guide.midi, range, semis), k = suggestKey(S.guide.midi, range);
    if (over != null && over >= 2 && k && !k.octave && k.shift !== semis && rangeOver(S.guide.midi, range, k.shift) < over) { const a = say(k.shift, 'En este tono la canción se sale de tu registro.'); if (a) { await saveMeta(patch); return a; } }
  }
  // 2) fallás las mismas notas (agudas o graves) en dos tomas seguidas en el mismo tono
  const sh = shiftFromTake(r), dir = sh && sh.delta ? Math.sign(sh.delta) : 0;
  const prev = rec.toneMiss, fresh = !(rec.toneMissAt >= t.at);
  if (fresh) { patch.toneMiss = dir ? { semis, dir } : null; patch.toneMissAt = t.at; }
  let a = null;
  if (fresh && dir && prev && prev.semis === semis && prev.dir === dir) a = say(semis + sh.delta, dir < 0 ? 'Las notas agudas te vienen costando en las dos últimas tomas.' : 'Las notas graves te vienen costando en las dos últimas tomas.');
  await saveMeta(patch);
  return a;
}

// ---------- chat con la profe virtual (Gemini, por la función del servidor) ----------
let chatOn = null;
const CHAT_VISIBLE = false; // apagado: con la clave puesta tardaba y no respondía
async function chatEnabled() {
  if (!CHAT_VISIBLE) return false;
  if (chatOn != null || !SEP_FN) return !!chatOn;
  try { const r = await fetch(SEP_FN + '?chat=1', { headers: await fnHeaders() }); chatOn = r.ok && !!(await r.json()).chat; } catch { chatOn = null; return false; }
  return chatOn;
}
if (location.hash === '#prueba-chat') window.__ensayoChat = (box, r, t) => addProfeChat(box, r, t);
async function addProfeChat(box, r, t) {
  if (!(await chatEnabled()) || !box.isConnected) return;
  const range = loadRange();
  const datos = {
    puntaje: r.points, afinacion_pct: r.score,
    agudos_afinados_pct: r.accHigh == null ? null : Math.round(100 * r.accHigh), graves_afinados_pct: r.accLow == null ? null : Math.round(100 * r.accLow),
    desvio_promedio_centesimos: Math.round(r.bias), temblor_notas_largas: Math.round(r.wobble),
    parte_mas_floja: r.worst ? `${fmt(r.worst[0])} a ${fmt(r.worst[1])}` : null,
    tonalidad_original: S.key ? keyEs(S.key.pc, S.key.mode) : null, tono_de_la_toma: toneLabel(t.semis || 0), velocidad_pct: Math.round(100 * (t.speed || 1)),
    registro_medido: range ? `${noteName(range.lo)} a ${noteName(range.hi)}` : null, tipo_de_voz: VNAMES[$('voice').value] || null,
    devolucion: r.tips,
  };
  const wrap = document.createElement('div'); wrap.className = 'profechat';
  const log = document.createElement('div'); log.className = 'chatlog';
  const form = document.createElement('form'); form.className = 'row';
  const inp = document.createElement('input'); inp.type = 'text'; inp.placeholder = 'Preguntale a la profe sobre esta toma'; inp.maxLength = 400; inp.setAttribute('aria-label', 'Pregunta para la profe');
  const send = document.createElement('button'); send.className = 'btn small primary'; send.textContent = 'Preguntar';
  form.append(inp, send);
  const note = document.createElement('p'); note.className = 'note'; note.textContent = 'La profe virtual ve los datos de tu toma, no escucha el audio. Puede equivocarse.';
  wrap.append(log, form, note); box.append(wrap);
  const msgs = [];
  const say = (who, text) => { const p = document.createElement('p'); p.className = who === 'yo' ? 'me' : 'profe'; p.textContent = text; log.appendChild(p); p.scrollIntoView?.({ block: 'nearest' }); return p; };
  form.onsubmit = async (e) => {
    e.preventDefault(); const q = inp.value.trim(); if (!q || send.disabled) return;
    inp.value = ''; say('yo', q); msgs.push({ rol: 'yo', texto: q });
    const wait = say('profe', 'Pensando…'); send.disabled = true;
    try {
      const res = await fetch(SEP_FN, { method: 'POST', headers: { ...(await fnHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ chat: { datos, mensajes: msgs } }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { wait.textContent = j.error || 'No pude preguntarle a la profe. Probá de nuevo.'; msgs.pop(); return; }
      wait.textContent = j.texto; msgs.push({ rol: 'profe', texto: j.texto });
    } catch { wait.textContent = 'No pude conectarme. Revisá internet y probá de nuevo.'; msgs.pop(); }
    finally { send.disabled = false; }
  };
}

$('lat').oninput = () => { $('oLat').textContent = $('lat').value + ' ms'; };

// ---------- drawing: pitch lane ----------
const trail = [];
const lane = $('lane'), lctx = lane.getContext('2d');
let laneRange = [52, 76];
const probe = document.createElement('i'); probe.style.display = 'none'; document.body.appendChild(probe);
const cssCache = new Map(); let cssAge = 0;
function css(v) { // resolves light-dark() custom properties to a real color for canvas
  if (++cssAge > 400) { cssCache.clear(); cssAge = 0; }
  let c = cssCache.get(v); if (c) return c;
  probe.style.color = `var(${v})`; c = getComputedStyle(probe).color; cssCache.set(v, c); return c;
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => cssCache.clear());
new MutationObserver(() => cssCache.clear()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
function activeGuide() { return S.harm && S.guide ? { hop: S.guide.hop, midi: S.harm.midi } : S.guide; }
function targetAt(t) { // t in song time (original); returns midi incl. transposition
  const G = activeGuide(); if (!G) return NaN;
  const i = Math.floor(t / G.hop); const m = G.midi[i];
  return isNaN(m) ? NaN : m + S.semis;
}
function updateRange() {
  if (!S.guide) return;
  const v = [...S.guide.midi].filter((x) => !isNaN(x)).sort((a, b) => a - b);
  if (v.length < 20) return;
  const lo = v[Math.floor(v.length * 0.03)] + S.semis, hi = v[Math.floor(v.length * 0.97)] + S.semis;
  laneRange = [Math.floor(lo) - 3, Math.ceil(hi) + 3];
  if (laneRange[1] - laneRange[0] < 14) { const c = (laneRange[0] + laneRange[1]) / 2; laneRange = [Math.floor(c - 7), Math.ceil(c + 7)]; }
}
function drawLane(pos, youMidi) {
  if (lane.hidden) return;
  const dpr = devicePixelRatio || 1, W = lane.clientWidth, H = lane.clientHeight;
  if (lane.width !== Math.round(W * dpr)) { lane.width = Math.round(W * dpr); lane.height = Math.round(H * dpr); }
  lctx.setTransform(dpr, 0, 0, dpr, 0, 0); lctx.clearRect(0, 0, W, H);
  updateRange();
  const [lo, hi] = laneRange, top = 64, bot = H - 14;
  const y = (m) => bot - (m - lo) / (hi - lo) * (bot - top);
  const span = 8 * S.speed, t0 = pos - span * 0.35, x = (t) => (t - t0) / span * W;
  const ink = css('--ink'), mute = css('--line'), red = css('--red2'), okc = css('--ok');
  lctx.font = '600 11px Archivo, sans-serif'; lctx.textBaseline = 'middle';
  for (let m = Math.ceil(lo); m <= hi; m++) {
    const pc = ((m % 12) + 12) % 12, yy = y(m);
    lctx.strokeStyle = mute; lctx.globalAlpha = pc === 0 ? 1 : 0.45; lctx.lineWidth = 1;
    lctx.beginPath(); lctx.moveTo(0, yy); lctx.lineTo(W, yy); lctx.stroke();
    if (pc === 0 || pc === 7 || pc === 4) { lctx.globalAlpha = 0.9; lctx.fillStyle = css('--mute'); lctx.fillText(noteName(m), W - 40, yy); }
  }
  lctx.globalAlpha = 1;
  if (S.guide) {
    lctx.strokeStyle = ink; lctx.globalAlpha = 0.28; lctx.lineWidth = 9; lctx.lineCap = 'round'; lctx.lineJoin = 'round';
    const h = S.guide.hop; let pen = false; lctx.beginPath();
    for (let t = Math.max(0, t0); t < t0 + span; t += h) {
      const m = targetAt(t);
      if (isNaN(m)) { pen = false; continue; }
      const px = x(t), py = y(m);
      if (!pen) { lctx.moveTo(px, py); pen = true; } else lctx.lineTo(px, py);
    }
    lctx.stroke(); lctx.globalAlpha = 1;
  } else if (S.voc === null) {
    lctx.fillStyle = css('--mute'); lctx.font = '500 15px Archivo, sans-serif'; lctx.textAlign = 'center';
    lctx.fillText('Tocá "Sacar la voz" para ver acá la melodía que tenés que cantar.', W / 2, H / 2); lctx.textAlign = 'start';
  }
  if (trail.length) {
    lctx.lineWidth = 4; lctx.lineCap = 'round';
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1], b = trail[i];
      if (b.t - a.t > 0.15 || b.t < t0) continue;
      lctx.strokeStyle = b.ok ? okc : red;
      lctx.beginPath(); lctx.moveTo(x(a.t), y(a.m)); lctx.lineTo(x(b.t), y(b.m)); lctx.stroke();
    }
  }
  const px = x(pos);
  lctx.strokeStyle = red; lctx.lineWidth = 2; lctx.beginPath(); lctx.moveTo(px, top - 8); lctx.lineTo(px, H); lctx.stroke();
  if (youMidi) { lctx.fillStyle = red; lctx.beginPath(); lctx.arc(px, y(youMidi), 7, 0, 7); lctx.fill(); }
}

// ---------- drawing: waveform ----------
const wave = $('wave'), wctx = wave.getContext('2d');
function computePeaks() {
  const N = 1200, L = S.mix[0], step = Math.floor(L.length / N), pk = new Float32Array(N);
  for (let i = 0; i < N; i++) { let m = 0; const o = i * step; for (let j = 0; j < step; j += 16) m = Math.max(m, Math.abs(L[o + j])); pk[i] = m; }
  let mx = 0; for (const v of pk) mx = Math.max(mx, v); S.peaks = pk.map((v) => v / (mx || 1));
}
function drawWave() {
  if (!S.peaks) return;
  const dpr = devicePixelRatio || 1, W = wave.clientWidth, H = wave.clientHeight;
  if (wave.width !== Math.round(W * dpr)) { wave.width = Math.round(W * dpr); wave.height = Math.round(H * dpr); }
  wctx.setTransform(dpr, 0, 0, dpr, 0, 0); wctx.clearRect(0, 0, W, H);
  const d = S.song.duration, pos = songPos(), px = pos / d * W;
  if (P.loop) { wctx.fillStyle = css('--panel'); wctx.fillRect(P.A / d * W, 0, (P.B - P.A) / d * W, H); }
  const N = S.peaks.length, bw = W / N, ink = css('--ink'), red = css('--red2');
  for (let i = 0; i < N; i++) {
    const h = Math.max(1, S.peaks[i] * (H - 6)), xx = i * bw;
    wctx.fillStyle = xx < px ? red : ink; wctx.globalAlpha = xx < px ? 1 : 0.35;
    wctx.fillRect(xx, (H - h) / 2, Math.max(1, bw - 0.4), h);
  }
  wctx.globalAlpha = 1;
  if (P.loop) { wctx.fillStyle = red; for (const t of [P.A, P.B]) wctx.fillRect(t / d * W - 1, 0, 2, H); }
}
let drag = null;
wave.addEventListener('pointerdown', (e) => { if (!S.song) return; wave.setPointerCapture(e.pointerId); drag = { x: e.offsetX, moved: false }; });
wave.addEventListener('pointermove', (e) => {
  if (!drag) return; if (Math.abs(e.offsetX - drag.x) > 6) drag.moved = true;
  if (drag.moved) { trail.length = 0; }
});
wave.addEventListener('pointerup', (e) => {
  if (!drag) return; const d = S.song.duration, W = wave.clientWidth;
  seek(e.offsetX / W * d);
  drag = null;
});

// ---------- main loop ----------
let lastLive = 0;
function fmt(t) { t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }
function frame() {
  requestAnimationFrame(frame);
  if (!$('v-song').hidden && S.song) {
    const pos = songPos();
    let you = 0;
    if (M.an && (monitor || R.on)) {
      const hz = liveHz();
      if (hz) {
        you = hzToMidi(hz);
        const tg = targetAt(pos - (R.lat || 0.05));
        let ok = false;
        if (!isNaN(tg)) { let d = (you - tg) % 12; if (d > 6) d -= 12; if (d < -6) d += 12; ok = Math.abs(d) < 0.5; if (P.playing) { Sc.n++; if (ok) Sc.hit++; } }
        if (P.playing) { trail.push({ t: pos - (R.lat || 0.05), m: you, ok }); if (trail.length > 1200) trail.splice(0, 200); }
      }
      $('score').textContent = Sc.n > 20 ? Math.round(100 * Sc.hit / Sc.n) + '%' : '—';
    }
    const tg = targetAt(pos);
    $('tgtNote').textContent = isNaN(tg) ? '—' : noteName(tg);
    $('youNote').textContent = you ? noteName(you) : '—';
    drawLane(pos, you);
    drawWave();
    $('time').textContent = fmt(pos); $('timeLeft').textContent = '-' + fmt(S.song.duration - pos);
    if (R.on && R.stopAt && pos >= R.stopAt) stopRecording();
  }
  if (!$('v-warm').hidden) warmFrame();
}
requestAnimationFrame(frame);
addEventListener('keydown', (e) => {
  if (e.target.closest('input,select,textarea') || !S.song || $('v-song').hidden) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  if (e.key === 'ArrowLeft') seek(songPos() - 5);
  if (e.key === 'ArrowRight') seek(songPos() + 5);
});

// ---------- library ----------
async function renderLibrary() {
  const ul = $('lib'); ul.textContent = '';
  const byScore = $('libSort')?.value === 'score';
  const takes = (await idbAll('takes')) || [];
  // mejor puntaje de cada canción: el guardado o el de su mejor toma
  const songs0 = (await idbAll('songs')) || [];
  for (const s of songs0) { for (const t of takes) if (t.songId === s.id && t.points != null && (s.best == null || t.points > s.best)) { s.best = t.points; s.bestSemis = t.semis || 0; } }
  const songs = songs0.sort((a, b) => byScore ? ((b.best ?? -1) - (a.best ?? -1)) || (b.addedAt - a.addedAt) : b.addedAt - a.addedAt);
  $('libSortRow').hidden = !songs.some((x) => x.best != null);
  if (!songs.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = (await db()) ? 'Todavía no agregaste canciones. Tocá "Agregar canción" y elegí un archivo de música de tu celular o compu.' : 'Este navegador no deja guardar canciones. Igual podés usar la app: agregá la canción cada vez.'; ul.appendChild(li); }
  for (const s of songs) {
    const li = document.createElement('li');
    const nm = document.createElement('div'); nm.className = 'nm';
    const b = document.createElement('b'); b.textContent = s.name;
    const m = document.createElement('small'); const n = takes.filter((t) => t.songId === s.id).length;
    m.textContent = `${fmt(s.duration)} · ${s.vocL ? 'voz separada' : 'sin separar'}${s.key ? ' · ' + keyName(s.key.pc, s.key.mode) : ''}${n ? ` · ${n} toma${n > 1 ? 's' : ''}` : ''}`;
    nm.append(b, m);
    nm.onclick = () => loadFile(s.file, s);
    const th = document.createElement('div'); th.className = 'thumb'; th.textContent = s.vocL ? '🎤' : '♪'; th.onclick = nm.onclick;
    const del = btn('🗑', async () => { if (!confirm('¿Borrar "' + s.name + '" de este dispositivo?')) return; await idbDel('songs', s.id); for (const t of takes.filter((t) => t.songId === s.id)) await idbDel('takes', t.id); renderLibrary(); });
    del.setAttribute('aria-label', 'Borrar ' + s.name);
    const best = document.createElement('div'); best.className = 'best'; best.onclick = nm.onclick;
    const tl = (st) => { const n = (st > 0 ? '+' : '') + st; return s.key ? `${n} (${keyEs(s.key.pc + st, s.key.mode)})` : (st ? n : 'original'); };
    if (s.best != null) { const v = document.createElement('b'); v.textContent = s.best; const l = document.createElement('small'); l.textContent = 'mejor toma'; const k = document.createElement('small'); k.textContent = tl(s.bestSemis || 0); best.append(v, l, k); best.setAttribute('aria-label', `Tu mejor toma: ${s.best} de 100`); }
    else { const l = document.createElement('small'); l.textContent = 'sin tomas'; best.append(l); }
    li.append(th, nm, best, del); ul.appendChild(li);
  }
  try { const est = await navigator.storage?.estimate?.(); if (est) $('storage').textContent = `Usando ${Math.round(est.usage / 1e6)} MB de este navegador`; } catch {}
}

$('libSort')?.addEventListener('change', renderLibrary);
// ---------- device note ----------
(function deviceNote() { $('devNote').textContent = ''; })();

// ---------- warm-ups ----------
const VOICES = { soprano: [60, 81], mezzo: [57, 77], contralto: [53, 74], tenor: [48, 69], baritono: [45, 65], bajo: [40, 60] };
const VNAMES = { soprano: 'Soprano', mezzo: 'Mezzosoprano', contralto: 'Contralto', tenor: 'Tenor', baritono: 'Barítono', bajo: 'Bajo' };
const EXS = [
  { id: 'breath', area: 'Respiración', name: 'Soplo sostenido "sss"', tip: 'Tomá aire sin subir los hombros y soltalo con "sss" parejo, lo más largo que puedas sin apurarte. La app mide cuántos segundos aguantás.', breath: true, pat: [0], dur: 1 },
  { id: 'trill', area: 'Vibración', name: 'Trino de labios en 5 notas', tip: 'Hacé vibrar los labios (brrr) o la lengua (rrr) sin apretar. Si no te sale, usá "u".', pat: [0, 2, 4, 5, 7, 5, 4, 2, 0], dur: 0.5 },
  { id: 'siren', area: 'Vibración', name: 'Sirena de octava', tip: 'Con "ng" (como al final de "tango"), deslizá de abajo hacia arriba y volvé, sin cortes.', glide: true, pat: [0, 12, 0], dur: 1.5 },
  { id: 'arp', area: 'Resonancia', name: 'Arpegio "mi-ma-mo"', tip: 'Boca relajada, la "m" bien adelante. Una sílaba por nota.', pat: [0, 4, 7, 12, 7, 4, 0], dur: 0.5 },
  { id: 'stac', area: 'Respiración', name: 'Staccato "ja"', tip: 'Notas cortas, empujadas desde la panza, como una risa. Sin apretar la garganta.', pat: [0, 4, 7, 4, 0], dur: 0.33, stac: true },
  { id: 'nine', area: 'Resonancia', name: 'Escala de 9 con "a"', tip: 'Empezá con "ng" y abrí a "a" sin cambiar el lugar del sonido. Aire parejo.', pat: [0, 2, 4, 5, 7, 9, 11, 12, 14, 12, 11, 9, 7, 5, 4, 2, 0], dur: 0.33 },
  { id: 'straw', area: 'Vibración', name: 'Pajita en agua', tip: 'Poné una pajita en un vaso con 2 o 3 dedos de agua. Soplá haciendo "uuu" en cada nota: burbujas parejas, sin inflar los cachetes. Relaja y ordena la voz.', pat: [0, 2, 4, 2, 0], dur: 1.2 },
  { id: 'strawSiren', area: 'Vibración', name: 'Sirena con pajita', tip: 'Con la pajita en el agua, deslizá de grave a agudo y volvé, sin cortar las burbujas. Ideal antes de los agudos.', glide: true, pat: [0, 9, 0], dur: 1.8 },
  { id: 'hum', area: 'Resonancia', name: 'Bocca chiusa "mmm"', tip: 'Labios cerrados y dientes separados. Sentí cosquillas en labios y nariz. Si aprieta, bajá el volumen.', pat: [0, 2, 4, 5, 4, 2, 0], dur: 0.6 },
  { id: 'hold', area: 'Respiración', name: 'Nota larga y pareja', tip: 'Sostené la nota 4 tiempos con "u" o "o", sin que tiemble ni cambie el volumen.', pat: [0], dur: 4 },
];
let curEx = EXS.find((e) => e.id === 'trill');
const exList = $('exList');
for (const ex of EXS) {
  const b = document.createElement('button'); b.setAttribute('aria-pressed', ex === curEx);
  const t = document.createElement('b'); t.textContent = ex.name; const s = document.createElement('span'); s.textContent = (ex.area ? ex.area + ' · ' : '') + ex.tip;
  b.append(t, s); b.onclick = () => { stopWarm(); curEx = ex; for (const c of exList.children) c.setAttribute('aria-pressed', c === b); showEx(); };
  exList.appendChild(b);
}
function showEx() { $('exName').textContent = curEx.name; $('exTip').textContent = curEx.tip; drawKbd(); }
function selectExercise(name) { const ex = EXS.find((e) => e.name === name || e.id === name); if (!ex) return; stopWarm(); curEx = ex; for (const c of exList.children) c.setAttribute('aria-pressed', c.firstChild.textContent === ex.name); showEx(); $('exName').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
function voiceRange() {
  const r = loadRange();
  if (r && r.type === $('voice').value) return [Math.round(r.lo) + 1, Math.round(r.hi) - 1];
  return VOICES[$('voice').value] || VOICES.mezzo;
}
function showRange() {
  const r = loadRange();
  let saved = null; try { saved = localStorage.getItem('ensayo.voz'); } catch {}
  if (r) {
    if (!r.type) r.type = classifyVoice(r);
    if (!saved) $('voice').value = r.type;
    $('voiceType').textContent = VNAMES[r.type];
    $('rangeNote').textContent = `Tu registro medido va de ${noteName(r.lo)} a ${noteName(r.hi)}, que se parece al de ${VNAMES[r.type].toLowerCase()}. Los ejercicios suben y bajan dentro de tu registro.`;
    $('rangeBtn').textContent = 'Medir de nuevo';
  } else if (saved) { $('voiceType').textContent = VNAMES[saved] + ' (elegido a mano)'; }
  if (saved) $('voice').value = saved;
  const [lo, hi] = voiceRange();
  $('wVoiceLine').textContent = `Para tu voz: ${VNAMES[$('voice').value]}, de ${noteName(lo)} a ${noteName(hi)}. Cambiala en "Mi voz".`;
  renderForYou();
}
$('voice').addEventListener('change', () => { try { localStorage.setItem('ensayo.voz', $('voice').value); } catch {} stopWarm(); showRange(); drawKbd(); });
function warmPane(id) { for (const [b, p] of [['wsEx', 'wpEx'], ['wsVid', 'wpVid'], ['wsVoice', 'wpVoice']]) { $(b).setAttribute('aria-selected', p === id); $(p).hidden = p !== id; } if (id === 'wpVid') renderVideos(); if (id === 'wpEx') requestAnimationFrame(drawKbd); }
$('wsEx').onclick = () => warmPane('wpEx'); $('wsVid').onclick = () => warmPane('wpVid'); $('wsVoice').onclick = () => warmPane('wpVoice');
function renderForYou() {
  const box = $('forYou'); const n = needsSummary();
  if (!n.length) { box.hidden = true; return; }
  box.hidden = false; box.textContent = '';
  const h = document.createElement('b'); h.textContent = 'Para vos, según tus últimas tomas:'; box.appendChild(h);
  for (const it of n.slice(0, 3)) {
    const row = document.createElement('div'); row.className = 'row';
    const sp = document.createElement('span'); sp.textContent = it.text; sp.style.flex = '1 1 200px';
    row.append(sp, btn(it.exercise, () => selectExercise(it.exercise))); box.appendChild(row);
  }
  const all = btn('Rutina para vos', () => { const list = [...new Set(n.map((x) => x.exercise))].map((nm) => EXS.find((e) => e.name === nm)).filter(Boolean); if (list.length) startWarm(list); });
  all.classList.add('primary'); box.appendChild(all);
}
// ---- range test ----
const RT = { on: false };
const VCENTER = { soprano: 70.5, mezzo: 67, contralto: 63.5, tenor: 58.5, baritono: 55, bajo: 50 };
function classifyVoice(r) {
  const mid = (r.lo + r.hi) / 2; let best = 'mezzo', bd = 1e9;
  for (const [k, c] of Object.entries(VCENTER)) { const d = Math.abs(mid - c); if (d < bd) { bd = d; best = k; } }
  // keep the previous type when we are near a border, so it doesn't jump between tests
  if (r.prev && r.prev !== best && VCENTER[r.prev] && Math.abs(mid - VCENTER[r.prev]) - bd < 1.2) best = r.prev;
  return best;
}
function rangeHistory() { try { return JSON.parse(localStorage.getItem('ensayo.registros') || '[]'); } catch { return []; } }
$('rangeBtn').onclick = async () => {
  if (!(await micOn())) return;
  RT.on = true; $('rangeTest').hidden = false; $('rangeBtn').disabled = true;
  const passes = [];
  try {
    const steps = [
      'Sirena 1 de 2. Con la boca casi cerrada, hacé "uuu" suave y sin cortar: empezá en tu nota más grave cómoda, subí despacio como una sirena hasta la más aguda que te salga sin gritar, y volvé a bajar. Si la voz se quiebra arriba, no pasa nada: seguí.',
      'Sirena 2 de 2. Lo mismo otra vez: grave, subí despacio hasta arriba y bajá. Tomá aire antes de empezar.',
    ];
    for (const txt of steps) {
      $('rangeStep').textContent = txt;
      const p = await captureGlide();
      if (!RT.on) return;
      if (p) passes.push(p);
    }
    if (!passes.length) { toast('No te escuché bien. Probá de nuevo, más cerca del micrófono.'); return; }
    const lo = passes.reduce((a, p) => a + p.lo, 0) / passes.length, hi = passes.reduce((a, p) => a + p.hi, 0) / passes.length;
    if (hi - lo < 7) { toast('Me dio un registro muy chico. Probá de nuevo, deslizando más hacia el grave y el agudo.'); return; }
    const hist = [...rangeHistory(), { lo, hi, at: Date.now() }].slice(-3); try { localStorage.setItem('ensayo.registros', JSON.stringify(hist)); } catch {}
    const avg = { lo: hist.reduce((a, h) => a + h.lo, 0) / hist.length, hi: hist.reduce((a, h) => a + h.hi, 0) / hist.length };
    const old = loadRange();
    const rr = { lo: avg.lo, hi: avg.hi, at: Date.now(), n: hist.length };
    rr.type = classifyVoice({ ...rr, prev: old?.type });
    saveRange(rr); try { localStorage.removeItem('ensayo.voz'); } catch {} showRange();
    toast(`Tu voz se parece a la de ${VNAMES[rr.type].toLowerCase()}: de ${noteName(rr.lo)} a ${noteName(rr.hi)}.` + (hist.length > 1 ? ` Promedio de tus últimas ${hist.length} mediciones.` : ''), 6500);
  } finally { RT.on = false; $('rangeTest').hidden = true; $('rangeBtn').disabled = false; if (!wMon && !monitor) micOff(); }
};
$('rangeCancel').onclick = () => { RT.on = false; };
// one glide: keep only steady frames (pitch close to the previous ones), take the 5th and 95th percentile
function captureGlide() {
  return new Promise((res) => {
    const vals = [], recent = []; const t0 = performance.now(), LEN = 13000;
    const tick = () => {
      if (!RT.on) return res(null);
      const el = performance.now() - t0;
      const hz = liveHz();
      if (hz) {
        const m = hzToMidi(hz); recent.push(m); if (recent.length > 5) recent.shift();
        if (recent.length === 5 && Math.max(...recent) - Math.min(...recent) < 1.5 && m > 33 && m < 88) { vals.push(m); $('rangeNow').textContent = noteName(m); }
      } else recent.length = 0;
      $('rangeBar').style.width = Math.min(100, el / LEN * 100) + '%';
      $('rangeGuide').textContent = el < 1500 ? 'Tomá aire y empezá grave…' : el < LEN * 0.55 ? '↑ Subí despacio…' : el < LEN * 0.95 ? '↓ Ahora bajá despacio…' : 'Listo';
      if (el > LEN) {
        if (vals.length < 40) return res(null);
        const s = [...vals].sort((a, b) => a - b), q = (f) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
        return res({ lo: q(0.05), hi: q(0.95) });
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}
$('wTempo').oninput = () => { $('oTempo').textContent = $('wTempo').value; };
const W = { on: false, events: [], gain: null, end: 0, queue: null };
function pianoNote(midi, t, dur, g) {
  const f = midiToHz(midi);
  const env = ctx.createGain(); env.connect(g);
  env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.32, t + 0.008);
  env.gain.exponentialRampToValueAtTime(0.12, t + 0.25); env.gain.exponentialRampToValueAtTime(0.0008, t + Math.max(0.4, dur + 0.5));
  [[1, 1], [2, 0.42], [3, 0.2], [4, 0.1], [5, 0.05]].forEach(([h, a]) => {
    const o = ctx.createOscillator(); o.frequency.value = f * h; o.type = 'sine';
    const og = ctx.createGain(); og.gain.value = a; o.connect(og); og.connect(env);
    o.start(t); o.stop(t + dur + 0.6);
  });
}
function glideNote(m1, m2, m3, t, dur, g) {
  const o = ctx.createOscillator(); o.type = 'triangle'; const env = ctx.createGain(); env.gain.value = 0; o.connect(env); env.connect(g);
  o.frequency.setValueAtTime(midiToHz(m1), t); o.frequency.exponentialRampToValueAtTime(midiToHz(m2), t + dur * 0.5); o.frequency.exponentialRampToValueAtTime(midiToHz(m3), t + dur);
  env.gain.linearRampToValueAtTime(0.25, t + 0.05); env.gain.setValueAtTime(0.25, t + dur - 0.08); env.gain.linearRampToValueAtTime(0, t + dur);
  o.start(t); o.stop(t + dur + 0.05);
}
function buildEx(ex, t, g) {
  const [lo, hi] = voiceRange();
  const beat = 60 / $('wTempo').value, span = Math.max(...ex.pat);
  const roots = []; for (let r = lo; r + span <= hi; r++) roots.push(r);
  const seq = roots.concat(roots.slice(0, -1).reverse()).filter((_, i, a) => i % 1 === 0);
  const evs = [];
  for (const r of seq) {
    for (const iv of [0, 4, 7]) pianoNote(r + iv, t, beat * 1.2, g);
    t += beat * 2;
    if (ex.glide) { glideNote(r, r + 12, r, t, ex.dur * beat * 2, g); evs.push({ t, d: ex.dur * beat * 2, m: r, glide: r + 12 }); t += ex.dur * beat * 2 + beat; continue; }
    for (const iv of ex.pat) { const d = ex.dur * beat * 2; pianoNote(r + iv, t, ex.stac ? d * 0.5 : d * 0.95, g); evs.push({ t, d, m: r + iv }); t += d; }
    t += beat;
  }
  return { evs, end: t };
}
async function startWarm(list) {
  if (list.length === 1 && list[0].breath) return startBreath();
  list = list.filter((e) => !e.breath);
  audio(); stopWarm();
  W.gain = ctx.createGain(); W.gain.gain.value = 0.9; W.gain.connect(master);
  let t = ctx.currentTime + 0.3; W.events = [];
  W.names = [];
  for (const ex of list) { W.names.push({ t, ex }); const r = buildEx(ex, t, W.gain); W.events.push(...r.evs); t = r.end + 1.5; }
  W.end = t; W.on = true; W.hit = W.n = 0; W.startedAt = performance.now();
  $('wStart').textContent = 'Parar'; $('wStart').classList.remove('primary');
}
function stopWarm() {
  if (W.on && W.n > 60) logWarm(Math.round(100 * W.hit / W.n));
  else if (W.on && W.startedAt && performance.now() - W.startedAt > 30000) logWarm(null);
  W.breath = null;
  if (W.gain) { try { W.gain.disconnect(); } catch {} W.gain = null; }
  W.on = false; $('wStart').textContent = 'Empezar'; $('wStart').classList.add('primary'); $('wTarget').firstChild.textContent = '—'; $('wStatus').textContent = '';
}
$('wStart').onclick = () => { if (W.on) stopWarm(); else startWarm([curEx]); };
$('routine').onclick = () => { if (W.on) stopWarm(); startWarm(EXS); };

let wMon = false;
$('wMic').onclick = async () => {
  if (wMon) { wMon = false; if (!monitor) micOff(); } else if (await micOn()) wMon = true;
  $('wMic').setAttribute('aria-pressed', wMon); $('wMic').textContent = wMon ? 'Afinación activa' : 'Ver mi afinación';
};
let wCur = null, wYou = 0;
function warmFrame() {
  let tgt = null;
  if (W.on) {
    const now = ctx.currentTime;
    if (W.breath) { breathFrame(); return; }
    if (now > W.end) { stopWarm(); $('wStatus').textContent = 'Terminado. ¡Bien!'; renderWeek(); }
    for (const e of W.events) if (now >= e.t && now < e.t + e.d) { tgt = e; break; }
    if (W.names) { let cur = null; for (const n of W.names) if (now >= n.t) cur = n.ex; if (cur && cur !== curEx) { curEx = cur; showEx(); for (const c of exList.children) c.setAttribute('aria-pressed', c.firstChild.textContent === cur.name); } }
  }
  let tm = null;
  if (tgt) { tm = tgt.glide ? tgt.m + 12 * (1 - Math.abs(1 - 2 * (ctx.currentTime - tgt.t) / tgt.d)) : tgt.m; }
  $('wTarget').firstChild.textContent = tgt ? noteName(tgt.glide ? Math.round(tm) : tgt.m) : (W.on ? '…' : '—');
  wYou = 0;
  if (wMon && M.an) { const hz = liveHz(); if (hz) wYou = hzToMidi(hz); }
  $('wYou').firstChild.textContent = wYou ? noteName(wYou) : '—';
  if (W.on && tgt && wYou) { W.n++; let d = (wYou - tm) % 12; if (d > 6) d -= 12; if (d < -6) d += 12; if (Math.abs(d) < 0.5) W.hit++; if (W.n > 30) $('wStatus').textContent = `Afinación en este ejercicio: ${Math.round(100 * W.hit / W.n)}%`; }
  wCur = tm; drawKbd();
}
const kbd = $('kbd'), kctx = kbd.getContext('2d');
function drawKbd() {
  const dpr = devicePixelRatio || 1, Wd = kbd.clientWidth, H = kbd.clientHeight; if (!Wd) return;
  if (kbd.width !== Math.round(Wd * dpr)) { kbd.width = Math.round(Wd * dpr); kbd.height = Math.round(H * dpr); }
  kctx.setTransform(dpr, 0, 0, dpr, 0, 0); kctx.clearRect(0, 0, Wd, H);
  const [lo, hi] = voiceRange();
  const a = lo - (((lo % 12) + 12) % 12 === 0 ? 0 : 1), b = hi + 3;
  const whites = []; for (let m = a; m <= b; m++) if (![1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12)) whites.push(m);
  const ww = Wd / whites.length, red = css('--red'), ink = css('--ink'), bg = css('--bg'), line = css('--line');
  const isT = (m) => wCur != null && Math.round(wCur) === m;
  whites.forEach((m, i) => {
    kctx.fillStyle = isT(m) ? red : bg; kctx.fillRect(i * ww + 1, 0, ww - 2, H - 2);
    kctx.strokeStyle = line; kctx.strokeRect(i * ww + 1, 0, ww - 2, H - 2);
    if (((m % 12) + 12) % 12 === 0) { kctx.fillStyle = isT(m) ? '#fff' : ink; kctx.font = '600 11px Archivo'; kctx.fillText(noteName(m), i * ww + 4, H - 10); }
  });
  whites.forEach((m, i) => {
    const bm = m + 1; if (![1, 3, 6, 8, 10].includes(((bm % 12) + 12) % 12) || bm > b) return;
    kctx.fillStyle = isT(bm) ? red : ink; kctx.fillRect(i * ww + ww * 0.68, 0, ww * 0.64, H * 0.6);
  });
  if (wYou) {
    const pos = (m) => { let i = whites.findIndex((w) => w >= Math.round(m)); if (i < 0) i = whites.length - 1; return i * ww + ww / 2; };
    kctx.fillStyle = css('--red2'); kctx.beginPath(); kctx.arc(pos(wYou), H * 0.8, 7, 0, 7); kctx.fill();
  }
}
showEx();
showRange();
renderLibrary();
addEventListener('resize', () => { drawKbd(); drawWave(); });

document.addEventListener('visibilitychange', () => { if (document.hidden) { try { stopWarm(); } catch {} } });

// ---------- armonías ----------
function getHarms() {
  if (S.harms || !S.guide || !S.key) return S.harms;
  const r = loadRange(), [vlo, vhi] = voiceRange();
  const lo = (r?.lo ?? vlo) - S.semis, hi = (r?.hi ?? vhi) - S.semis;
  try { S.harms = buildHarmonies(S.guide, S.key, monoOf(S.inst), SR, lo, hi); } catch (e) { console.error(e); S.harms = []; }
  return S.harms;
}
function harmBuffer() {
  if (!S.harm || !S.bufInst) return null;
  const len = S.bufInst.length, x = synthHarmony(S.harm, S.guide.hop, S.semis, S.ratio, SR, len);
  return toBuffer([x, x]);
}
function setHarm(h, practice) {
  S.harm = h; S.bufHarm = harmBuffer(); MUTE.harm = false;
  $('harmFader').hidden = !h; $('harmTag').hidden = !(h && practice); if (h) $('harmTag').textContent = 'Practicando: ' + h.name + ' ✕';
  S.harmPractice = !!(h && practice);
  syncMute(); if (P.playing) play(songPos());
  renderHarms();
}
function harmStart(h) { // primer momento en que suena la armonía
  for (let i = 0; i < h.midi.length; i++) if (!isNaN(h.midi[i])) return Math.max(0, i * S.guide.hop - 1);
  return 0;
}
function renderHarms() {
  const box = $('harmList'); box.textContent = '';
  const list = getHarms();
  if (!S.voc || !S.guide) { $('harmIntro').textContent = 'Para armar armonías necesito la melodía: primero tocá "Sacar la voz".'; $('harmOff').hidden = true; return; }
  if (!S.key) { $('harmIntro').textContent = 'Estoy buscando la tonalidad de la canción. Probá de nuevo en unos segundos.'; return; }
  if (!list?.length) { $('harmIntro').textContent = 'No pude armar armonías para esta canción.'; return; }
  $('harmIntro').textContent = 'Elegí una segunda voz para cantar junto con la principal. Escuchala primero: suena suave, como un piano, encima de la canción. Están en tu registro.';
  for (const h of list) {
    const row = document.createElement('div'); row.className = 'harmrow'; row.setAttribute('aria-current', S.harm?.id === h.id && S.harmPractice);
    const b = document.createElement('b'); b.textContent = h.name; const d = document.createElement('span'); d.className = 'note'; d.textContent = h.desc;
    const r = document.createElement('div'); r.className = 'row';
    r.append(btn(S.harm?.id === h.id && P.playing && !S.harmPractice ? 'Parar' : 'Escuchar', () => {
      if (S.harm?.id === h.id && P.playing && !S.harmPractice) { pause(); setHarm(null); return; }
      setHarm(h, false); MUTE.voc = false; syncMute(); play(harmStart(h)); renderHarms();
    }));
    const go = btn('Practicar esta', () => { setHarm(h, true); MUTE.voc = false; syncMute(); closeSheets(); if (!P.playing) seek(harmStart(h)); toast(`Practicás ${h.name.toLowerCase()}. Grabá como siempre: el puntaje y la devolución comparan con esta voz.`, 6000); });
    go.classList.add('primary'); r.append(go);
    row.append(b, d, r); box.appendChild(row);
  }
  $('harmOff').hidden = !S.harm;
}
$('harmBtn').onclick = () => { renderHarms(); openSheet('harmSheet'); };
$('harmOff').onclick = () => { setHarm(null); closeSheets(); toast('Volviste a practicar la melodía.'); };
$('harmTag').onclick = () => { setHarm(null); toast('Volviste a practicar la melodía.'); };
// al cerrar la hoja, si solo estaba escuchando, saco la armonía
const _closeSheets = closeSheets;
closeSheets = function () { const wasOpen = !$('harmSheet').hidden; _closeSheets(); if (wasOpen && S.harm && !S.harmPractice) { if (P.playing) pause(); setHarm(null); } };

// ---------- compartir la app ----------
const SHARE_URL = 'https://vikilescano.github.io/ensayo/';
const SHARE_TEXT = [
  'Te paso Ensayo, una app gratis para practicar canto: le saca la voz a una canción para cantar encima, cambia el tono sin deformar la voz y te da devolución de tus tomas.',
  '',
  '1. Abrila: ' + SHARE_URL,
  '2. Para tenerla como app: en Android, tocá los 3 puntitos de Chrome y "Agregar a la pantalla principal". En iPhone, abrila en Safari, tocá Compartir y "Agregar a inicio".',
  '3. Tocá "Agregar canción" y elegí un MP3 de tu celu. Después tocá "Sacar la voz".',
].join('\n');
function shareApp() {
  const wa = 'https://wa.me/?text=' + encodeURIComponent(SHARE_TEXT);
  // abre WhatsApp con el mensaje listo; la persona elige a quién mandarlo
  if (isMobile) location.href = wa; else window.open(wa, '_blank', 'noopener');
}
$('shareApp').onclick = shareApp; $('shareApp2').onclick = shareApp;

// ---------- lyrics & reference video ----------
function renderLyrics() {
  const has = !!(S.lyrics && S.lyrics.trim()), el = $('lyr');
  el.textContent = ''; el.classList.toggle('sync', !!S.lyrSync);
  if (has && S.lyrSync) {
    const lines = S.lyrics.split('\n');
    lines.forEach((ln, i) => { const d = document.createElement('div'); d.className = 'ln'; d.textContent = ln || ' '; const sg = S.lyrSync[i]; if (sg) d.dataset.t = sg.start; el.appendChild(d); });
  } else if (has) el.textContent = S.lyrics.trim();
  $('lyrEmpty').hidden = has; el.scrollTop = 0;
  $('lyrAutoBtn').disabled = !S.voc;
}
function openLyrics() { $('lyrAutoBtn').disabled = !S.voc; $('lyrAutoNote').textContent = S.voc ? 'La app escucha la voz separada y escribe la letra con el momento de cada renglón, como Moises. Puede tener errores: después la corregís.' : 'Para sacarla automáticamente, primero tocá "Sacar la voz".'; $('lyrText').value = S.lyrics || ''; $('lyrAuto').checked = S.lyrAuto !== false; openSheet('lyrSheet'); }
$('mp3Help').onclick = (e) => { e.preventDefault(); $('mp3Steps').hidden = !$('mp3Steps').hidden; };
$('lyrBtn').onclick = openLyrics; $('lyrAdd').onclick = openLyrics;
$('lyrAutoBtn').onclick = async () => {
  if (!S.voc) return toast('Primero tocá "Sacar la voz": la letra se saca de la voz separada.');
  const b = $('lyrAutoBtn'), note = $('lyrAutoNote'); b.disabled = true;
  let wake = null; try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  const t0 = performance.now(), tick = setInterval(() => { note.textContent = `Escuchando la voz… ${fmt((performance.now() - t0) / 1000)}. Suele tardar menos de un minuto.`; }, 1000);
  try {
    note.textContent = 'Preparando la voz…';
    const mp3 = await encodeMp3([monoOf(S.voc)], SR, null, 64);
    let segs = null;
    if (SEP_FN) {
      const fd = new FormData(); fd.append('audio', new File([mp3], 'voz.mp3', { type: 'audio/mpeg' })); fd.append('tipo', 'letra'); fd.append('duracion', String(Math.round(S.song.duration || 0)));
      const d = await fnCall('', { method: 'POST', body: fd });
      // el trabajo sigue en el servidor aunque salgas de la app: guardo su id para retomarlo al volver
      try { localStorage.setItem('ensayo.lyr.' + S.song.id, JSON.stringify({ id: d.id, at: Date.now() })); } catch {}
      segs = await pollLyrics(S.song.id, d.id);
      if (!segs) return;
    } else {
    const { Client, handle_file } = await import('./lib/gradio-client.js?v=23');
    const app = await Client.connect(SERVER_SPACE, { events: ['data', 'status'] });
    const job = app.submit('/transcribir', [handle_file(new File([mp3], 'voz.mp3', { type: 'audio/mpeg' })), '']);
    let res = null;
    for await (const ev of job) {
      if (ev.type === 'status' && ev.stage === 'error') throw new Error(typeof ev.message === 'string' ? ev.message : 'error del servidor');
      if (ev.type === 'data') { res = ev.data?.[0]; break; }
    }
    segs = res?.segments || [];
    }
    if (!segs.length) throw new Error('no se entendió ninguna palabra');
    if (!SEP_FN) await applyLyrics(S.song.id, segs);
    note.textContent = 'Listo y guardada. Si ves errores, corregilos acá sin agregar ni sacar renglones (así no se pierden los tiempos) y tocá Guardar.';
  } catch (e) { note.textContent = 'No pude sacar la letra: ' + (e.message || e) + '. Podés pegarla a mano.'; }
  finally { clearInterval(tick); b.disabled = !S.voc; try { wake?.release(); } catch {} }
};
// espera el resultado de la letra automática y lo guarda en esa canción (aunque estés en otra)
const lyrPolls = new Set();
async function pollLyrics(songId, id) {
  if (lyrPolls.has(id)) return null; lyrPolls.add(id);
  try {
    let fails = 0;
    for (;;) {
      await sleep(3000);
      let st; try { st = await fnCall('?id=' + encodeURIComponent(id)); fails = 0; } catch (e) { if (++fails > 15) throw e; continue; }
      if (st.status === 'succeeded') { const segs = st.segmentos || []; if (segs.length) await applyLyrics(songId, segs); return segs; }
      if (st.status === 'failed' || st.status === 'canceled') throw new Error(st.error || 'el trabajo no terminó');
    }
  } finally { lyrPolls.delete(id); try { localStorage.removeItem('ensayo.lyr.' + songId); } catch {} }
}
async function applyLyrics(songId, segs) {
  const lyrics = segs.map((x) => x.text).join('\n'), lyrSync = segs.map((x) => ({ start: x.start, end: x.end }));
  const rec = await idbGet('songs', songId); if (rec) { rec.lyrics = lyrics; rec.lyrSync = lyrSync; await idbPut('songs', rec); }
  if (S.song?.id === songId) { S.lyrics = lyrics; S.lyrSync = lyrSync; $('lyrText').value = lyrics; renderLyrics(); }
}
function resumeLyrics(songId) {
  if (!SEP_FN) return;
  let p = null; try { p = JSON.parse(localStorage.getItem('ensayo.lyr.' + songId) || 'null'); } catch {}
  if (!p || Date.now() - p.at > 50 * 60 * 1000) { try { localStorage.removeItem('ensayo.lyr.' + songId); } catch {} return; }
  toast('Sigo sacando la letra de esta canción; aparece sola cuando esté.');
  pollLyrics(songId, p.id).then((segs) => { if (segs?.length && S.song?.id === songId) toast('Listo: ya está la letra.'); }).catch(() => {});
}

$('lyrSave').onclick = async () => {
  const txt = $('lyrText').value;
  // si cambió la cantidad de renglones, ya no sabemos en qué momento va cada uno
  if (S.lyrSync && txt.split('\n').length !== S.lyrSync.length) S.lyrSync = null;
  S.lyrics = txt; S.lyrAuto = $('lyrAuto').checked;
  await saveMeta({ lyrics: S.lyrics, lyrSync: S.lyrSync, lyrAuto: S.lyrAuto }); closeSheets(); renderLyrics(); toast('Guardado.');
};

let lyrTouch = 0;
for (const ev of ['wheel', 'touchstart', 'pointerdown']) $('lyr').addEventListener(ev, () => { lyrTouch = performance.now(); }, { passive: true });
setInterval(() => {
  const el = $('lyr'); if (!S.song || !S.lyrAuto || !P.playing || !el.textContent || performance.now() - lyrTouch < 6000) return;
  if (S.lyrSync) {
    const pos = songPos(); let cur = null;
    for (const d of el.children) { if (d.dataset.t != null && +d.dataset.t <= pos + 0.3) cur = d; }
    for (const d of el.children) d.classList.toggle('on', d === cur);
    if (cur) el.scrollTop = Math.max(0, cur.offsetTop - el.clientHeight / 3);
    return;
  }
  const max = el.scrollHeight - el.clientHeight; if (max <= 0) return;
  const f = Math.min(1, Math.max(0, (songPos() - 4) / Math.max(10, S.song.duration - 14)));
  el.scrollTop = f * max;
}, 500);

// ---------- breath meter and weekly progress ----------
function loadProg() { try { return JSON.parse(localStorage.getItem('ensayo.progreso') || '{}'); } catch { return {}; } }
function saveProg(p) { try { localStorage.setItem('ensayo.progreso', JSON.stringify(p)); } catch {} }
function dayKey(d = new Date()) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function logWarm(score) {
  const p = loadProg(); p.days = p.days || {}; const k = dayKey(); const d = p.days[k] || { n: 0, scores: [] };
  d.n++; if (score != null) d.scores.push(score); p.days[k] = d;
  for (const key of Object.keys(p.days)) if (Date.now() - new Date(key).getTime() > 90 * 864e5) delete p.days[key];
  saveProg(p); renderWeek();
}
function renderWeek() {
  const p = loadProg(), days = p.days || {}; let n = 0; const sc = [], prev = [];
  for (let i = 0; i < 14; i++) { const d = new Date(Date.now() - i * 864e5), k = dayKey(d), v = days[k]; if (!v) continue; if (i < 7) { n++; sc.push(...v.scores); } else prev.push(...v.scores); }
  const avg = (a) => a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null;
  const parts = [];
  if (n) parts.push(`Esta semana calentaste ${n} ${n === 1 ? 'día' : 'días'}.`);
  const a = avg(sc), b = avg(prev);
  if (a != null) parts.push(`Afinación en los ejercicios: ${a}%` + (b != null ? (a > b ? `, ${a - b} puntos más que la semana anterior.` : a < b ? `, ${b - a} puntos menos que la semana anterior.` : ', igual que la semana anterior.') : '.'));
  if (p.breathBest) parts.push(`Tu mejor soplo: ${p.breathBest} segundos.`);
  $('wWeek').textContent = parts.join(' '); $('wWeek').hidden = !parts.length;
}
async function startBreath() {
  stopWarm(); if (!(await micOn())) return;
  W.on = true; W.breath = { t0: 0, last: 0, phase: 'wait', at: performance.now() };
  $('wStart').textContent = 'Parar'; $('wStart').classList.remove('primary');
  $('wStatus').textContent = 'Tomá aire y empezá el "sss" cuando quieras.';
}
function breathFrame() {
  const B = W.breath; if (!M.an) return;
  M.an.getFloatTimeDomainData(M.buf); let e = 0; for (let i = 0; i < M.buf.length; i++) e += M.buf[i] * M.buf[i];
  const rms = Math.sqrt(e / M.buf.length), now = performance.now(), loud = rms > 0.015;
  if (B.phase === 'wait') { if (loud) { B.phase = 'on'; B.t0 = now; B.last = now; } else if (now - B.at > 30000) { stopWarm(); $('wStatus').textContent = 'No te escuché. Acercate al micrófono y probá de nuevo.'; } }
  else if (B.phase === 'on') {
    if (loud) B.last = now;
    const secs = (B.last - B.t0) / 1000;
    $('wTarget').firstChild.textContent = secs.toFixed(0) + ' s';
    if (now - B.last > 700) {
      const p = loadProg(), best = p.breathBest || 0, got = Math.round(secs);
      if (got > best) { p.breathBest = got; saveProg(p); }
      stopWarm(); if (!wMon && !monitor) micOff();
      logWarm(null);
      $('wStatus').textContent = got < 3 ? 'Fue muy corto. Probá de nuevo con un "sss" parejo.' : `Aguantaste ${got} segundos.` + (best ? (got > best ? ' ¡Es tu mejor marca!' : ` Tu mejor marca es ${best}.`) : '') + (got < 15 ? ' Con práctica se llega a 20 o más: soltá el aire más despacio.' : '');
    }
  }
}
renderWeek();
}
