// Ejecución de los CLI locales de suscripción (Codex, Claude Code y Gemini) sin tocar el directorio del proyecto.
import {spawn} from 'node:child_process';
import {existsSync, statSync} from 'node:fs';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {z} from 'zod';
import {esfuerzoPara, extraerJson} from './proveedores.mjs';

const TOPE_SALIDA = 2 * 1024 * 1024;
const ESPERA = {poco: 120_000, medio: 240_000, mucho: 360_000};
const WIN = process.platform === 'win32';
const EXTS_IMAGEN = {'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif'};

export const CLIS = {
  'codex-cli': {
    id: 'codex-cli',
    bin: 'codex',
    envBin: 'IA_CODEX_BIN',
    nombre: 'Codex CLI',
    paquete: '@openai/codex',
    login: 'codex login',
  },
  'claude-cli': {
    id: 'claude-cli',
    bin: 'claude',
    envBin: 'IA_CLAUDE_BIN',
    nombre: 'Claude Code',
    paquete: '@anthropic-ai/claude-code',
    login: 'claude auth login',
  },
  'gemini-cli': {
    id: 'gemini-cli',
    bin: 'gemini',
    envBin: 'IA_GEMINI_BIN',
    nombre: 'Gemini CLI',
    paquete: '@google/gemini-cli',
    login: 'gemini',
  },
};

const CACHE_CLI = new Map();

function esArchivo(ruta) {
  try { return existsSync(ruta) && statSync(ruta).isFile(); } catch { return false; }
}

