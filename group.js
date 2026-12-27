// Ensayo: grupo de canto compartido (lista de temas, tono por persona, tomas con comentarios, orden de ensayo, videos).
// Guarda los datos en Supabase (plan gratis). Las canciones NO se suben: cada persona usa su propio archivo.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

{
const $ = (id) => document.getElementById(id);
const LS = 'ensayo.grupo';
const G = { sb: null, group: null, me: null, songs: [], tones: {}, takes: {}, open: new Set(), linked: null };
const enabled = !!(SUPABASE_URL && SUPABASE_KEY);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4500); }
function load() { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } }
function save() { try { localStorage.setItem(LS, JSON.stringify({ group: G.group, me: G.me })); } catch {} }

async function client() {
  if (G.sb) return G.sb;
  if (!window.supabase) await new Promise((res, rej) => { const s = document.createElement('script'); s.src = new URL('./lib/supabase.js', import.meta.url).href; s.onload = res; s.onerror = () => rej(new Error('no se pudo cargar')); document.head.appendChild(s); });
  G.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  const { data } = await G.sb.auth.getSession();
  if (!data.session) { const r = await G.sb.auth.signInAnonymously(); if (r.error) throw r.error; }
  return G.sb;
}
async function uid() { const { data } = await G.sb.auth.getUser(); return data.user?.id; }

// ---------- views ----------
function view(name) { for (const v of ['gOff', 'gJoin', 'gHome']) $(v).hidden = v !== name; }
function render() {
  if (!enabled) return view('gOff');
  if (!G.group) return view('gJoin');
  view('gHome');
  $('gName').textContent = G.group.name;
  $('gCode').textContent = G.group.code;
  renderSongs();
}
function invite() { return location.origin + location.pathname + '#unirme=' + (G.group?.code || ''); }

$('gCreate').onclick = async () => {
  const name = $('gNewName').value.trim(), me = $('gMe').value.trim();
  if (!me) return toast('Escribí tu nombre.');
  if (!name) return toast('Escribí el nombre del grupo.');
  try { await client(); const r = await G.sb.rpc('create_group', { p_name: name, p_member: me }); if (r.error) throw r.error; G.group = { id: r.data.id, name: r.data.name, code: r.data.code }; G.me = me; save(); render(); await refresh(); toast('Grupo creado. Compartí la invitación con el resto.'); }
  catch (e) { toast('No se pudo crear el grupo: ' + (e.message || e)); }
};
$('gJoinBtn').onclick = async () => {
  const code = $('gJoinCode').value.trim(), me = $('gMe').value.trim();
  if (!me) return toast('Escribí tu nombre.');
  if (!code) return toast('Escribí el código del grupo.');
  try { await client(); const r = await G.sb.rpc('join_group', { p_code: code, p_member: me }); if (r.error) throw r.error; G.group = { id: r.data.id, name: r.data.name, code: r.data.code }; G.me = me; save(); render(); await refresh(); toast('¡Listo! Ya estás en ' + r.data.name + '.'); }
  catch (e) { toast(/inexistente/.test(e.message || '') ? 'No encontré un grupo con ese código.' : 'No pude unirte: ' + (e.message || e)); }
};
$('gInvite').onclick = async () => {
  const text = `Sumate a "${G.group.name}" en Ensayo: ${invite()} (código ${G.group.code})`;
  try { if (navigator.share) { await navigator.share({ text }); return; } } catch {}
  try { await navigator.clipboard.writeText(text); toast('Invitación copiada. Pegala en WhatsApp.'); } catch { prompt('Copiá esta invitación:', text); }
};
$('gLeave').onclick = async () => {
  if (!confirm('¿Salir del grupo en este dispositivo?')) return;
  try { await client(); await G.sb.from('members').delete().eq('group_id', G.group.id).eq('user_id', await uid()); } catch {}
  G.group = null; save(); render();
};

