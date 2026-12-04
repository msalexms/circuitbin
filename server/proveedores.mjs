// Proveedores de IA, descubrimiento de modelos, clientes del AI SDK, razonamiento y mensajes de error.
import {createHash} from 'node:crypto';
import {APICallError, NoObjectGeneratedError, NoOutputGeneratedError} from 'ai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {createOpenAI} from '@ai-sdk/openai';
import {createAnthropic} from '@ai-sdk/anthropic';
import {createGoogle} from '@ai-sdk/google';

export const GO = 'https://opencode.ai/inference/go';
export const UA = 'circuitbin/1.0 (electronics inventory; ai-sdk)';
const ESPERA_MS = 150_000;
const APIS_GO = ['chat-completions', 'messages'];

export const ORDEN_PROVEEDORES = ['opencode', 'openai', 'anthropic', 'google', 'openrouter', 'compatible', 'codex-cli', 'claude-cli', 'gemini-cli'];
export const PROVEEDORES = {
  opencode: {
    id: 'opencode', nombre: 'OpenCode Go',
    requiereClave: true, requiereUrl: false, permiteManual: false, catalogoPublico: true, esCli: false, modeloDef: 'claude-haiku-5-5',
  },
  openai: {
    id: 'openai', nombre: 'OpenAI',
    requiereClave: true, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: false, modeloDef: 'gpt-6-luna',
  },
  anthropic: {
    id: 'anthropic', nombre: 'Anthropic',
    requiereClave: true, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: false, modeloDef: 'claude-haiku-5-5',
  },
  google: {
    id: 'google', nombre: 'Google Gemini',
    requiereClave: true, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: false, modeloDef: 'gemini-3.8-flash',
  },
  openrouter: {
    id: 'openrouter', nombre: 'OpenRouter',
    requiereClave: true, requiereUrl: false, permiteManual: true, catalogoPublico: true, esCli: false, modeloDef: 'google/gemini-3.8-flash',
  },
  compatible: {
    id: 'compatible', nombre: 'Local / OpenAI compatible',
    requiereClave: false, requiereUrl: true, permiteManual: true, catalogoPublico: false, esCli: false, modeloDef: null,
  },
  'codex-cli': {
    id: 'codex-cli', nombre: 'Codex CLI (ChatGPT)',
    requiereClave: false, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: true, modeloDef: 'gpt-6.2-sol',
  },
  'claude-cli': {
    id: 'claude-cli', nombre: 'Claude Code CLI',
    requiereClave: false, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: true, modeloDef: 'haiku',
  },
  'gemini-cli': {
    id: 'gemini-cli', nombre: 'Gemini CLI (Google)',
    requiereClave: false, requiereUrl: false, permiteManual: true, catalogoPublico: false, esCli: true, modeloDef: 'gemini-3.8-flash',
  },
};

export const esProveedor = (id) => Object.hasOwn(PROVEEDORES, String(id || ''));
export const infoProveedor = (id) => PROVEEDORES[esProveedor(id) ? id : 'opencode'];
export const nombreProveedor = (id) => infoProveedor(id).nombre;

const txt = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