function directoriosBusqueda() {
  const dePath = String(process.env.PATH || '').split(delimiter).filter(Boolean);
  const extras = WIN
    ? [join(homedir(), '.local', 'bin'), ...(process.env.APPDATA ? [join(process.env.APPDATA, 'npm')] : [])]
    : [join(homedir(), '.local', 'bin'), join(homedir(), '.npm-global', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  return [...new Set([...dePath, ...extras])];
}

function buscarEnDirectorios(nombre) {
  const exts = WIN ? [`${nombre}.exe`, `${nombre}.cmd`, `${nombre}.bat`, nombre] : [nombre];
  for (const dir of directoriosBusqueda()) {
    for (const candidato of exts) {
      const ruta = join(dir, candidato);
      if (esArchivo(ruta)) return ruta;
    }
  }
  return null;
}

function buscarBinario(spec) {
  const override = String(process.env[spec.envBin] || '').trim();
  if (override) {
    if (esArchivo(override)) return resolve(override);
    if (!override.includes('/') && !override.includes('\\')) return buscarEnDirectorios(override);
    return null;
  }
  return buscarEnDirectorios(spec.bin);
}

// Quita CLAUDECODE para que Claude Code arranque desde un proceso lanzado dentro de otra sesión; nunca usa --bare.
function envLimpio(extra = {}) {
  const env = {...process.env, ...extra};
  delete env.CLAUDECODE;
  return env;
}

function citarCmdWin(arg) {
  return `"${String(arg).replace(/"/g, '\\"')}"`;
}

function comandoSpawn(bin, args) {
  if (/\.(mjs|js)$/i.test(bin)) return {cmd: process.execPath, args: [bin, ...args], opts: {}};
  if (WIN && /\.(cmd|bat)$/i.test(bin)) {
    // cmd.exe no tiene un escape fiable para « " » ni para «%»: se rechazan antes que arriesgar una inyección de órdenes
    if (args.some((a) => /["%\r\n]/.test(String(a)))) throw new Error('Argumento no admitido para lanzar el CLI.');
    const linea = [bin, ...args].map(citarCmdWin).join(' ');
    return {
      cmd: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${linea}"`],
      opts: {windowsVerbatimArguments: true},
    };
  }
  return {cmd: bin, args, opts: {}};
}

function ejecutarProceso({bin, args = [], stdin = '', cwd = tmpdir(), timeoutMs = 120_000, env = {}}) {
  return new Promise((res) => {
    const {cmd, args: cmdArgs, opts} = comandoSpawn(bin, args);
    const hijo = spawn(cmd, cmdArgs, {
      cwd,
      env: envLimpio(env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...opts,
    });
    let stdout = '', stderr = '', terminado = false, timedOut = false, matarTimer = null;
    const limite = setTimeout(() => {
      timedOut = true;
      if (!terminado) hijo.kill();
      matarTimer = setTimeout(() => { if (!terminado) hijo.kill('SIGKILL'); }, 2000);
    }, timeoutMs);
    const recoger = (actual, trozo) => (actual.length >= TOPE_SALIDA ? actual : actual + trozo.toString('utf8').slice(0, TOPE_SALIDA - actual.length));
    hijo.stdout?.on('data', (d) => { stdout = recoger(stdout, d); });
    hijo.stderr?.on('data', (d) => { stderr = recoger(stderr, d); });
    hijo.on('error', (err) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(limite);
      if (matarTimer) clearTimeout(matarTimer);
      res({code: -1, stdout, stderr: stderr || err.message, timedOut, error: err});
    });
    hijo.on('close', (code) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(limite);
      if (matarTimer) clearTimeout(matarTimer);
      res({code: code ?? -1, stdout, stderr, timedOut});
    });
    hijo.stdin?.on('error', () => {});
    if (stdin) hijo.stdin?.write(stdin);
    hijo.stdin?.end();
  });
}

export async function detectarCli(provId, {forzar = false} = {}) {
  const spec = CLIS[provId];
  if (!spec) return {instalado: false, comando: null, version: null};
  const override = String(process.env[spec.envBin] || '').trim();
  const hit = CACHE_CLI.get(provId);
  if (!forzar && hit && hit.override === override && Date.now() - hit.t < 60_000) return hit.estado;
  const bin = buscarBinario(spec);
  let estado = {instalado: false, comando: null, version: null};
  if (bin) {
    const r = await ejecutarProceso({bin, args: ['--version'], timeoutMs: 6000});
    if (r.code === 0) {
      const linea = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
      estado = {instalado: true, comando: bin, version: linea ? linea.slice(0, 80) : null};
    }
  }
  CACHE_CLI.set(provId, {t: Date.now(), override, estado});
  return estado;
}

export async function estadoClis({forzar = false} = {}) {
  const pares = await Promise.all(Object.keys(CLIS).map(async (id) => [id, await detectarCli(id, {forzar})]));
  return Object.fromEntries(pares);
}

// ---------- preparación de entrada y esquemas ----------
function normalizarImagen(raw, mediaPorDefecto = 'image/jpeg') {
  if (typeof raw === 'string') {
    const m = raw.match(/^data:([^;]+);base64,(.+)$/s);
    if (m) {
      const mediaType = m[1].trim() || mediaPorDefecto;
      return {base64: m[2], mediaType, buffer: Buffer.from(m[2], 'base64'), ext: EXTS_IMAGEN[mediaType] || 'jpg'};
    }
    return {base64: raw, mediaType: mediaPorDefecto, buffer: Buffer.from(raw, 'base64'), ext: EXTS_IMAGEN[mediaPorDefecto] || 'jpg'};
  }
  if (Buffer.isBuffer(raw) || ArrayBuffer.isView(raw)) {
    const buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    return {base64: buffer.toString('base64'), mediaType: mediaPorDefecto, buffer, ext: EXTS_IMAGEN[mediaPorDefecto] || 'jpg'};
  }
  return null;
}

function imagenDeParte(part) {
  if (!part || typeof part !== 'object') return null;
  if (part.type === 'file' && part.data?.type === 'data') return normalizarImagen(part.data.data, part.mediaType || 'image/jpeg');
  if (part.type === 'image') return normalizarImagen(part.image, part.mediaType || part.mimeType || 'image/jpeg');
  return null;
}

function cerrarObjetos(nodo) {
  if (!nodo || typeof nodo !== 'object') return nodo;
  if (Array.isArray(nodo)) return nodo.map(cerrarObjetos);
  /** @type {Record<string, any>} */
  const out = {...nodo};
  if ((out.type === 'object' || out.properties) && !('additionalProperties' in out)) out.additionalProperties = false;
  if (out.properties) {
    /** @type {Record<string, any>} */
    const props = {};
    for (const [k, v] of Object.entries(out.properties)) props[k] = cerrarObjetos(v);
    out.properties = props;
  }
  if (out.items) out.items = cerrarObjetos(out.items);
  if (Array.isArray(out.anyOf)) out.anyOf = out.anyOf.map(cerrarObjetos);
  if (Array.isArray(out.oneOf)) out.oneOf = out.oneOf.map(cerrarObjetos);
  if (Array.isArray(out.allOf)) out.allOf = out.allOf.map(cerrarObjetos);
  if (out.$defs) {
    /** @type {Record<string, any>} */
    const defs = {};
    for (const [k, v] of Object.entries(out.$defs)) defs[k] = cerrarObjetos(v);
    out.$defs = defs;
  }
  return out;
}

function esquemaJsonDe(schema) {
  if (!schema) return null;
  try { return z.toJSONSchema(schema); } catch { return null; }
}

function desempaquetarMensajes(system, messages = [], schema = null) {
  /** @type {{base64: string, mediaType: string, buffer: Buffer, ext: string}[]} */
  const imagenes = [];
  /** @type {string[]} */
  const bloques = [];
  if (system) bloques.push(String(system).trim());

  const variosTurnos = messages.length > 1;
  for (const msg of messages) {
    const rol = msg.role === 'assistant' ? 'Respuesta anterior del asistente' : 'Mensaje del usuario';
    if (typeof msg.content === 'string') {
      bloques.push(variosTurnos ? `[${rol}]\n${msg.content}` : msg.content);
      continue;
    }
    if (!Array.isArray(msg.content)) continue;
    /** @type {string[]} */
    const textos = [];
    for (const parte of msg.content) {
      if (parte?.type === 'text' && parte.text) {
        textos.push(parte.text);
      } else {
        const img = imagenDeParte(parte);
        if (img) {
          imagenes.push(img);
          textos.push(`[Imagen ${imagenes.length} adjunta]`);
        }
      }
    }
    const unido = textos.join('\n').trim();
    if (unido) bloques.push(variosTurnos ? `[${rol}]\n${unido}` : unido);
  }

  const schemaObj = esquemaJsonDe(schema);
  if (schemaObj) {
    bloques.push(`Responde SOLO con un objeto JSON válido, sin texto alrededor ni bloques \`\`\`.
Tiene que cumplir este esquema JSON:
${JSON.stringify(schemaObj)}`);
  }
  return {promptText: bloques.filter(Boolean).join('\n\n'), imagenes, schemaObj};
}

// ---------- errores de CLI ----------
function textoError(r, extra = '') {
  return String(extra || r?.stderr || r?.stdout || '').trim();
}

function explicarErrorCli(provId, r, extra = '') {
  const spec = CLIS[provId];
  const nombre = spec?.nombre || provId;
  if (r?.timedOut) return 'El modelo ha tardado demasiado.';
  const msg = textoError(r, extra);
  if (/not logged in|please log in|please run \/login|run \/login|invalid api key|api key not valid|api_key_invalid|unauthorized|authentication|auth login|sign in|login required|credentials|api key not found|\b401\b/i.test(msg)) {
    return `Falta iniciar sesión en ${nombre}. Ejecuta «${spec?.login || provId}» en este equipo.`;
  }
  if (/rate limit|usage limit|quota|too many requests|\b429\b|billing|insufficient_quota/i.test(msg)) {
    return `Has alcanzado el límite de uso de tu suscripción en ${nombre}. Prueba más tarde.`;
  }
  if (/model.*(not found|not supported|unavailable|invalid)|does not exist|unsupported model|unknown model/i.test(msg)) {
    return `${nombre} no admite ese modelo en tu suscripción. Elige otro modelo en Ajustes → IA.`;
  }
  // la primera línea con contenido, sin los avisos de arranque de los CLI (colores del terminal, ripgrep…)
  const linea = msg.split(/\r?\n/).map((s) => s.trim())
    .find((s) => s && !/^(warning:|ripgrep is not available|loaded cached credentials)/i.test(s)) || `código ${r?.code ?? '?'}`;
  return `${nombre} falló: ${linea.slice(0, 240)}`;
}

// ---------- ejecutores por herramienta ----------
function parsearClaudeNdjson(stdout) {
  let resultEvt = null, ultimoTexto = '';
  for (const linea of String(stdout || '').split(/\r?\n/)) {
    const t = linea.trim();
    if (!t.startsWith('{')) continue;
    let evt;
    try { evt = JSON.parse(t); } catch { continue; }
    if (evt.type === 'assistant' && Array.isArray(evt.message?.content)) {
      const partes = evt.message.content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text);
      if (partes.length) ultimoTexto = partes.join('\n');
    }
    if (evt.type === 'result') resultEvt = evt;
  }
  if (!resultEvt) return {text: ultimoTexto || String(stdout || '').trim(), uso: null, error: null};
  const errTxt = resultEvt.is_error
    ? (Array.isArray(resultEvt.errors) ? resultEvt.errors.join(' · ') : resultEvt.result) || 'Error desconocido'
    : null;
  const u = resultEvt.usage;
  const uso = u ? {
    inputTokens: Number(u.input_tokens || 0) + Number(u.cache_read_input_tokens || 0) + Number(u.cache_creation_input_tokens || 0),
    outputTokens: Number(u.output_tokens || 0),
  } : null;
  const text = typeof resultEvt.result === 'string' && resultEvt.result ? resultEvt.result : ultimoTexto;
  return {text, uso, error: errTxt};
}

async function ejecutarClaude(bin, m, {promptText, imagenes, effort, timeoutMs}) {
  /** @type {any[]} */
  const content = imagenes.map((img) => ({type: 'image', source: {type: 'base64', media_type: img.mediaType, data: img.base64}}));
  content.push({type: 'text', text: promptText});
  const stdin = `${JSON.stringify({type: 'user', message: {role: 'user', content}})}\n`;

  const baseArgs = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--disable-slash-commands', '--strict-mcp-config',
    '--tools', '', '--model', m.id,
  ];
  let r = await ejecutarProceso({
    bin,
    args: effort ? [...baseArgs, '--effort', effort] : baseArgs,
    stdin,
    cwd: tmpdir(),
    timeoutMs,
  });
  let parsed = parsearClaudeNdjson(r.stdout);
  if (effort && r.code !== 0 && /effort|unknown option/i.test(`${r.stderr} ${parsed.error || ''}`)) {
    r = await ejecutarProceso({bin, args: baseArgs, stdin, cwd: tmpdir(), timeoutMs});
    parsed = parsearClaudeNdjson(r.stdout);
  }
  if (r.code !== 0 || parsed.error) throw new Error(explicarErrorCli('claude-cli', r, parsed.error));
  return {text: parsed.text, uso: parsed.uso};
}

async function escribirImagenes(dir, imagenes) {
  /** @type {string[]} */
  const nombres = [];
  for (let i = 0; i < imagenes.length; i++) {
    const nombre = `foto-${i + 1}.${imagenes[i].ext}`;
    await writeFile(join(dir, nombre), imagenes[i].buffer);
    nombres.push(nombre);
  }
  return nombres;
}

async function ejecutarCodex(bin, m, {promptText, imagenes, schemaObj, effort, timeoutMs}) {
  const dir = await mkdtemp(join(tmpdir(), 'circuitbin-codex-'));
  try {
    const nombres = await escribirImagenes(dir, imagenes);
    const outPath = join(dir, 'respuesta.txt');
    const schemaPath = schemaObj ? join(dir, 'esquema.json') : null;
    if (schemaPath && schemaObj) await writeFile(schemaPath, JSON.stringify(cerrarObjetos(schemaObj)), 'utf8');

    const imgArgs = nombres.flatMap((n) => ['--image', join(dir, n)]);
    const argsDe = (conSchema) => [
      'exec', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--model', m.id, '--output-last-message', outPath,
      ...imgArgs,
      ...(conSchema && schemaPath ? ['--output-schema', schemaPath] : []),
      ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
      '-',
    ];

    let r = await ejecutarProceso({bin, args: argsDe(!!schemaPath), stdin: promptText, cwd: dir, timeoutMs});
    if (schemaPath && r.code !== 0 && /schema|output_schema|response_format|additionalProperties/i.test(`${r.stderr}\n${r.stdout}`)) {
      r = await ejecutarProceso({bin, args: argsDe(false), stdin: promptText, cwd: dir, timeoutMs});
    }
    if (r.code !== 0) throw new Error(explicarErrorCli('codex-cli', r));
    let text = '';
    try { text = await readFile(outPath, 'utf8'); } catch {}
    if (!text.trim()) text = r.stdout;
    return {text, uso: null};
  } finally {
    await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
}

// Gemini CLI sin herramientas: una política de administrador (la prioridad más alta, por encima de la configuración del
// usuario) deniega todas, incluidas las de MCP, y «-e none» no carga extensiones. Las fotos van como «@foto-1.jpg» y las
// lee el propio CLI antes de llamar al modelo (eso no pasa por la política). La carpeta temporal se marca como de
// confianza: las versiones actuales se niegan a trabajar en modo no interactivo en una carpeta que no lo es.
// el último objeto JSON que empieza en una línea propia (stderr mezcla avisos y volcados de error antes del JSON final)
export function ultimoJson(texto) {
  const s = String(texto || '');
  const inicios = [...s.matchAll(/^\{/gm)].map((x) => x.index).reverse();
  for (const i of inicios) {
    const o = extraerJson(s.slice(i));
    if (o && typeof o === 'object') return o;
  }
  return null;
}

const POLITICA_GEMINI = `[[rule]]
toolName = "*"
decision = "deny"
priority = 999
denyMessage = "CircuitBin no permite usar herramientas: responde solo con el texto pedido."
`;

async function ejecutarGemini(bin, m, {promptText, imagenes, timeoutMs}) {
  const dir = await mkdtemp(join(tmpdir(), 'circuitbin-gemini-'));
  try {
    const nombres = await escribirImagenes(dir, imagenes);
    const politica = join(dir, 'politica.toml');
    await writeFile(politica, POLITICA_GEMINI, 'utf8');
    const refs = nombres.length ? `${nombres.map((n) => `@${n}`).join(' ')}\n\n` : '';
    const base = ['-p', 'Sigue las instrucciones de la entrada estándar y responde exactamente lo pedido.', '--model', m.id, '--output-format', 'json'];
    const lanzar = (args) => ejecutarProceso({
      bin, args, stdin: `${refs}${promptText}`, cwd: dir, timeoutMs, env: {GEMINI_CLI_TRUST_WORKSPACE: 'true'},
    });
    let r = await lanzar([...base, '-e', 'none', '--admin-policy', politica]);
    // versiones antiguas sin políticas ni «-e none»: allí el modo no interactivo ya rechaza las herramientas que piden permiso
    if (r.code !== 0 && /unknown argument/i.test(r.stderr)) r = await lanzar(base);
    // con «-o json», la respuesta sale por stdout y los errores (también en JSON) por stderr
    const parsed = extraerJson(r.stdout);
    const fallo = parsed?.error?.message || (r.code !== 0 ? ultimoJson(r.stderr)?.error?.message : null);
    if (fallo) throw new Error(explicarErrorCli('gemini-cli', r, fallo));
    if (r.code !== 0) throw new Error(explicarErrorCli('gemini-cli', r));

    let text = '';
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.response === 'string') text = parsed.response;
      else if ('nombre' in parsed || 'motivos' in parsed || 'piezas' in parsed) text = JSON.stringify(parsed);
      else if (typeof parsed.text === 'string') text = parsed.text;
    }
    if (!text) text = r.stdout;

    let uso = null;
    const modelosStats = parsed?.stats?.models && typeof parsed.stats.models === 'object' ? Object.values(parsed.stats.models) : [];
    if (modelosStats.length) {
      let inputTokens = 0, outputTokens = 0;
      for (const s of modelosStats) {
        inputTokens += Number(s?.tokens?.prompt || s?.tokens?.input || 0);
        outputTokens += Number(s?.tokens?.candidates || s?.tokens?.output || 0);
      }
      if (inputTokens || outputTokens) uso = {inputTokens, outputTokens};
    }
    return {text, uso};
  } finally {
    await rm(dir, {recursive: true, force: true}).catch(() => {});
  }
}

// ---------- API pública ----------
export async function probarCli(m) {
  const provId = m.proveedor;
  const spec = CLIS[provId];
  if (!spec) throw new Error('Ese CLI no está soportado.');
  const det = await detectarCli(provId, {forzar: true});
  if (!det.instalado || !det.comando) {
    throw new Error(`No se encontró el comando «${spec.bin}» en este equipo. Instálalo e inicia sesión con «${spec.login}».`);
  }
  const base = {promptText: 'Responde solo: ok', imagenes: [], schemaObj: null, effort: null, timeoutMs: 60_000};
  const r = provId === 'claude-cli' ? await ejecutarClaude(det.comando, m, base)
    : provId === 'codex-cli' ? await ejecutarCodex(det.comando, m, base)
    : await ejecutarGemini(det.comando, m, base);
  if (!String(r.text || '').trim()) throw new Error(`${spec.nombre} no devolvió ninguna respuesta.`);
  return {ok: true, version: det.version};
}

export async function llamarCli(m, {system, messages, schema}, nivel = 'poco', {sinRazonar = false} = {}) {
  const provId = m.proveedor;
  const spec = CLIS[provId];
  if (!spec) throw new Error('Ese CLI no está soportado.');
  const det = await detectarCli(provId);
  if (!det.instalado || !det.comando) {
    throw new Error(`No se encontró el comando «${spec.bin}» en este equipo. Instálalo e inicia sesión con «${spec.login}».`);
  }
  const effort = !sinRazonar && m.razona ? esfuerzoPara(m, nivel) : null;
  const timeoutMs = ESPERA[nivel] || ESPERA.poco;
  const {promptText, imagenes, schemaObj} = desempaquetarMensajes(system, messages, schema);
  return provId === 'claude-cli' ? ejecutarClaude(det.comando, m, {promptText, imagenes, effort, timeoutMs})
    : provId === 'codex-cli' ? ejecutarCodex(det.comando, m, {promptText, imagenes, schemaObj, effort, timeoutMs})
    : ejecutarGemini(det.comando, m, {promptText, imagenes, timeoutMs});
}
