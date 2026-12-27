// Ensayo · función "separar" (Supabase Edge Function).
// Saca la voz de una canción con Replicate. La clave de Replicate vive acá como secreto
// (REPLICATE_API_TOKEN) y nunca llega al sitio.
//
// La app hace:
//   POST  (multipart: audio, duracion)        -> sube el audio a Replicate y crea el trabajo -> { id, file, modelo }
//   POST  (multipart: audio, tipo=letra)      -> crea el trabajo de letra automática con la voz -> { id }
//   POST  (json: { reintentar: file })         -> crea el trabajo de nuevo con el modelo de respaldo
//   GET   ?uso=1                              -> cuántas canciones separó el grupo este mes -> { mes, tope }
//   GET   ?id=...                              -> estado del trabajo -> { status, voz, pista, error }
//   GET   ?descargar=https://replicate.delivery/...  -> baja un resultado (por si el navegador no puede directo)
// Topes para cuidar la plata (se pueden cambiar con secretos del mismo nombre):
//   canciones por persona: SEP_PERSONA_DIA (10) por día y SEP_PERSONA_MES (30) por mes
//   canciones de todo el grupo: SEP_GRUPO_DIA (40) por día y SEP_GRUPO_MES (30) por mes
//   letras automáticas de todo el grupo: SEP_LETRA_DIA (40) por día
// "Día" y "mes" son los del calendario de Buenos Aires.

const TOKEN = Deno.env.get("REPLICATE_API_TOKEN") ?? "";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const num = (k: string, d: number) => { const v = Number(Deno.env.get(k)); return Number.isFinite(v) && v > 0 ? v : d; };
const PERSONA_DIA = num("SEP_PERSONA_DIA", 10), PERSONA_MES = num("SEP_PERSONA_MES", 30);
const GRUPO_DIA = num("SEP_GRUPO_DIA", 40), GRUPO_MES = num("SEP_GRUPO_MES", 30);
const LETRA_DIA = num("SEP_LETRA_DIA", 40);
const MAX_BYTES = 30 * 1024 * 1024;

// Modelo principal (mejor calidad) y de respaldo.
const MODELOS: Record<string, { ref: string; input: Record<string, unknown> }> = {
  roformer: { ref: "cottom/bs-roformer", input: { mode: "vocals", output_format: "mp3" } },
  demucs: { ref: "ryan5453/demucs", input: { model: "htdemucs_ft", stem: "vocals", output_format: "mp3", mp3_bitrate: 320 } },
  // letra automática: escucha la voz ya separada
  letra: { ref: "openai/whisper", input: { language: "auto", condition_on_previous_text: false } },
};
const PRINCIPAL = "roformer", RESPALDO = "demucs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function rep(path: string, init: RequestInit = {}) {
  const r = await fetch("https://api.replicate.com/v1" + path, {
    ...init,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(init.headers ?? {}) },
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { detail: text.slice(0, 200) }; }
  if (!r.ok) throw new Error(`Replicate ${r.status}: ${data?.detail ?? data?.title ?? "error"}`);
  return data;
}

const versiones: Record<string, string> = {};
async function version(nombre: string) {
  if (!versiones[nombre]) {
    const m = await rep(`/models/${MODELOS[nombre].ref}`);
    const v = m?.latest_version?.id;
    if (!v) throw new Error(`no encontré la versión de ${MODELOS[nombre].ref}`);
    versiones[nombre] = v;
  }
  return versiones[nombre];
}

async function crear(nombre: string, fileUrl: string) {
  const p = await rep("/predictions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: await version(nombre), input: { audio: fileUrl, ...MODELOS[nombre].input } }),
  });
  return p.id as string;
}