// ---------- validación ----------
export function esClaveValida(provId, clave) {
  const s = String(clave ?? '');
  return provId === 'compatible' ? /^[\x21-\x7e]{1,500}$/.test(s) : /^[\x21-\x7e]{8,500}$/.test(s);
}
const ID_CLI_OK = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,159}$/;
export function esModeloValidoId(id) {
  return /^[\x21-\x7e]{1,160}$/.test(String(id ?? ''));
}
export function normalizarUrl(raw) {
  const s = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!s) throw new Error('Falta la dirección del servidor.');
  if (s.length > 500) throw new Error('La dirección es demasiado larga (máx. 500 caracteres).');
  let u;
  try { u = new URL(s); } catch { throw new Error('La dirección del servidor no es válida.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('La dirección debe empezar por http:// o https://');
  return u.toString().replace(/\/+$/, '');
}

// Saca el JSON de un texto aunque venga con ```json … ``` o texto alrededor; null si no hay.
export function extraerJson(texto) {
  const s = String(texto || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// ---------- catálogos base (respaldo si el proveedor no lista modelos o no hay clave todavía) ----------
const BASE_OPENAI = [
  {id: 'gpt-6-luna', nombre: 'GPT-6 Luna', descripcion: 'Rápido, económico y muy fiable con fotos y formato fijo.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6.1-terra', nombre: 'GPT-6.1 Terra', descripcion: 'Modelo general de OpenAI con buena lectura de placas y pines.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6.2-sol', nombre: 'GPT-6.2 Sol', descripcion: 'Modelo de uso diario de OpenAI: preciso y con buen precio.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6.2-astra', nombre: 'GPT-6.2 Astra', descripcion: 'El modelo más capaz de OpenAI, para placas complejas.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
];

const BASE_ANTHROPIC = [
  {id: 'claude-haiku-5-5', nombre: 'Claude Haiku 5.5', descripcion: 'Serie 5.5 rápida y económica; lee bien fotos y serigrafías.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-sonnet-5-5', nombre: 'Claude Sonnet 5.5', descripcion: 'Equilibrio entre precisión técnica y velocidad.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-opus-5-5', nombre: 'Claude Opus 5.5', descripcion: 'Máxima capacidad de análisis para placas complejas.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-fable-5-2', nombre: 'Claude Fable 5.2', descripcion: 'Modelo especializado de Anthropic de última generación.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-sonnet-4-6', nombre: 'Claude Sonnet 4.6', descripcion: 'Generación 4.6 equilibrada con visión.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-haiku-4-5', nombre: 'Claude Haiku 4.5', descripcion: 'Generación 4.5 ligera y económica.', vision: true, estructurada: true, razona: true, esfuerzos: []},
];

const BASE_GOOGLE = [
  {id: 'gemini-3.8-flash', nombre: 'Gemini 3.8 Flash', descripcion: 'Última generación Flash de Google, rápida y precisa con fotos.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-4-neon', nombre: 'Gemini 4 Neon', descripcion: 'Generación Gemini 4 equilibrada con visión y razonamiento.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-4-argon', nombre: 'Gemini 4 Argon', descripcion: 'Modelo avanzado de Gemini 4 para placas complejas.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-4-hydrogen', nombre: 'Gemini 4 Hydrogen', descripcion: 'Versión rápida y ligera de la generación Gemini 4.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-4-carbon', nombre: 'Gemini 4 Carbon', descripcion: 'El más reciente de la generación Gemini 4.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-3.6-flash', nombre: 'Gemini 3.6 Flash', descripcion: 'Flash de la generación anterior, rápido y económico.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
  {id: 'gemini-3.5-flash-lite', nombre: 'Gemini 3.5 Flash-Lite', descripcion: 'Versión ultraligera y muy económica de Gemini.', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high'], modoRazonar: 'nivel'},
];

// solo ordenan la lista (los que no existan en OpenRouter simplemente no aparecen)
const POPULARES_OPENROUTER = [
  'google/gemini-3.8-flash',
  'anthropic/claude-haiku-5.5',
  'openai/gpt-6-luna',
  'anthropic/claude-sonnet-5.5',
  'openai/gpt-6.1-terra',
  'google/gemini-4-neon',
];

const BASE_CODEX_CLI = [
  {id: 'gpt-6.2-sol', nombre: 'GPT-6.2 Sol (Codex)', descripcion: 'Modelo por defecto de Codex con tu suscripción ChatGPT.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6-luna', nombre: 'GPT-6 Luna (Codex)', descripcion: 'El más rápido y ligero de la serie 6.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6.1-terra', nombre: 'GPT-6.1 Terra (Codex)', descripcion: 'Rápido y bueno con la visión.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'gpt-6.2-astra', nombre: 'GPT-6.2 Astra (Codex)', descripcion: 'El más capaz, para placas difíciles (gasta más cupo).', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
];

const BASE_CLAUDE_CLI = [
  {id: 'haiku', nombre: 'Claude Haiku (último)', descripcion: 'Alias oficial de Claude Code: rápido y suficiente para la mayoría de fotos.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'sonnet', nombre: 'Claude Sonnet (último)', descripcion: 'Alias oficial equilibrado para fichas y placas complejas.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'opus', nombre: 'Claude Opus (último)', descripcion: 'Alias oficial superior para análisis difíciles.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-haiku-5-5', nombre: 'Claude Haiku 5.5', descripcion: 'Versión concreta 5.5 rápida y con visión.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
  {id: 'claude-sonnet-5-5', nombre: 'Claude Sonnet 5.5', descripcion: 'Versión concreta 5.5 equilibrada.', api: 'cli', vision: true, estructurada: true, razona: true, esfuerzos: ['low', 'medium', 'high']},
];

const BASE_GEMINI_CLI = [
  {id: 'gemini-3.8-flash', nombre: 'Gemini 3.8 Flash (CLI)', descripcion: 'Última generación Flash: rápida y buena lectura visual.', api: 'cli', vision: true, estructurada: true, razona: false, esfuerzos: []},
  {id: 'gemini-3.6-flash', nombre: 'Gemini 3.6 Flash (CLI)', descripcion: 'Flash anterior, por si tu cuenta aún no tiene la 3.8.', api: 'cli', vision: true, estructurada: true, razona: false, esfuerzos: []},
  {id: 'gemini-4-neon', nombre: 'Gemini 4 Neon (CLI)', descripcion: 'Generación Gemini 4 si tu plan ya tiene acceso.', api: 'cli', vision: true, estructurada: true, razona: false, esfuerzos: []},
  {id: 'gemini-4-argon', nombre: 'Gemini 4 Argon (CLI)', descripcion: 'Gemini 4 avanzado para placas más exigentes.', api: 'cli', vision: true, estructurada: true, razona: false, esfuerzos: []},
];

function normalizarEntrada(provId, base) {
  return {
    id: base.id,
    nombre: base.nombre || base.id,
    descripcion: txt(base.descripcion, 200),
    proveedor: provId,
    api: base.api || provId,
    base_url: base.base_url || null,
    vision: base.vision !== false,
    estructurada: base.estructurada !== false,
    precio: {entrada: base.precio?.entrada ?? null, salida: base.precio?.salida ?? null},
    razona: !!base.razona,
    esfuerzos: arr(base.esfuerzos).map(String),
    max_salida: Number(base.max_salida) || null,
    ...(base.modoRazonar ? {modoRazonar: base.modoRazonar} : {}),
  };
}

function inferirDescriptor(provId, id, {baseUrl = null, nombre = null, descripcion = ''} = {}) {
  const s = String(id || '');
  if (provId === 'openai') {
    const base = BASE_OPENAI.find((x) => x.id === s);
    if (base) return normalizarEntrada('openai', {...base, nombre: nombre || base.nombre});
    const razona = /^(o[134]|gpt-[5-9])/.test(s);
    const vision = !/^o[13]-mini$/i.test(s);
    return normalizarEntrada('openai', {id: s, nombre: nombre || s, descripcion, vision, estructurada: true, razona, esfuerzos: razona ? ['low', 'medium', 'high'] : []});
  }
  if (provId === 'anthropic') {
    const base = BASE_ANTHROPIC.find((x) => x.id === s);
    if (base) return normalizarEntrada('anthropic', {...base, nombre: nombre || base.nombre});
    const adaptativo = /^claude-(?:fable|.*-(?:4-[6-9]|[5-9](?:-\d+)?))/.test(s);
    const razona = adaptativo || /^claude-(?:3-7|4|sonnet-4|opus-4|haiku-4)/.test(s);
    return normalizarEntrada('anthropic', {id: s, nombre: nombre || s, descripcion, api: 'messages', vision: true, estructurada: true, razona, esfuerzos: adaptativo ? ['low', 'medium', 'high'] : []});
  }
  if (provId === 'google') {
    const base = BASE_GOOGLE.find((x) => x.id === s);
    if (base) return normalizarEntrada('google', {...base, nombre: nombre || base.nombre});
    const nivel = /^gemini-(?:[3-9]|\d{2,})/.test(s);
    const presupuesto = /^gemini-2\.5/.test(s);
    return normalizarEntrada('google', {
      id: s, nombre: nombre || s, descripcion, vision: true, estructurada: true,
      razona: nivel || presupuesto, esfuerzos: nivel ? ['low', 'medium', 'high'] : [],
      ...(nivel ? {modoRazonar: 'nivel'} : presupuesto ? {modoRazonar: 'presupuesto'} : {}),
    });
  }
  if (provId === 'openrouter') {
    return normalizarEntrada('openrouter', {
      id: s, nombre: nombre || s, descripcion, api: 'openai-compatible',
      base_url: 'https://openrouter.ai/api/v1', vision: true, estructurada: true, razona: false, esfuerzos: [],
    });
  }
  if (provId === 'codex-cli' || provId === 'claude-cli' || provId === 'gemini-cli') {
    const mapa = {'codex-cli': BASE_CODEX_CLI, 'claude-cli': BASE_CLAUDE_CLI, 'gemini-cli': BASE_GEMINI_CLI};
    const base = mapa[provId].find((x) => x.id === s);
    if (base) return normalizarEntrada(provId, {...base, nombre: nombre || base.nombre});
    const razona = provId === 'claude-cli' || (provId === 'codex-cli' && !/^gpt-4/.test(s));
    return normalizarEntrada(provId, {
      id: s, nombre: nombre || s, descripcion, api: 'cli',
      vision: true, estructurada: true, razona, esfuerzos: razona ? ['low', 'medium', 'high'] : [],
    });
  }
  return normalizarEntrada(provId, {
    id: s, nombre: nombre || s, descripcion, api: 'openai-compatible',
    base_url: baseUrl ? normalizarUrl(baseUrl) : null, vision: true, estructurada: true, razona: false, esfuerzos: [],
  });
}

// ---------- caché y lectura de catálogos ----------
const CACHE = new Map(); // `${provId}:${hash}` -> {t, lista}
const hashCred = (clave, baseUrl) => createHash('sha256').update(`${clave || ''}|${baseUrl || ''}`).digest('hex').slice(0, 16);

export function limpiarCacheModelos(provId = null) {
  if (!provId) { CACHE.clear(); return; }
  for (const k of CACHE.keys()) if (k.startsWith(`${provId}:`)) CACHE.delete(k);
}

async function pedirJson(url, headers = {}, timeoutMs = 15_000) {
  const r = await fetch(url, {headers: {'user-agent': UA, ...headers}, signal: AbortSignal.timeout(timeoutMs)});
  if (!r.ok) { const err = new Error(`HTTP ${r.status}`); err.status = r.status; throw err; }
  return r.json();
}

async function descubrirOpenCode(clave, baseUrl, forzar) {
  const base = (process.env.IA_BASE || GO).replace(/\/$/, '');
  const k = `opencode:${hashCred('', base)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 3600_000) return hit.lista;
  let j;
  try {
    j = await pedirJson(`${base}/v1/models`);
  } catch (e) {
    if (hit?.lista) return hit.lista;
    throw new Error(`No se pudo leer el catálogo de modelos de OpenCode Go (${e.message})`);
  }
  const lista = arr(j.data).map((m) => {
    const api = APIS_GO.find((ap) => m.api?.[ap]?.base_url);
    const vision = arr(m.modalities?.input).includes('image/jpeg');
    // fuera: los gratuitos (solo funcionan dentro de OpenCode) y los «contributor» (entrenan con lo que les mandas)
    if (!api || m.type !== 'chat' || /free|contributor/.test(m.id)) return null;
    return normalizarEntrada('opencode', {
      id: m.id, nombre: m.name || m.id, descripcion: m.description, api,
      base_url: String(m.api[api].base_url).replace(GO, base),
      vision, estructurada: m.capabilities?.structured_output === true,
      precio: {entrada: m.cost?.text?.input?.price ?? null, salida: m.cost?.text?.output?.price ?? null},
      razona: m.capabilities?.reasoning?.supported === true,
      esfuerzos: m.capabilities?.reasoning?.effort,
      max_salida: m.limit?.output,
    });
  }).filter(Boolean).sort((a, b) => (b.vision + b.estructurada) - (a.vision + a.estructurada)
    || (a.precio.entrada ?? 99) - (b.precio.entrada ?? 99) || a.nombre.localeCompare(b.nombre));
  CACHE.set(k, {t: Date.now(), lista});
  return lista;
}

async function descubrirOpenAI(clave, baseUrl, forzar) {
  const base = (baseUrl || process.env.IA_OPENAI_BASE || 'https://api.openai.com/v1').replace(/\/$/, '');
  const k = `openai:${hashCred(clave, base)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 3600_000) return hit.lista;
  const fallback = BASE_OPENAI.map((x) => normalizarEntrada('openai', x));
  if (!clave) return fallback;
  try {
    const j = await pedirJson(`${base}/models`, {authorization: `Bearer ${clave}`});
    const ordenCurado = new Map(BASE_OPENAI.map((x, i) => [x.id, i]));
    const filtrados = arr(j.data)
      .filter((m) => /^(gpt-|o1|o3|o4|chatgpt-)/.test(m.id) && !/(audio|realtime|tts|transcribe|search|image|embedding|instruct|codex|^ft:|whisper|dall-e)/i.test(m.id))
      .map((m) => ({...inferirDescriptor('openai', m.id), _created: Number(m.created) || 0, _ord: ordenCurado.get(m.id) ?? 999}));
    const lista = filtrados.length
      ? filtrados.sort((a, b) => a._ord - b._ord || b._created - a._created || a.id.localeCompare(b.id)).map(({_created, _ord, ...m}) => m)
      : fallback;
    CACHE.set(k, {t: Date.now(), lista});
    return lista;
  } catch (e) {
    if ((e.status === 401 || e.status === 403) && forzar) throw new Error('OpenAI rechaza la clave (o no da acceso a ese modelo). Revísala en la configuración.');
    return hit?.lista || fallback;
  }
}

async function descubrirAnthropic(clave, baseUrl, forzar) {
  const base = (baseUrl || process.env.IA_ANTHROPIC_BASE || 'https://api.anthropic.com/v1').replace(/\/$/, '');
  const k = `anthropic:${hashCred(clave, base)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 3600_000) return hit.lista;
  const fallback = BASE_ANTHROPIC.map((x) => normalizarEntrada('anthropic', {...x, api: 'messages'}));
  if (!clave) return fallback;
  try {
    const j = await pedirJson(`${base}/models?limit=100`, {'x-api-key': clave, 'anthropic-version': '2023-06-01'});
    const ordenCurado = new Map(BASE_ANTHROPIC.map((x, i) => [x.id, i]));
    const filtrados = arr(j.data).filter((m) => m.id).map((m) => ({
      ...inferirDescriptor('anthropic', m.id, {nombre: m.display_name || m.id}),
      _ord: ordenCurado.get(m.id) ?? 999,
      _fecha: String(m.created_at || ''),
    }));
    const lista = filtrados.length
      ? filtrados.sort((a, b) => a._ord - b._ord || b._fecha.localeCompare(a._fecha) || a.id.localeCompare(b.id)).map(({_ord, _fecha, ...m}) => m)
      : fallback;
    CACHE.set(k, {t: Date.now(), lista});
    return lista;
  } catch (e) {
    if ((e.status === 401 || e.status === 403) && forzar) throw new Error('Anthropic rechaza la clave (o no da acceso a ese modelo). Revísala en la configuración.');
    return hit?.lista || fallback;
  }
}

async function descubrirGoogle(clave, baseUrl, forzar) {
  const base = (baseUrl || process.env.IA_GOOGLE_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
  const k = `google:${hashCred(clave, base)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 3600_000) return hit.lista;
  const fallback = BASE_GOOGLE.map((x) => normalizarEntrada('google', x));
  if (!clave) return fallback;
  try {
    const j = await pedirJson(`${base}/models?pageSize=100`, {'x-goog-api-key': clave});
    const ordenCurado = new Map(BASE_GOOGLE.map((x, i) => [x.id, i]));
    const filtrados = arr(j.models).filter((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      return arr(m.supportedGenerationMethods).includes('generateContent')
        && /^gemini-/.test(id)
        && !/(embedding|imagen|veo|tts|live|audio|robotics|computer-use|aqa|decision|transcribe|nano-banana)/i.test(id);
    }).map((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      const d = inferirDescriptor('google', id, {nombre: m.displayName || id, descripcion: m.description || ''});
      if (Number(m.outputTokenLimit) > 0) d.max_salida = Number(m.outputTokenLimit);
      return {...d, _ord: ordenCurado.get(id) ?? 999};
    });
    const lista = filtrados.length
      ? filtrados.sort((a, b) => a._ord - b._ord || a.nombre.localeCompare(b.nombre)).map(({_ord, ...m}) => m)
      : fallback;
    CACHE.set(k, {t: Date.now(), lista});
    return lista;
  } catch (e) {
    if ((e.status === 401 || e.status === 403) && forzar) throw new Error('Google Gemini rechaza la clave (o no da acceso a ese modelo). Revísala en la configuración.');
    return hit?.lista || fallback;
  }
}

async function descubrirOpenRouter(clave, baseUrl, forzar) {
  const base = (process.env.IA_OPENROUTER_BASE || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
  const k = `openrouter:${hashCred('', base)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 3600_000) return hit.lista;
  let j;
  try {
    j = await pedirJson(`${base}/models`);
  } catch (e) {
    if (hit?.lista) return hit.lista;
    throw new Error(`No se pudo leer el catálogo de modelos de OpenRouter (${e.message})`);
  }
  const pop = new Map(POPULARES_OPENROUTER.map((id, i) => [id, i]));
  const precioDe = (v) => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : null;
  };
  const lista = arr(j.data).map((m) => {
    const outMods = arr(m.architecture?.output_modalities);
    const mod = String(m.architecture?.modality || '');
    if (outMods.length ? !outMods.includes('text') : !/->\s*text\b/i.test(mod)) return null;
    const inMods = arr(m.architecture?.input_modalities);
    const params = new Set(arr(m.supported_parameters).map(String));
    const vision = inMods.includes('image') || /\bimage\b/i.test(mod);
    const estructurada = params.has('structured_outputs') || params.has('response_format');
    const razona = params.has('reasoning') || params.has('include_reasoning');
    return normalizarEntrada('openrouter', {
      id: m.id, nombre: m.name || m.id, descripcion: m.description || '',
      api: 'openai-compatible', base_url: base, vision, estructurada,
      precio: {entrada: precioDe(m.pricing?.prompt), salida: precioDe(m.pricing?.completion)},
      razona, esfuerzos: razona ? ['low', 'medium', 'high'] : [],
      max_salida: Number(m.top_provider?.max_completion_tokens) || null,
    });
  }).filter(Boolean).sort((a, b) => {
    const pa = pop.get(a.id) ?? 999, pb = pop.get(b.id) ?? 999;
    if (pa !== pb) return pa - pb;
    return (b.vision + b.estructurada) - (a.vision + a.estructurada)
      || (a.precio.entrada ?? 9999) - (b.precio.entrada ?? 9999)
      || a.nombre.localeCompare(b.nombre);
  });
  CACHE.set(k, {t: Date.now(), lista});
  return lista;
}

async function descubrirCompatible(clave, baseUrl, forzar) {
  if (!baseUrl) return [];
  const url = normalizarUrl(baseUrl);
  const k = `compatible:${hashCred(clave, url)}`;
  const hit = CACHE.get(k);
  if (!forzar && hit && Date.now() - hit.t < 300_000) return hit.lista;
  let j;
  try {
    j = await pedirJson(`${url}/models`, clave ? {authorization: `Bearer ${clave}`} : {}, 10_000);
  } catch (e) {
    if (hit?.lista && !forzar) return hit.lista;
    if (e.status === 401 || e.status === 403) throw new Error('Local / OpenAI compatible rechaza la clave (o no da acceso a ese modelo). Revísala en la configuración.');
    const msg = /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/i.test(e.message) ? 'No se pudo conectar con el servidor' : e.message;
    throw new Error(`No se pudo leer el catálogo de modelos de Local / OpenAI compatible (${msg})`);
  }
  const crudos = arr(j.data?.length ? j.data : j.models);
  const lista = crudos.map((m) => {
    const id = typeof m === 'string' ? m : (m?.id || m?.name || m?.model);
    if (!id) return null;
    return normalizarEntrada('compatible', {
      id: String(id), nombre: String(m?.name || id), descripcion: m?.description || '',
      api: 'openai-compatible', base_url: url, vision: true, estructurada: true,
      precio: {entrada: null, salida: null}, razona: false, esfuerzos: [],
      max_salida: Number(m?.max_tokens || m?.context_length) || null,
    });
  }).filter(Boolean).sort((a, b) => a.nombre.localeCompare(b.nombre));
  CACHE.set(k, {t: Date.now(), lista});
  return lista;
}

const DESCUBRIR = {
  opencode: descubrirOpenCode,
  openai: descubrirOpenAI,
  anthropic: descubrirAnthropic,
  google: descubrirGoogle,
  openrouter: descubrirOpenRouter,
  compatible: descubrirCompatible,
  'codex-cli': async () => BASE_CODEX_CLI.map((x) => normalizarEntrada('codex-cli', x)),
  'claude-cli': async () => BASE_CLAUDE_CLI.map((x) => normalizarEntrada('claude-cli', x)),
  'gemini-cli': async () => BASE_GEMINI_CLI.map((x) => normalizarEntrada('gemini-cli', x)),
};

export async function listarModelos(provId, {clave = '', baseUrl = null, forzar = false} = {}) {
  const fn = DESCUBRIR[provId];
  if (!fn) throw new Error('Ese proveedor de IA no existe.');
  return fn(clave, baseUrl, forzar);
}

export async function resolverModelo(provId, modeloId, {clave = '', baseUrl = null, forzar = false} = {}) {
  const id = String(modeloId || '').trim();
  if (!id) return null;
  if (provId === 'opencode') {
    const lista = await listarModelos(provId, {clave, baseUrl, forzar});
    return lista.find((x) => x.id === id) || null;
  }
  try {
    const lista = await listarModelos(provId, {clave, baseUrl, forzar});
    const encontrado = lista.find((x) => x.id === id);
    if (encontrado) return encontrado;
  } catch {}
  if (!esModeloValidoId(id)) return null;
  // los CLI reciben el id como argumento de un proceso (en Windows, a través de cmd.exe): solo caracteres inocuos
  if (infoProveedor(provId).esCli && !ID_CLI_OK.test(id)) return null;
  return inferirDescriptor(provId, id, {baseUrl});
}

export function elegirModeloDefecto(provId, lista = []) {
  const def = infoProveedor(provId).modeloDef;
  if (def && (!lista.length || lista.some((m) => m.id === def))) return def;
  return lista.find((m) => m.vision && m.estructurada)?.id || lista[0]?.id || def || '';
}

// ---------- cliente del AI SDK ----------
export function crearModeloSDK(m, {clave = '', baseUrl = null, sesion = 'circuitbin'} = {}) {
  const fetchUA = (url, init = {}) => {
    const h = new Headers(init.headers);
    h.set('user-agent', UA);
    return fetch(url, {...init, headers: h});
  };
  const prov = m.proveedor || 'opencode';
  if (prov === 'opencode') {
    const fetchGo = (url, init = {}) => {
      const h = new Headers(init.headers);
      h.set('user-agent', UA);
      h.set('x-opencode-session', sesion);
      if (m.api === 'messages') h.set('authorization', `Bearer ${clave}`); // además del x-api-key de Anthropic
      return fetch(url, {...init, headers: h});
    };
    if (m.api === 'chat-completions')
      return createOpenAICompatible({name: 'opencode-go', baseURL: m.base_url, apiKey: clave, supportsStructuredOutputs: m.estructurada, fetch: fetchGo})(m.id);
    return createAnthropic({baseURL: m.base_url, apiKey: clave, fetch: fetchGo})(m.id);
  }
  if (prov === 'openai') {
    const url = baseUrl || process.env.IA_OPENAI_BASE || undefined;
    return createOpenAI({apiKey: clave, ...(url ? {baseURL: url.replace(/\/$/, '')} : {}), fetch: fetchUA})(m.id);
  }
  if (prov === 'anthropic') {
    const url = baseUrl || process.env.IA_ANTHROPIC_BASE || undefined;
    return createAnthropic({apiKey: clave, ...(url ? {baseURL: url.replace(/\/$/, '')} : {}), fetch: fetchUA})(m.id);
  }
  if (prov === 'google') {
    const url = baseUrl || process.env.IA_GOOGLE_BASE || undefined;
    return createGoogle({apiKey: clave, ...(url ? {baseURL: url.replace(/\/$/, '')} : {}), fetch: fetchUA})(m.id);
  }
  if (prov === 'openrouter') {
    const url = (baseUrl || process.env.IA_OPENROUTER_BASE || 'https://openrouter.ai/api/v1').replace(/\/$/, '');
    return createOpenAICompatible({
      name: 'openrouter', baseURL: url, apiKey: clave, supportsStructuredOutputs: m.estructurada,
      headers: {'HTTP-Referer': 'https://github.com/msalexms/circuitbin', 'X-Title': 'CircuitBin'},
      fetch: fetchUA,
    })(m.id);
  }
  const url = normalizarUrl(baseUrl || m.base_url);
  return createOpenAICompatible({
    name: 'compatible', baseURL: url, ...(clave ? {apiKey: clave} : {}),
    supportsStructuredOutputs: m.estructurada, fetch: fetchUA,
  })(m.id);
}

// ---------- razonamiento, pruebas y errores ----------
const PRESUPUESTO_CLAUDE = {medio: 4000, mucho: 16000};
const PRESUPUESTO_GOOGLE = {medio: 4096, mucho: 16384};
const ESPERA = {poco: ESPERA_MS, medio: 240_000, mucho: 360_000};

export function esfuerzoPara(m, nivel) {
  const l = arr(m?.esfuerzos);
  if (!m?.razona || !l.length) return null;
  if (nivel === 'mucho') return l[l.length - 1];
  if (nivel === 'medio') return l.includes('medium') ? 'medium' : l[Math.floor((l.length - 1) / 2)];
  return l[0];
}

export function opcionesLlamada(m, nivel = 'poco', {sinRazonar = false} = {}) {
  const prov = m.proveedor || 'opencode';
  const razona = !!m.razona && !sinRazonar;
  const tope = !razona ? 6000 : {poco: 24000, medio: 32000, mucho: 64000}[nivel];
  const espera = prov === 'compatible' ? Math.max(240_000, ESPERA[nivel] || ESPERA_MS) : (ESPERA[nivel] || ESPERA_MS);
  const o = {
    maxOutputTokens: m.max_salida ? Math.min(tope, m.max_salida) : tope,
    abortSignal: AbortSignal.timeout(espera),
  };
  if (!razona) return o;
  const esfuerzo = esfuerzoPara(m, nivel);
  if (prov === 'opencode') {
    if (m.api === 'chat-completions' && esfuerzo) o.providerOptions = {openaiCompatible: {reasoningEffort: esfuerzo}};
    if (m.api === 'messages' && PRESUPUESTO_CLAUDE[nivel])
      o.providerOptions = {anthropic: esfuerzo ? {thinking: {type: 'adaptive'}, effort: esfuerzo}
        : {thinking: {type: 'enabled', budgetTokens: Math.min(PRESUPUESTO_CLAUDE[nivel], Math.floor(o.maxOutputTokens / 2))}}};
  } else if (prov === 'openai' && esfuerzo) {
    o.providerOptions = {openai: {reasoningEffort: esfuerzo}};
  } else if (prov === 'anthropic' && PRESUPUESTO_CLAUDE[nivel]) {
    o.providerOptions = {anthropic: esfuerzo ? {thinking: {type: 'adaptive'}, effort: esfuerzo}
      : {thinking: {type: 'enabled', budgetTokens: Math.min(PRESUPUESTO_CLAUDE[nivel], Math.floor(o.maxOutputTokens / 2))}}};
  } else if (prov === 'google') {
    if (m.modoRazonar === 'nivel' && esfuerzo) o.providerOptions = {google: {thinkingConfig: {thinkingLevel: esfuerzo}}};
    else if (m.modoRazonar === 'presupuesto') {
      const budget = nivel === 'poco' ? (String(m.id).includes('pro') ? 1024 : 0) : PRESUPUESTO_GOOGLE[nivel];
      o.providerOptions = {google: {thinkingConfig: {thinkingBudget: budget}}};
    }
  } else if (prov === 'openrouter' && esfuerzo) {
    o.providerOptions = {openaiCompatible: {reasoningEffort: esfuerzo}};
  }
  return o;
}

export function opcionesPrueba(m) {
  const prov = m.proveedor || 'opencode';
  const o = {
    maxOutputTokens: m.razona ? 512 : 200,
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(prov === 'compatible' ? 90_000 : 60_000),
  };
  if (m.razona) {
    const esfuerzo = esfuerzoPara(m, 'poco');
    if (prov === 'opencode' && m.api === 'chat-completions' && esfuerzo) o.providerOptions = {openaiCompatible: {reasoningEffort: esfuerzo}};
    else if (prov === 'openai' && esfuerzo) o.providerOptions = {openai: {reasoningEffort: esfuerzo}};
    else if (prov === 'google') {
      if (m.modoRazonar === 'nivel' && esfuerzo) o.providerOptions = {google: {thinkingConfig: {thinkingLevel: esfuerzo}}};
      else if (m.modoRazonar === 'presupuesto') o.providerOptions = {google: {thinkingConfig: {thinkingBudget: String(m.id).includes('pro') ? 128 : 0}}};
    }
  }
  return o;
}

// Un 400/422 solo se reintenta de otra forma si el proveedor dice que lo que rechaza es eso (el razonamiento o la salida
// con esquema); si no explica nada (cuerpo vacío, típico de algunos servidores locales) también se prueba. Cualquier otro
// 400 (foto no válida, petición demasiado grande…) se muestra tal cual sin gastar otra llamada.
const errorApi = (e) => {
  const x = e?.lastError ?? e;
  return APICallError.isInstance(x) ? x : null;
};
const rechazoPor = (x, codigos, patron) => {
  if (!x || !codigos.includes(x.statusCode)) return false;
  const cuerpo = String(x.responseBody || '').trim();
  return !cuerpo || patron.test(`${cuerpo} ${x.message || ''}`);
};
const SOBRE_PENSAR = /reason|think|effort|budget/i;
const SOBRE_FORMATO = /response_?format|json_?schema|structured|response_?schema|response_?mime|output_?format|\bschema\b|\bformat\b/i;
export const rechazaPensar = (e, opts) => !!opts?.providerOptions && rechazoPor(errorApi(e), [400], SOBRE_PENSAR);
export const rechazaEstructurada = (e, m) => !!m?.estructurada && rechazoPor(errorApi(e), [400, 422], SOBRE_FORMATO);

export function explicarError(e, provId = 'opencode') {
  const prov = nombreProveedor(provId);
  if (e?.lastError) e = e.lastError;
  if (NoObjectGeneratedError.isInstance(e) || e?.name === 'SinFormato')
    return 'El modelo no devolvió una respuesta con el formato correcto (2 intentos). Prueba otra vez u otro modelo.';
  if (e?.name === 'SinRespuesta' || NoOutputGeneratedError.isInstance(e)) return e.fin === 'length'
    ? 'El modelo se quedó sin espacio pensando y no llegó a escribir la respuesta (2 intentos). Prueba otra vez o elige otro modelo en Ajustes → IA.'
    : 'El modelo terminó sin dar ninguna respuesta (2 intentos). Prueba otra vez o elige otro modelo en Ajustes → IA.';
  if (APICallError.isInstance(e)) {
    if (e.statusCode === 401 || e.statusCode === 403) return `${prov} rechaza la clave (o no da acceso a ese modelo). Revísala en la configuración.`;
    if (e.statusCode === 429) return `Has llegado al límite de uso de ${prov} por ahora. Prueba más tarde.`;
    if (e.statusCode === 400) return `${prov} no acepta la petición para este modelo: ${txt(e.responseBody || e.message, 200)}`;
    return `${prov} respondió ${e.statusCode ?? 'con un error'}: ${txt(e.message, 200)}`;
  }
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'El modelo ha tardado demasiado.';
  const causa = e?.cause?.code || e?.code || '';
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ECONNRESET/i.test(`${causa} ${e?.message || ''}`) || /fetch failed/i.test(e?.message || ''))
    return 'No se pudo conectar con el servidor de IA. Comprueba la dirección y que esté en marcha.';
  return txt(e?.message || String(e), 300);
}