// ---------- songs ----------
async function refresh() {
  if (!G.group) return;
  try {
    await client();
    const gid = G.group.id, me = await uid();
    const [s, t, k] = await Promise.all([
      G.sb.from('songs').select('*').eq('group_id', gid).order('position').order('created_at'),
      G.sb.from('tones').select('song_id,semis').eq('group_id', gid).eq('user_id', me),
      G.sb.from('takes').select('id,song_id,author,path,seconds,created_at,user_id').eq('group_id', gid).order('created_at', { ascending: false }),
    ]);
    if (s.error) throw s.error;
    G.songs = s.data || []; G.tones = {}; for (const r of t.data || []) G.tones[r.song_id] = r.semis;
    G.takes = {}; for (const r of k.data || []) (G.takes[r.song_id] ||= []).push(r);
    G.uid = me;
    renderSongs();
  } catch (e) { $('gSongs').textContent = 'No pude leer el grupo. Revisá tu conexión.'; }
}
function renderSongs() {
  const reh = G.songs.filter((s) => s.in_rehearsal).sort((a, b) => a.position - b.position);
  const ol = $('gRehearsal'); ol.innerHTML = '';
  if (!reh.length) ol.innerHTML = '<li class="note">Marcá temas con "Al ensayo" para armar el orden del próximo encuentro.</li>';
  reh.forEach((s, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="nm">${i + 1}. ${esc(s.title)}</span>`;
    li.append(mini('↑', () => move(s, -1, reh), i === 0), mini('↓', () => move(s, 1, reh), i === reh.length - 1));
    ol.appendChild(li);
  });
  const box = $('gSongs'); box.innerHTML = '';
  if (!G.songs.length) box.innerHTML = '<p class="note">Todavía no hay temas. Agregá el primero con el botón de abajo.</p>';
  for (const s of G.songs) {
    const el = document.createElement('article'); el.className = 'gsong';
    const tone = G.tones[s.id]; const takes = G.takes[s.id] || [];
    el.innerHTML = `<div class="row"><h3>${esc(s.title)}</h3><span class="spacer"></span>${s.link ? `<a class="btn small" href="${esc(s.link)}" target="_blank" rel="noopener">Escuchar</a>` : ''}</div>
      <p class="meta">${s.lead ? `<b>Principal:</b> ${esc(s.lead)}` : ''}${s.backing ? ` · <b>Coros:</b> ${esc(s.backing)}` : ''}${tone != null ? ` · <b>Tu tono:</b> ${tone > 0 ? '+' : ''}${tone}` : ''}</p>
      ${s.notes ? `<p class="note">${esc(s.notes)}</p>` : ''}`;
    const row = document.createElement('div'); row.className = 'row';
    const pr = btn('Practicar', () => practice(s)); pr.classList.add('primary');
    row.append(pr, btn(`Tomas (${takes.length})`, () => { G.open.has(s.id) ? G.open.delete(s.id) : G.open.add(s.id); renderSongs(); }),
      btn(s.in_rehearsal ? 'Quitar del ensayo' : 'Al ensayo', () => toggleRehearsal(s)), btn('Editar', () => editSong(s)));
    el.appendChild(row);
    if (G.open.has(s.id)) el.appendChild(takesBox(s, takes));
    box.appendChild(el);
  }
}
function btn(label, fn) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = label; b.onclick = fn; return b; }
function mini(label, fn, dis) { const b = btn(label, fn); b.disabled = !!dis; b.setAttribute('aria-label', label === '↑' ? 'Subir' : 'Bajar'); return b; }
async function move(s, d, list) {
  const i = list.indexOf(s), j = i + d; if (j < 0 || j >= list.length) return;
  const o = list[j]; const a = i, b = j;
  list.forEach((x, k) => { x.position = k; }); s.position = b; o.position = a;
  renderSongs();
  await Promise.all([G.sb.from('songs').update({ position: s.position }).eq('id', s.id), G.sb.from('songs').update({ position: o.position }).eq('id', o.id)]);
}
async function toggleRehearsal(s) {
  const pos = s.in_rehearsal ? 0 : G.songs.filter((x) => x.in_rehearsal).length;
  const r = await G.sb.from('songs').update({ in_rehearsal: !s.in_rehearsal, position: pos }).eq('id', s.id);
  if (r.error) return toast('No pude guardar el cambio.');
  s.in_rehearsal = !s.in_rehearsal; s.position = pos; renderSongs();
}
function cleanLink(v) { v = (v || '').trim(); if (!v) return null; if (!/^https:\/\//i.test(v)) v = 'https://' + v.replace(/^http:\/\//i, ''); return v; }
function editSong(s) {
  const f = $('gForm'); f.hidden = false; f.dataset.id = s?.id || '';
  $('gfTitle').value = s?.title || ''; $('gfLink').value = s?.link || ''; $('gfLead').value = s?.lead || ''; $('gfBack').value = s?.backing || ''; $('gfNotes').value = s?.notes || '';
  $('gfDel').hidden = !s; $('gfTitle').focus(); f.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
$('gAdd').onclick = () => editSong(null);
$('gfCancel').onclick = () => { $('gForm').hidden = true; };
$('gForm').onsubmit = async (e) => {
  e.preventDefault();
  const row = { title: $('gfTitle').value.trim(), link: cleanLink($('gfLink').value), lead: $('gfLead').value.trim() || null, backing: $('gfBack').value.trim() || null, notes: $('gfNotes').value.trim() || null };
  if (!row.title) return toast('Falta el nombre del tema.');
  const id = $('gForm').dataset.id;
  const r = id ? await G.sb.from('songs').update(row).eq('id', id) : await G.sb.from('songs').insert({ ...row, group_id: G.group.id, position: G.songs.length });
  if (r.error) return toast('No pude guardar el tema: ' + r.error.message);
  $('gForm').hidden = true; refresh();
};
$('gfDel').onclick = async () => {
  const id = $('gForm').dataset.id; if (!id || !confirm('¿Borrar este tema para todo el grupo?')) return;
  await G.sb.from('songs').delete().eq('id', id); $('gForm').hidden = true; refresh();
};

// ---------- practice link + tone ----------
function practice(s) {
  G.linked = { id: s.id, title: s.title, group_id: G.group.id };
  window.EnsayoApp?.link(G.linked, G.tones[s.id]);
}
async function saveTone(semis) {
  if (!G.linked || !G.sb) return;
  G.tones[G.linked.id] = semis;
  await G.sb.from('tones').upsert({ song_id: G.linked.id, group_id: G.linked.group_id, semis }, { onConflict: 'song_id,user_id' });
}

// ---------- takes & comments ----------
function takesBox(s, takes) {
  const d = document.createElement('div'); d.className = 'gtakes';
  if (!takes.length) { d.innerHTML = '<p class="note">Nadie compartió tomas de este tema todavía. Grabate en "Practicar" y tocá "Al grupo".</p>'; return d; }
  for (const t of takes) {
    const it = document.createElement('div'); it.className = 'gtake';
    const when = new Date(t.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
    it.innerHTML = `<div class="row"><b>${esc(t.author)}</b><span class="note">${when}</span><span class="spacer"></span></div>`;
    const r = it.firstChild;
    const play = btn('Escuchar', async () => {
      const u = await G.sb.storage.from('tomas').createSignedUrl(t.path, 3600);
      if (u.error) return toast('No pude abrir la toma.');
      const a = document.createElement('audio'); a.controls = true; a.src = u.data.signedUrl; a.style.width = '100%'; play.replaceWith(a); a.play().catch(() => {});
    });
    r.appendChild(play);
    if (t.user_id === G.uid) r.appendChild(btn('Borrar', async () => { if (!confirm('¿Borrar tu toma?')) return; await G.sb.storage.from('tomas').remove([t.path]); await G.sb.from('takes').delete().eq('id', t.id); refresh(); }));
    const cl = document.createElement('div'); cl.className = 'gcomments'; it.appendChild(cl);
    loadComments(t, cl);
    d.appendChild(it);
  }
  return d;
}
async function loadComments(t, box) {
  const r = await G.sb.from('comments').select('*').eq('take_id', t.id).order('created_at');
  box.innerHTML = '';
  for (const c of r.data || []) { const p = document.createElement('p'); p.innerHTML = `<b>${esc(c.author)}:</b> ${esc(c.body)}`; box.appendChild(p); }
  const f = document.createElement('form'); f.className = 'row';
  f.innerHTML = '<input class="gin" maxlength="1000" placeholder="Escribí un comentario" aria-label="Comentario"><button class="btn small">Enviar</button>';
  f.onsubmit = async (e) => {
    e.preventDefault(); const v = f.firstChild.value.trim(); if (!v) return;
    const ins = await G.sb.from('comments').insert({ group_id: t.group_id || G.group.id, take_id: t.id, author: G.me, body: v });
    if (ins.error) return toast('No pude guardar el comentario.');
    loadComments(t, box);
  };
  box.appendChild(f);
}
async function shareTake(mp3Blob, seconds) {
  if (!G.linked) throw new Error('sin tema');
  await client();
  const path = `${G.linked.group_id}/${G.linked.id}/${crypto.randomUUID ? crypto.randomUUID() : Date.now()}.mp3`;
  const up = await G.sb.storage.from('tomas').upload(path, mp3Blob, { contentType: 'audio/mpeg' });
  if (up.error) throw up.error;
  const ins = await G.sb.from('takes').insert({ group_id: G.linked.group_id, song_id: G.linked.id, author: G.me || 'Alguien', path, seconds });
  if (ins.error) throw ins.error;
  refresh();
}

// ---------- videos ----------
async function groupVideos() {
  if (!G.group || !enabled) return [];
  try { await client(); const r = await G.sb.from('videos').select('*').eq('group_id', G.group.id).order('created_at'); return r.data || []; } catch { return []; }
}
async function addGroupVideo(v) { await client(); const r = await G.sb.from('videos').insert({ ...v, group_id: G.group.id }); if (r.error) throw r.error; }
async function delGroupVideo(id) { await client(); await G.sb.from('videos').delete().eq('id', id); }

// ---------- boot ----------
const st = load(); if (st) { G.group = st.group; G.me = st.me; }
if (st?.me) $('gMe').value = st.me;
const m = location.hash.match(/unirme=([A-Za-z0-9]{4,10})/);
if (m) { $('gJoinCode').value = m[1].toUpperCase(); setTimeout(() => $('tab-group')?.click(), 50); }
render();
if (G.group && enabled) refresh();
window.EnsayoGroup = {
  enabled, inGroup: () => !!(enabled && G.group), linked: () => G.linked, unlink: () => { G.linked = null; },
  saveTone, shareTake, groupVideos, addGroupVideo, delGroupVideo, refresh,
  // sesión anónima para hablar con la función "separar"
  myName: () => G.me || '',
  token: async () => { if (!enabled) return null; const sb = await client(); const { data } = await sb.auth.getSession(); return data.session?.access_token || null; },
};
}