// quién pide: el id de la sesión de Supabase si hay, si no la IP
function quien(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  try {
    const payload = JSON.parse(atob(auth.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (payload?.sub) return "u:" + payload.sub;
  } catch { /* sin sesión */ }
  return "ip:" + (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
}

async function db(path: string, init: RequestInit = {}) {
  return fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_SERVICE, Authorization: `Bearer ${SB_SERVICE}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}
// comienzo del día o del mes en Buenos Aires (UTC-3), en hora UTC
function desde(que: "dia" | "mes") {
  const ar = new Date(Date.now() - 3 * 3600 * 1000);
  const y = ar.getUTCFullYear(), m = ar.getUTCMonth(), d = que === "dia" ? ar.getUTCDate() : 1;
  return new Date(Date.UTC(y, m, d, 3, 0, 0)).toISOString();
}
async function contar(que: "dia" | "mes", filtro: string) {
  const r = await db(`sep_usos?select=id&created_at=gte.${encodeURIComponent(desde(que))}${filtro}`, { method: "HEAD", headers: { Prefer: "count=exact" } });
  const rango = r.headers.get("content-range") ?? "*/0";
  return Number(rango.split("/")[1] ?? 0);
}
const CANCIONES = "&modelo=in.(roformer,demucs)";
async function controlarCupo(q: string, letra = false) {
  if (!SB_SERVICE) return null;
  if (letra) {
    if (await contar("dia", "&modelo=eq.letra") >= LETRA_DIA) return "Por hoy se usaron todas las letras automáticas del grupo. Probá mañana o pegala a mano.";
    return null;
  }
  const yo = `&quien=eq.${encodeURIComponent(q)}`;
  const [pd, pm, gd, gm] = await Promise.all([contar("dia", CANCIONES + yo), contar("mes", CANCIONES + yo), contar("dia", CANCIONES), contar("mes", CANCIONES)]);
  if (pd >= PERSONA_DIA) return `Por hoy ya separaste ${PERSONA_DIA} canciones. Probá mañana o seguí con la versión rápida.`;
  if (pm >= PERSONA_MES) return `Este mes ya separaste ${PERSONA_MES} canciones. El mes que viene se renueva; mientras, podés seguir con la versión rápida.`;
  if (gd >= GRUPO_DIA) return "Por hoy se usaron todas las separaciones del grupo. Probá mañana o seguí con la versión rápida.";
  if (gm >= GRUPO_MES) return "Este mes se usaron todas las separaciones del grupo. El mes que viene se renueva; mientras, podés seguir con la versión rápida.";
  return null;
}
async function anotar(q: string, id: string, modelo: string, nombre = "") {
  if (!SB_SERVICE) return;
  const fila: Record<string, string> = { quien: q, prediccion: id, modelo };
  if (nombre) fila.nombre = nombre;
  const r = await db("sep_usos", { method: "POST", body: JSON.stringify(fila) }).catch(() => null);
  // si la tabla todavía no tiene la columna "nombre", anotamos sin el nombre
  if (r && !r.ok && nombre) await db("sep_usos", { method: "POST", body: JSON.stringify({ quien: q, prediccion: id, modelo }) }).catch(() => {});
}

// de la salida del modelo, cuál es la voz y cuál la pista
function pistas(out: any) {
  let urls: string[] = [];
  if (Array.isArray(out)) urls = out.filter((u) => typeof u === "string");
  else if (out && typeof out === "object") {
    if (typeof out.vocals === "string") {
      const pista = out.no_vocals ?? out.instrumental ?? out.accompaniment ?? null;
      return { voz: out.vocals, pista: typeof pista === "string" ? pista : null, seguro: true };
    }
    urls = Object.values(out).filter((u) => typeof u === "string") as string[];
  } else if (typeof out === "string") urls = [out];
  const nombre = (u: string) => decodeURIComponent(u.split("?")[0].split("/").pop() ?? "").toLowerCase();
  const esPista = (u: string) => /instrument|no_vocal|novocal|accomp|karaoke|other|music/.test(nombre(u));
  const pista = urls.find(esPista) ?? null;
  const porNombre = urls.find((u) => !esPista(u) && /vocal|voice|voz/.test(nombre(u))) ?? null;
  const voz = porNombre ?? urls.find((u) => u !== pista) ?? null;
  // si los nombres no dicen cuál es cuál, la app lo decide escuchando (la voz tiene más silencios)
  return { voz, pista: pista ?? urls.find((u) => u !== voz) ?? null, seguro: !!(porNombre && pista) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!TOKEN) return json({ error: "Falta la clave de Replicate en los secretos de Supabase (REPLICATE_API_TOKEN)." }, 500);
  const url = new URL(req.url);
  try {
    if (req.method === "GET" && url.searchParams.get("descargar")) {
      const u = new URL(url.searchParams.get("descargar")!);
      if (u.protocol !== "https:" || !(u.hostname === "replicate.delivery" || u.hostname.endsWith(".replicate.delivery"))) return json({ error: "dirección no permitida" }, 400);
      const r = await fetch(u.href);
      if (!r.ok || !r.body) return json({ error: `no se pudo bajar (${r.status})` }, 502);
      return new Response(r.body, { headers: { ...CORS, "Content-Type": r.headers.get("content-type") ?? "audio/mpeg" } });
    }
    if (req.method === "GET" && url.searchParams.get("uso")) {
      return json({ mes: SB_SERVICE ? await contar("mes", CANCIONES) : null, tope: GRUPO_MES });
    }
    if (req.method === "GET" && url.searchParams.get("id")) {
      const id = url.searchParams.get("id")!;
      if (!/^[a-z0-9]{10,40}$/i.test(id)) return json({ error: "id raro" }, 400);
      const p = await rep(`/predictions/${id}`);
      const res: any = { status: p.status, error: p.error ? String(p.error).slice(0, 300) : null };
      if (p.status === "succeeded") {
        if (Array.isArray(p.output?.segments)) {
          res.segmentos = p.output.segments
            .map((x: any) => ({ start: Math.round(Number(x.start) * 100) / 100, end: Math.round(Number(x.end) * 100) / 100, text: String(x.text ?? "").trim() }))
            .filter((x: any) => x.text);
          res.idioma = p.output.detected_language ?? null;
        } else Object.assign(res, pistas(p.output));
      }
      return json(res);
    }
    if (req.method === "POST") {
      const q = quien(req);
      const ctype = req.headers.get("content-type") ?? "";
      if (ctype.includes("application/json")) {
        // reintento con el modelo de respaldo, usando el mismo archivo ya subido
        const b = await req.json();
        const file = String(b?.reintentar ?? "");
        if (!file.startsWith("https://api.replicate.com/v1/files/")) return json({ error: "archivo raro" }, 400);
        // el reintento es la misma canción: no cuenta para el tope
        const id = await crear(RESPALDO, file); await anotar(q, id, "respaldo");
        return json({ id, file, modelo: RESPALDO });
      }
      const form = await req.formData();
      const audio = form.get("audio");
      if (!(audio instanceof File)) return json({ error: "Falta la canción." }, 400);
      if (audio.size > MAX_BYTES) return json({ error: "El archivo es muy grande (máximo 30 MB)." }, 413);
      const dur = Number(form.get("duracion") ?? 0);
      if (dur > 12 * 60) return json({ error: "La canción es muy larga: el máximo es 12 minutos." }, 413);
      const esLetra = String(form.get("tipo") ?? "") === "letra";
      const nombre = String(form.get("nombre") ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40);
      const cupo = await controlarCupo(q, esLetra); if (cupo) return json({ error: cupo, cupo: true }, 429);
      const up = new FormData();
      up.append("content", audio, audio.name || "cancion.mp3");
      const f = await rep("/files", { method: "POST", body: up });
      const file = f?.urls?.get;
      if (!file) throw new Error("Replicate no devolvió el archivo subido");
      if (esLetra) {
        const id = await crear("letra", file); await anotar(q, id, "letra", nombre);
        return json({ id, modelo: "letra" });
      }
      let modelo = PRINCIPAL, id: string;
      try { id = await crear(PRINCIPAL, file); }
      catch (e) { console.error("principal falló al crear:", e); modelo = RESPALDO; id = await crear(RESPALDO, file); }
      await anotar(q, id, modelo, nombre);
      const usadas = SB_SERVICE ? await contar("mes", CANCIONES) : null;
      return json({ id, file, modelo, quedan: usadas == null ? null : Math.max(0, GRUPO_MES - usadas), tope: GRUPO_MES });
    }
    return json({ error: "pedido no reconocido" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message ?? e).slice(0, 300) }, 502);
  }
});
