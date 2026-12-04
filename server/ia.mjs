// IA: «Añadir con IA» — a partir de una foto y/o un texto, el modelo propone la pieza (y su ficha si el tipo es nuevo).
// Nada se guarda en el inventario sin que el usuario confirme la propuesta (tabla ia_tareas, docs/modelo-datos.md).
//
// Proveedores soportados (server/proveedores.mjs): OpenCode Go, OpenAI, Anthropic, Google Gemini, OpenRouter y
// servidores locales o compatibles con la API de OpenAI (Ollama, LM Studio, URL propia).
//
// Guardarraíles:
//   1. Cada modelo indica si ve fotos («vision») y si admite salida con esquema fijo («estructurada»). A uno sin fotos
//      no se le manda la foto (hace falta texto); a uno sin formato fijo (o si lo rechaza) se le pide JSON en texto y
//      se aprovecha con rescatar();
//   2. salida estructurada con un esquema cerrado (zod): categorías, funciones de pin y tipos existentes son enums
//      sacados de la base de datos; si la respuesta no cumple el esquema, el SDK la rechaza y se reintenta una vez;
//   3. normalizar() recorta longitudes y limpia lo que llega (también lo que corrige el usuario antes de guardar);
//   4. la clave, la dirección y el modelo se validan y se prueban con una llamada mínima antes de guardarse.
//
// Configuración: desde la web (tablas ia_config e ia_proveedores). Si no hay nada guardado para un proveedor,
// variables de entorno IA_PROVEEDOR / IA_CLAVE / IA_MODELO / IA_URL (o IA_BASE para pruebas / compatible).
import {readFile} from 'node:fs/promises';
import {generateText, Output, NoObjectGeneratedError, NoOutputGeneratedError} from 'ai';
import {z} from 'zod';
import {fichaUniforme, datosUniformes, guiaEstilo, separarPines} from './formato.mjs';
import {vocabularios} from './uniformar.mjs';
import {
  ORDEN_PROVEEDORES, PROVEEDORES, crearModeloSDK, elegirModeloDefecto, esClaveValida, esProveedor,
  esfuerzoPara, explicarError, extraerJson, infoProveedor, limpiarCacheModelos, listarModelos, nombreProveedor,
  normalizarUrl, opcionesLlamada, opcionesPrueba, rechazaEstructurada, rechazaPensar, resolverModelo,
} from './proveedores.mjs';
import {estadoClis, llamarCli, probarCli} from './cli.mjs';

export {extraerJson, esfuerzoPara, PROVEEDORES, nombreProveedor, esProveedor, normalizarUrl, limpiarCacheModelos, estadoClis};

const idiomaDe = (db) => (db.prepare("SELECT valor FROM ajustes WHERE clave = 'idioma'").get()?.valor === 'es' ? 'es' : 'en');
const reglaIdioma = (lang) => (lang === 'es'
  ? 'Todo en español de España.'
  : 'Write ALL human-readable fields (component name, summary, pin uses, pin notes, warnings, data keys/values, doubts, and quick-reply options) in clear, concise English.');

const txt = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
// [clave, valor] desde {clave: valor}, [[clave, valor]], [{dato, valor}] o ["clave: valor"]
// valores que no aportan nada («no aplica», «desconocido»…): se descartan
const VACIO = /^(no aplica|n\/?a|no procede|desconocid[oa]s?|sin datos|ninguno|ninguna|-+|—|\?+)(?=$|[\s(.,;:])/i;
const paresDe = (v) => (Array.isArray(v) ? v : Object.entries(v || {}))
  .map((p) => (typeof p === 'string' ? p.split(/:\s*/, 2) : Array.isArray(p) ? p : [p?.dato ?? p?.clave, p?.valor]))
  .map(([k, val]) => [txt(k, 60), txt(val, 200)]).filter(([k, val]) => k && val && !VACIO.test(val)).slice(0, 30);

const envProveedor = () => (esProveedor(process.env.IA_PROVEEDOR) ? process.env.IA_PROVEEDOR : 'opencode');
const envBaseUrl = (prov) => (prov === 'compatible' ? (process.env.IA_URL || process.env.IA_BASE || '') : '');
const mascarar = (clave) => (clave ? (clave.length <= 4 ? '…' : `…${clave.slice(-4)}`) : null);

// ---------- configuración ----------
export function config(db, provId = null) {
  const cfg = db.prepare('SELECT proveedor FROM ia_config WHERE id = 1').get() || {};
  const provEnv = envProveedor();
  const proveedor = esProveedor(provId) ? provId : esProveedor(cfg.proveedor) ? cfg.proveedor : provEnv;
  const fila = db.prepare('SELECT clave, modelo, base_url FROM ia_proveedores WHERE proveedor = ?').get(proveedor);
  const f = fila || {};
  const usaEnv = proveedor === provEnv;
  const info = infoProveedor(proveedor);
  const clave = info.esCli ? '' : (f.clave || (usaEnv ? process.env.IA_CLAVE || '' : ''));
  const baseUrl = info.esCli ? '' : (f.base_url || (usaEnv ? envBaseUrl(proveedor) : ''));
  const modelo = f.modelo || (usaEnv && process.env.IA_MODELO ? process.env.IA_MODELO : '') || info.modeloDef || '';
  const origen = info.esCli ? null : (f.clave ? 'web' : (usaEnv && process.env.IA_CLAVE ? 'entorno' : null));
  const activa = info.esCli
    ? !!(fila || (usaEnv && process.env.IA_PROVEEDOR === proveedor))
    : info.requiereUrl ? !!(baseUrl && modelo) : !!clave;
  return {proveedor, clave, modelo, baseUrl: baseUrl || null, origen, activa};
}

// lo que puede ver la web: nunca ninguna clave entera
export function estado(db) {
  const c = config(db);
  const proveedores = {};
  for (const id of ORDEN_PROVEEDORES) {
    const p = config(db, id);
    const info = infoProveedor(id);
    const fila = db.prepare('SELECT 1 FROM ia_proveedores WHERE proveedor = ?').get(id);
    proveedores[id] = {
      id,
      nombre: info.nombre,
      activa: p.activa,
      configurada: !!fila || p.activa,
      modelo: p.modelo,
      clave: mascarar(p.clave),
      origen_clave: p.origen,
      base_url: p.baseUrl,
      requiere_clave: info.requiereClave,
      requiere_url: info.requiereUrl,
      permite_manual: info.permiteManual,
      es_cli: !!info.esCli,
    };
  }
  return {
    activa: c.activa,
    proveedor: c.proveedor,
    proveedor_nombre: nombreProveedor(c.proveedor),
    modelo: c.modelo,
    clave: mascarar(c.clave),
    origen_clave: c.origen,
    base_url: c.baseUrl,
    es_cli: !!infoProveedor(c.proveedor).esCli,
    proveedores,
  };
}

// ---------- catálogo de modelos ----------
export async function modelos(db, {proveedor = null, clave = null, baseUrl = null, forzar = false} = {}) {
  const c = config(db, proveedor);
  const claveFinal = clave !== null ? String(clave).trim() : c.clave;
  const urlFinal = baseUrl !== null ? (String(baseUrl).trim() ? normalizarUrl(baseUrl) : null) : c.baseUrl;
  return listarModelos(c.proveedor, {clave: claveFinal, baseUrl: urlFinal, forzar});
}

// ---------- razonamiento, errores y llamadas ----------
const NIVELES_RAZONAR = ['poco', 'medio', 'mucho'];
const nivelRazonar = (db) => {
  const v = db.prepare("SELECT valor FROM ajustes WHERE clave = 'ia_razonar'").get()?.valor;
  return NIVELES_RAZONAR.includes(v) ? v : 'poco';
};

// el modelo respondió pero sin contenido (se le acabó el sitio pensando, o cortó): se reintenta una vez
export class SinRespuesta extends Error {
  constructor(r) {
    super('sin respuesta');
    this.name = 'SinRespuesta';
    this.fin = r?.finishReason || r?.finalStep?.finishReason || '?';
    this.razonamiento = r?.usage?.reasoningTokens ?? r?.usage?.outputTokenDetails?.reasoningTokens ?? null;
    this.texto = r?.text || '';
  }
}
// lee la salida estructurada; si el modelo no dio ninguna, SinRespuesta (con el motivo, para el registro)
function salidaDe(r) {
  try { return r.output; } catch (e) { if (NoOutputGeneratedError.isInstance(e)) throw new SinRespuesta(r); throw e; }
}
// un modelo sin formato fijo respondió, pero no con el JSON pedido (lleva el texto y el uso, como NoObjectGeneratedError)
export class SinFormato extends Error {
  constructor(text, usage) {
    super('La respuesta no es el JSON pedido');
    this.name = 'SinFormato';
    this.text = text;
    this.usage = usage;
  }
}
const reintentable = (e) => NoObjectGeneratedError.isInstance(e) || e instanceof SinFormato || e instanceof SinRespuesta || NoOutputGeneratedError.isInstance(e);

// una llamada al modelo que devuelve un objeto. Con salida estructurada, el SDK valida el esquema. Sin ella, se le pide
// JSON dentro del texto (con el esquema escrito en las instrucciones) y se saca de ahí: quien llama lo limpia.
const formaJson = (schema) => { try { return JSON.stringify(z.toJSONSchema(schema)); } catch { return ''; } };
async function llamar(m, {clave, baseUrl}, sesion, {system, messages, schema, name, description}, nivel, {sinRazonar = false} = {}) {
  if (m.api === 'cli') {
    const r = await llamarCli(m, {system, messages, schema}, nivel, {sinRazonar});
    if (!String(r.text || '').trim()) throw new SinRespuesta({text: '', usage: r.uso});
    const salida = extraerJson(r.text);
    if (!salida || typeof salida !== 'object') throw new SinFormato(r.text, r.uso);
    return {salida, uso: r.uso};
  }
  const opts = opcionesLlamada(m, nivel, {sinRazonar});
  const base = {model: crearModeloSDK(m, {clave, baseUrl, sesion}), messages, ...opts, maxRetries: 1};
  if (m.estructurada) {
    const r = await generateText({...base, system, output: Output.object({schema, name, description})});
    return {salida: salidaDe(r), uso: r.totalUsage ?? r.usage};
  }
  const forma = formaJson(schema);
  const r = await generateText({...base, system: `${system}\n\nResponde SOLO con un objeto JSON válido, sin texto alrededor ni \`\`\`.${forma ? `\nTiene que cumplir este esquema JSON:\n${forma}` : ''}`});
  const uso = r.totalUsage ?? r.usage;
  if (!String(r.text || '').trim()) throw new SinRespuesta(r);
  const salida = extraerJson(r.text);
  if (!salida || typeof salida !== 'object') throw new SinFormato(r.text, uso);
  return {salida, uso};
}
const anotarSinRespuesta = (m, e, intento) => console.warn(`[ia] ${m.id}: sin respuesta (intento ${intento}; fin: ${e.fin ?? '?'}; `
  + `razonamiento: ${e.razonamiento ?? '?'} tokens; texto: ${(e.texto || '').length} caracteres)`);

// ---------- contexto, instrucciones y esquema ----------
function contexto(db) {
  return {
    categorias: db.prepare('SELECT id, nombre FROM categorias ORDER BY orden').all(),
    funciones: db.prepare('SELECT id, nombre FROM funciones_pin ORDER BY orden').all(),
    tipos: db.prepare(`SELECT t.id, t.nombre, t.categoria_id AS categoria, group_concat(a.alias, ' / ') AS alias
      FROM tipos t LEFT JOIN tipo_alias a ON a.tipo_id = t.id WHERE t.archivado = 0 GROUP BY t.id ORDER BY t.categoria_id, t.nombre`).all(),
    estilo: vocabularios(db).estilo, // cómo están escritos ya las interfaces y los nombres de datos (guía de estilo)
  };
}

// las dudas llevan las respuestas posibles para que el usuario elija con un toque (y siempre puede escribir otra)
const GUIA_OPCIONES = `- En cada duda, "opciones": si la respuesta es una de pocas posibilidades, de 2 a 4 respuestas cortas para elegir
  con un toque («Sí, soldados» · «Solo los agujeros»; «ABX00027» · «ABX00032»). Vacío si la respuesta es libre
  (lo que pone una serigrafía que no se lee). El usuario siempre puede escribir otra respuesta.`;

function instrucciones(ctx, lang = 'en') {
  return `Eres el asistente de un almacén personal de componentes de electrónica (ESP32, sensores, módulos, pasivos, tornillería…).
El usuario te enseña UNA pieza (foto y/o texto). Identifícala y propón cómo darla de alta. ${reglaIdioma(lang)}

Reglas:
- Si la pieza encaja en un tipo de la lista, pon su id en "tipo_existente" y "tipo_nuevo" a null. Crea un tipo nuevo solo si ninguno encaja.
- "nombre": la pieza concreta como se ve (p. ej. «Módulo relé 1 canal 5 V (SRD-05VDC)»). El "nombre" del tipo nuevo es genérico («Relé de 5 V»).
- "datos" del tipo: lo que es igual en todas las piezas de ese tipo (corriente máxima, dirección I2C, rango de medida…).
  "datos_pieza": lo que cambia de una pieza a otra del mismo tipo (valor de una resistencia, longitud de un cable, color…).
  Solo datos útiles y conocidos: nada de «no aplica», «desconocido» ni notas sobre cómo la has identificado.
- Pines en el orden del conector si se ve; "pin" es el nombre serigrafiado (VCC, DATA, GND…); si solo hay números,
  «1 (VCC)». "uso" en 2–4 palabras. Piezas sin pines (tornillos, cables, herramientas): pines vacíos.
- UN pin por entrada: nunca varios juntos («GPIO 16 · 17») ni rangos («GPIO 32–39»). Si un pin sirve para dos cosas,
  es una sola entrada: su uso principal en "uso" y lo demás en "nota" («También: UART2 RX», «Solo entrada»,
  «En alto al arrancar»). "nota" vacía si no hay nada que añadir.
- "voltaje" corto («3,3–5 V», «5 V · señal a 3,3 V»). "cantidad": las unidades que se ven, o null.
- NO INVENTES. Si no estás seguro de un pinout, una tensión o un dato, déjalo vacío y pregúntalo en "dudas":
  un pinout o una tensión inventados pueden quemar una placa.
- "dudas": como mucho 5, cada una con su "pregunta" corta que el usuario pueda contestar mirando la pieza
  («¿Tiene 3 o 4 pines?», «¿Qué pone en la serigrafía?»). Nada de dudas que no cambien la ficha.
${GUIA_OPCIONES}
- Si el usuario ya ha revisado tu propuesta y te contesta, rehaz la propuesta COMPLETA: respeta lo que él ha
  corregido y lo que te ha respondido, y quita de "dudas" lo que ya esté resuelto.
- Textos cortos y llanos, sin emojis.

Funciones de pin: ${ctx.funciones.map((f) => `${f.id} = ${f.nombre}`).join(' · ')}
Categorías: ${ctx.categorias.map((c) => `${c.id} = ${c.nombre}`).join(' · ')}
Tipos que ya existen (id | nombre | categoría | alias):
${ctx.tipos.map((t) => `${t.id} | ${t.nombre} | ${t.categoria}${t.alias ? ` | ${t.alias}` : ''}`).join('\n')}

${guiaEstilo(ctx.estilo)}`;
}

const DUDA = z.object({pregunta: z.string(), opciones: z.array(z.string()).describe('2–4 respuestas posibles para elegir, o vacío si es libre')});

// esquema cerrado: lo que no esté en la base de datos no se puede devolver. Sin límites de longitud en el esquema
// (algunos proveedores los rechazan en modo estricto): las longitudes las corta normalizar().
function esquema(ctx) {
  const dato = z.object({dato: z.string(), valor: z.string()});
  return z.object({
    nombre: z.string().describe('Nombre concreto de la pieza'),
    tipo_existente: (ctx.tipos.length ? z.enum(ctx.tipos.map((t) => t.id)) : z.string()).nullable().describe('id de un tipo de la lista, o null'),
    tipo_nuevo: z.object({
      nombre: z.string(), categoria: z.enum(ctx.categorias.map((c) => c.id)), resumen: z.string(), voltaje: z.string(),
      interfaz: z.array(z.string()), alias: z.array(z.string()),
      pines: z.array(z.object({pin: z.string().describe('UN solo pin'), uso: z.string(), funcion: z.enum(ctx.funciones.map((f) => f.id)), nota: z.string().describe('Algo más de ese pin, o vacío')})),
      datos: z.array(dato), ojo: z.string().describe('Advertencia para no romper nada, o vacío'),
    }).nullable(),
    datos_pieza: z.array(dato),
    cantidad: z.number().nullable(),
    dudas: z.array(DUDA),
    confianza: z.enum(['alta', 'media', 'baja']),
  });
}

// ---------- validación (respuesta del modelo y propuesta corregida por el usuario pasan por aquí) ----------
export function normalizar(db, p) {
  if (!p || typeof p !== 'object') throw new Error('La propuesta no es un objeto');
  const cats = new Set(db.prepare('SELECT id FROM categorias').all().map((r) => r.id));
  const funcs = new Set(db.prepare('SELECT id FROM funciones_pin').all().map((r) => r.id));
  // cada duda es un texto (las de la app y las de modelos sin formato fijo) o {pregunta, opciones}; las respuestas
  // posibles quedan aparte, por pregunta (opciones[pregunta] = [...]), para que «dudas» siga siendo una lista de textos
  const opciones = {};
  const previas = p.opciones && typeof p.opciones === 'object' && !Array.isArray(p.opciones) ? p.opciones : {};
  const dudas = arr(p.dudas).map((d) => {
    const pregunta = txt(typeof d === 'object' && d ? d.pregunta ?? d.duda : d, 300);
    const ops = [...new Set(arr(typeof d === 'object' && d ? d.opciones : previas[pregunta]).map((o) => txt(o, 80)).filter(Boolean))].slice(0, 4);
    if (pregunta && ops.length >= 2) opciones[pregunta] = ops;
    return pregunta;
  }).filter(Boolean).slice(0, 12);
  const vocab = vocabularios(db);
  let existente = p.tipo_existente ? String(p.tipo_existente) : null;
  if (existente && !db.prepare('SELECT 1 FROM tipos WHERE id = ? AND archivado = 0').get(existente)) { // archivados: ocultos
    dudas.push(`El tipo «${existente}» no existe.`);
    existente = null;
  }
  let nuevo = null;
  if (!existente && p.tipo_nuevo && typeof p.tipo_nuevo === 'object' && txt(p.tipo_nuevo.nombre)) {
    const t = p.tipo_nuevo;
    let categoria = String(t.categoria || '');
    if (!cats.has(categoria)) { if (categoria) dudas.push(`Categoría «${categoria}» desconocida: puesta en «otro».`); categoria = 'otro'; }
    nuevo = {
      nombre: txt(t.nombre, 120), categoria, resumen: txt(t.resumen, 400), voltaje: txt(t.voltaje, 120),
      interfaz: arr(t.interfaz).map((i) => txt(i, 40)).filter(Boolean).slice(0, 12),
      alias: arr(t.alias).map((a) => txt(a, 80)).filter(Boolean).slice(0, 10),
      // un pin por fila: si el modelo junta varios, se separan; si repite uno, el segundo uso pasa a su nota
      pines: separarPines(arr(t.pines).map((x) => (Array.isArray(x) ? x : [x?.pin, x?.uso, x?.funcion, x?.nota]))
        .map(([pin, uso, fn, nota]) => [txt(pin, 60), txt(uso, 60), funcs.has(String(fn)) ? String(fn) : 'otro', txt(nota, 200)]).filter(([pin]) => pin)).slice(0, 120),
      datos: paresDe(t.datos), ojo: txt(t.ojo ?? t.advertencias, 400),
    };
    nuevo = fichaUniforme(nuevo, vocab.tipo); // la forma de escribir la pone la app (formato.mjs)
  }
  const cant = Number(p.cantidad);
  return {
    nombre: txt(p.nombre, 200) || nuevo?.nombre || '', tipo_existente: existente, tipo_nuevo: nuevo,
    datos_pieza: datosUniformes(paresDe(p.datos_pieza), vocab.pieza),
    cantidad: p.cantidad !== null && p.cantidad !== '' && Number.isFinite(cant) && cant >= 0 ? Math.min(99999, Math.round(cant)) : null,
    dudas, opciones, confianza: ['alta', 'media', 'baja'].includes(p.confianza) ? p.confianza : 'baja',
  };
}

// ---------- llamadas ----------
// el modelo de la tarea: el proveedor con el que se pidió (las consultas de antes de v11 no lo guardan: eran de OpenCode
// Go) y su modelo concreto o el de siempre de ese proveedor. Si ese proveedor ya no está configurado, el modelo pedido
// no sirve con otro: se avisa en vez de mandárselo a un proveedor que no lo conoce.
async function modeloElegido(db, idTarea = null, provTarea = null) {
  const provPedido = esProveedor(provTarea) ? provTarea : idTarea ? 'opencode' : null;
  let c = config(db, provPedido);
  if (provPedido && !c.activa) {
    if (idTarea) {
      throw new Error(`Esta consulta se pidió con ${nombreProveedor(provPedido)} (modelo «${idTarea}»), que ya no está configurado: `
        + 'actívalo en Ajustes → IA o empieza una consulta nueva.');
    }
    c = config(db);
  }
  if (!c.activa) {
    if (infoProveedor(c.proveedor).esCli) {
      throw new Error(`Activa ${nombreProveedor(c.proveedor)} en Ajustes → IA antes de usarlo.`);
    }
    throw new Error(c.proveedor === 'compatible'
      ? 'Falta configurar la dirección y el modelo del servidor compatible en Ajustes → IA.'
      : `Falta la clave de ${nombreProveedor(c.proveedor)}: ponla en Ajustes → IA.`);
  }
  const id = idTarea || c.modelo;
  const m = await resolverModelo(c.proveedor, id, {clave: c.clave, baseUrl: c.baseUrl});
  if (!m) {
    throw new Error(`El modelo «${id}» no está en el catálogo de ${nombreProveedor(c.proveedor)}: elige otro en la configuración.`);
  }
  return {m, clave: c.clave, baseUrl: c.baseUrl, proveedor: c.proveedor};
}
export async function modeloValido(db, id, provId = null) {
  const c = config(db, provId);
  return !!(await resolverModelo(c.proveedor, id, {clave: c.clave, baseUrl: c.baseUrl}));
}
export async function infoModelo(db, id = null, provId = null) {
  try {
    const c = config(db, provId);
    return await resolverModelo(c.proveedor, id || c.modelo, {clave: c.clave, baseUrl: c.baseUrl});
  } catch { return null; }
}

// una propuesta interna ([pin, uso, función], [dato, valor]) con la forma del esquema, para dársela al modelo como
// «su» respuesta anterior en una vuelta de revisión
const aSalida = (p) => ({
  nombre: p.nombre, tipo_existente: p.tipo_existente,
  tipo_nuevo: p.tipo_nuevo ? {...p.tipo_nuevo, pines: arr(p.tipo_nuevo.pines).map(([pin, uso, funcion, nota]) => ({pin, uso, funcion, nota: nota || ''})),
    datos: arr(p.tipo_nuevo.datos).map(([dato, valor]) => ({dato, valor}))} : null,
  datos_pieza: arr(p.datos_pieza).map(([dato, valor]) => ({dato, valor})), cantidad: p.cantidad,
  dudas: arr(p.dudas).map((d) => ({pregunta: d, opciones: arr(p.opciones?.[d])})), confianza: p.confianza,
});
const textoRonda = (r) => ['He revisado tu propuesta (la de arriba ya lleva mis correcciones).',
  ...(r.fotos?.length ? [`Te mando ${r.fotos.length === 1 ? 'una foto más' : `${r.fotos.length} fotos más`} de la pieza.`] : []),
  // una respuesta puede llevar su foto: se le dice cuál es (x.fotos: su número dentro de las de este mensaje)
  ...(r.respuestas.length ? ['Respuestas a tus dudas:', ...r.respuestas.map((x) => `- «${x.duda}» → ${x.respuesta || 'te lo enseño en la foto'}${
    x.fotos?.length && r.fotos?.length ? ` (mira la foto ${x.fotos.join(' y ')} de este mensaje)` : ''}`)] : []),
  ...(r.extra ? [`Además: ${r.extra}`] : []),
  'Rehaz la propuesta completa con esto en cuenta.'].join('\n');

// coste aproximado de la consulta con los precios del catálogo (dólares por millón de tokens); null si el proveedor no da precios
function coste(m, uso) {
  if (m.precio?.entrada == null && m.precio?.salida == null) return null;
  const e = Number(uso?.inputTokens) || 0, s = Number(uso?.outputTokens) || 0;
  if (!e && !s) return null;
  const dolares = (e * (m.precio.entrada ?? 0) + s * (m.precio.salida ?? 0)) / 1e6;
  return {tokens_entrada: e, tokens_salida: s, dolares: Math.round(dolares * 1e6) / 1e6};
}

// una foto como parte del mensaje
const parteFoto = (f) => ({type: 'file', mediaType: 'image/jpeg', data: {type: 'data', data: f}});

async function proponer(db, entrada, foto, sesion, mas = {}) {
  const {m, clave, baseUrl, proveedor} = await modeloElegido(db, entrada.modelo, entrada.proveedor);
  const ctx = contexto(db);
  const extras = m.vision ? arr(mas.extra) : [];
  const contenido = [{type: 'text', text: entrada.texto || `Identifica la pieza de ${extras.length ? `las ${extras.length + 1} fotos (son la misma pieza)` : 'la foto'}.`}];
  if (foto && m.vision) contenido.push(parteFoto(foto), ...extras.map(parteFoto));
  else if (!entrada.texto) throw new Error(`${m.nombre} no ve fotos: escribe qué es la pieza o elige otro modelo.`);
  // vueltas de revisión: la propuesta (ya corregida por el usuario) como respuesta del modelo + las respuestas del usuario
  const mensajes = [{role: 'user', content: contenido}];
  arr(entrada.rondas).forEach((r, i) => {
    mensajes.push({role: 'assistant', content: JSON.stringify(aSalida(r.propuesta))});
    const suyas = m.vision ? arr(arr(mas.rondas)[i]) : []; // las fotos que el usuario añadió al contestar
    mensajes.push({role: 'user', content: suyas.length ? [{type: 'text', text: textoRonda(r)}, ...suyas.map(parteFoto)] : textoRonda({...r, fotos: []})});
  });
  let error, nivel = nivelRazonar(db), sinRazonar = false, mActual = m, formatos = 0;
  for (let paso = 1; paso <= 4; paso++) {
    const opts = opcionesLlamada(mActual, nivel, {sinRazonar});
    try {
      const r = await llamar(mActual, {clave, baseUrl}, sesion, {system: instrucciones(ctx, idiomaDe(db)), messages: mensajes, schema: esquema(ctx), name: 'pieza',
        description: 'Propuesta para dar de alta una pieza de electrónica'}, nivel, {sinRazonar});
      // sin formato fijo ni en CLI, la respuesta pasa por el rescate (envoltorios, campos que faltan: cada arreglo queda como duda)
      const propuesta = mActual.estructurada && mActual.api !== 'cli' ? normalizar(db, r.salida) : rescatarObjeto(db, ctx, r.salida);
      if (!propuesta) throw new SinFormato(JSON.stringify(r.salida), r.uso);
      return {propuesta: {...propuesta, coste: coste(mActual, r.uso)}, modelo: mActual.id};
    } catch (e) {
      error = e;
      if (rechazaPensar(e, opts)) { console.warn(`[ia] ${mActual.id}: no admite razonar «${nivel}»; se repite sin razonamiento`); sinRazonar = true; continue; }
      if (rechazaEstructurada(e, mActual)) { console.warn(`[ia] ${mActual.id}: no admite salida estructurada; se repite pidiendo JSON en texto`); mActual = {...mActual, estructurada: false}; continue; }
      if (!reintentable(e) || ++formatos >= 2) break; // solo se reintenta si el formato no era correcto o no hubo respuesta
      if (e instanceof SinRespuesta) { anotarSinRespuesta(mActual, e, formatos); continue; }
      // diagnóstico: qué devolvió el modelo y por qué no valía (sin la foto ni la clave)
      console.warn(`[ia] ${mActual.id}: formato no válido (intento ${formatos}): ${txt(e.cause?.message || e.message, 400)}`);
      console.warn(`[ia] ${mActual.id}: texto devuelto: ${txt(e.text, 800) || '(vacío)'}`);
      // rescate: muchos modelos devuelven casi lo pedido (sin un campo, envuelto, con ```json…)
      const rescatada = rescatar(db, ctx, e.text);
      if (rescatada) {
        console.warn(`[ia] ${mActual.id}: propuesta rescatada (${rescatada.dudas.length} dudas)`);
        return {propuesta: {...rescatada, coste: coste(mActual, e.usage)}, modelo: mActual.id};
      }
    }
  }
  throw new Error(explicarError(error, proveedor));
}

// segunda barrera: si la respuesta no cumple el esquema estricto pero es aprovechable, se normaliza y cada corrección
// queda como «duda» para que el usuario la vea al revisar. Solo se rechaza si no hay ni un nombre.
const rescatar = (db, ctx, texto) => rescatarObjeto(db, ctx, extraerJson(texto));
function rescatarObjeto(db, ctx, p) {
  if (!p || typeof p !== 'object') return null;
  // envoltorios típicos: {"pieza": {...}}, {"data": {...}}, {"properties": {...}}
  for (let i = 0; i < 2 && !('nombre' in p); i++) {
    const hijos = Object.values(p).filter((v) => v && typeof v === 'object' && !Array.isArray(v));
    if (hijos.length !== 1) break;
    p = hijos[0];
  }
  // qué campos no cumplían, con nombres que entiende el usuario
  const NOMBRES = {nombre: 'nombre', tipo_existente: 'tipo', tipo_nuevo: 'ficha del tipo', categoria: 'categoría', resumen: 'resumen',
    voltaje: 'tensión', interfaz: 'interfaces', alias: 'otros nombres', pines: 'pines', funcion: 'función de un pin', datos: 'datos del tipo',
    ojo: 'advertencia', datos_pieza: 'datos de la pieza', cantidad: 'cantidad', dudas: 'dudas', confianza: 'confianza'};
  const problemas = (() => {
    const r = esquema(ctx).safeParse(p);
    if (r.success) return [];
    return r.error.issues.filter((i) => i.path[0] !== 'dudas').map((i) => {
      const claves = i.path.filter((x) => typeof x === 'string');
      return NOMBRES[claves[claves.length - 1]] || NOMBRES[claves[0]] || 'formato general';
    });
  })();
  let propuesta;
  try { propuesta = normalizar(db, p); } catch { return null; }
  if (!propuesta.nombre) return null;
  if (problemas.length) propuesta.dudas.push(`El modelo no rellenó bien algunos campos y se han corregido solos; compruébalos: ${[...new Set(problemas)].slice(0, 6).join(', ')}.`);
  return propuesta;
}

// comprueba credenciales y modelo de un proveedor con una llamada mínima (unos pocos tokens) antes de guardarlos
export async function probar({proveedor = 'opencode', clave = '', modelo = '', baseUrl = null} = {}) {
  if (!esProveedor(proveedor)) throw new Error('Ese proveedor de IA no existe.');
  const info = infoProveedor(proveedor);
  const claveLimpia = info.esCli ? '' : String(clave || '').trim();
  const baseUrlNorm = info.requiereUrl ? normalizarUrl(baseUrl) : (!info.esCli && baseUrl ? normalizarUrl(baseUrl) : null);
  if (info.requiereClave && !claveLimpia) throw new Error(`Falta la clave de ${info.nombre}.`);
  if (claveLimpia && !esClaveValida(proveedor, claveLimpia)) {
    throw new Error(proveedor === 'compatible'
      ? 'La clave no tiene buen formato (sin espacios, máx. 500 caracteres).'
      : 'La clave no tiene buen formato (8–500 caracteres, sin espacios).');
  }
  let modeloId = String(modelo || '').trim();
  if (!modeloId) {
    let lista = [];
    try { lista = await listarModelos(proveedor, {clave: claveLimpia, baseUrl: baseUrlNorm, forzar: true}); } catch (e) {
      if (proveedor === 'opencode' || proveedor === 'compatible') throw e;
    }
    modeloId = elegirModeloDefecto(proveedor, lista);
    if (!modeloId) throw new Error('Indica el identificador del modelo.');
  }
  const m = await resolverModelo(proveedor, modeloId, {clave: claveLimpia, baseUrl: baseUrlNorm});
  if (!m) {
    throw new Error(proveedor === 'opencode'
      ? 'Ese modelo no está en el catálogo de OpenCode Go.'
      : 'El identificador del modelo no es válido.');
  }
  try {
    if (m.api === 'cli') {
      await probarCli(m);
    } else {
      await generateText({
        model: crearModeloSDK(m, {clave: claveLimpia, baseUrl: baseUrlNorm, sesion: 'circuitbin-prueba'}),
        prompt: 'Responde solo: ok',
        ...opcionesPrueba(m),
      });
    }
  } catch (e) { throw new Error(m.api === 'cli' ? e.message : explicarError(e, proveedor)); }
  return {m, modelo: m.id, baseUrl: baseUrlNorm};
}

// guarda la configuración que llega de la web; mantiene los datos de cada proveedor por separado para poder cambiar entre ellos
export async function guardarConfig(db, {proveedor, clave, modelo, base_url, quitarClave, quitarConfig} = {}) {
  const prov = proveedor ? String(proveedor).trim() : config(db).proveedor;
  if (!esProveedor(prov)) throw new Error('Ese proveedor de IA no existe.');
  const info = infoProveedor(prov);
  const actual = db.prepare('SELECT clave, modelo, base_url FROM ia_proveedores WHERE proveedor = ?').get(prov) || {};

  if (quitarConfig) {
    db.prepare('DELETE FROM ia_proveedores WHERE proveedor = ?').run(prov);
    const activo = db.prepare('SELECT proveedor FROM ia_config WHERE id = 1').get()?.proveedor;
    if (activo === prov) db.prepare("UPDATE ia_config SET proveedor = NULL, actualizado = datetime('now') WHERE id = 1").run();
    limpiarCacheModelos(prov);
    return estado(db);
  }
  if (quitarClave) {
    if (actual.clave !== undefined) db.prepare("UPDATE ia_proveedores SET clave = NULL, actualizado = datetime('now') WHERE proveedor = ?").run(prov);
    limpiarCacheModelos(prov);
    return estado(db);
  }

  const esCli = !!info.esCli;
  const previo = config(db, prov);
  const nuevaClave = !esCli && clave !== undefined ? String(clave).trim() : null;
  const claveFinal = esCli ? '' : (clave !== undefined ? nuevaClave : (actual.clave || previo.clave || ''));
  const nuevaUrl = !esCli && base_url !== undefined ? (String(base_url).trim() ? normalizarUrl(base_url) : null) : undefined;
  const urlFinal = info.requiereUrl ? (nuevaUrl !== undefined ? nuevaUrl : (actual.base_url || previo.baseUrl || '')) : null;
  const modeloExplicito = modelo ? String(modelo).trim() : '';
  const modeloGuardado = actual.modelo || (prov === envProveedor() ? process.env.IA_MODELO || '' : '');
  const modeloFinal = modeloExplicito || modeloGuardado || (claveFinal || urlFinal || esCli ? '' : info.modeloDef || '');

  const tieneCredenciales = esCli ? true : (info.requiereUrl ? !!(urlFinal && (modeloExplicito || modeloGuardado)) : !!claveFinal);
  if (!tieneCredenciales) {
    if (info.requiereUrl && !urlFinal) throw new Error('Falta la dirección del servidor.');
    if (info.requiereUrl && !(modeloExplicito || modeloGuardado)) throw new Error('Indica el identificador del modelo.');
    // sin clave todavía: solo se puede elegir el modelo (en el catálogo o con formato válido)
    const modCheck = modeloFinal || info.modeloDef;
    if (modCheck) {
      const m = await resolverModelo(prov, modCheck, {clave: '', baseUrl: urlFinal});
      if (!m) throw new Error('Ese modelo no está en el catálogo.');
    }
    db.prepare(`INSERT INTO ia_proveedores (proveedor, clave, modelo, base_url, actualizado) VALUES (?, NULL, ?, ?, datetime('now'))
      ON CONFLICT(proveedor) DO UPDATE SET modelo = excluded.modelo, base_url = excluded.base_url, actualizado = datetime('now')`)
      .run(prov, modeloFinal || null, urlFinal);
    return estado(db);
  }

  const probado = await probar({proveedor: prov, clave: claveFinal, modelo: modeloFinal, baseUrl: urlFinal});
  const clavePersistida = esCli ? null : (clave !== undefined ? (nuevaClave || null) : (actual.clave || null));
  db.prepare(`INSERT INTO ia_proveedores (proveedor, clave, modelo, base_url, actualizado) VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(proveedor) DO UPDATE SET clave = excluded.clave, modelo = excluded.modelo, base_url = excluded.base_url, actualizado = datetime('now')`)
    .run(prov, clavePersistida, probado.modelo, probado.baseUrl);
  db.prepare("UPDATE ia_config SET proveedor = ?, actualizado = datetime('now') WHERE id = 1").run(prov);
  if (clave !== undefined || nuevaUrl !== undefined) limpiarCacheModelos(prov);
  return estado(db);
}

// ---------- «Corregir con IA»: el modelo corrige una ficha existente (y la pieza, si se revisa desde una pieza) ----------
function instruccionesRevision(ctx, conPieza, conTipo = true, lang = 'en') {
  return `Eres el asistente de un almacén personal de componentes de electrónica. Te paso ${conTipo ? 'la FICHA de un tipo de componente' : ''}
${conPieza ? `${conTipo ? 'y ' : ''}los datos de UNA pieza concreta${conTipo ? ' de ese tipo' : ' (todavía sin tipo)'} ` : ''}tal como están guardados, y quizá una foto y lo que el usuario quiere que revises.
Devuelve ${conTipo ? 'la ficha' : ''}${conPieza ? `${conTipo ? ' y ' : ''}la pieza` : ''} COMPLETA y corregida. ${reglaIdioma(lang)}

Reglas:
- Corrige errores y completa lo que falte, pero NO cambies lo que ya está bien ni reescribas por estilo: cada cambio
  tiene que tener un motivo y aparecer en "motivos" (campo y motivo en una frase).
- Si el usuario pide algo concreto, céntrate en eso.
- Pines: "pin" es el nombre serigrafiado; "uso" en 2–4 palabras; la función tiene que ser uno de estos ids:
  ${ctx.funciones.map((f) => `${f.id} = ${f.nombre}`).join(' · ')}.
  UN pin por entrada (nunca «GPIO 16 · 17» ni «GPIO 32–39»). Si un pin sirve para dos cosas, es una sola entrada: su
  uso principal en "uso" y lo demás en "nota" («También: UART2 RX», «Solo entrada»); "nota" vacía si no hay nada.
  Si la ficha guardada tiene varios pines en una fila, sepáralos.
- "datos" del tipo: lo que es igual en todas las piezas del tipo. ${conPieza ? '"datos_pieza": lo propio de esta pieza.' : ''}
  Clave corta y valor concreto; no repitas lo que ya dicen los pines. Nada de «no aplica» ni «desconocido».${conPieza ? `
- "notas" son las notas PERSONALES del usuario sobre su pieza, escritas por él. No las reescribas ni pongas en ellas
  descripciones de la pieza o de la foto. Solo puedes quitar lo que esta revisión deja resuelto (una duda como
  «confírmalo»), manteniendo el resto con sus palabras; si no queda nada útil, déjalas vacías. Lo que averigües va
  a la ficha o a "datos_pieza", no a las notas.` : ''}
- Escribe como una hoja de datos: nunca hables de «la foto» ni de lo que se ve en ella en los textos que se guardan.${conPieza ? `
- Nombre de la pieza: si no la identifica bien (falta el modelo o la variante, o es erróneo), corrígelo: corto y concreto.
- Tipo de la pieza (pieza.tipo_existente / pieza.tipo_nuevo): si el tipo que tiene es el correcto, repite su id en
  tipo_existente y deja tipo_nuevo a null. Si es de OTRO tipo de la lista (o no tiene ninguno), pon ese id en
  tipo_existente. Si no encaja ninguno, pon tipo_existente a null y describe el tipo nuevo en tipo_nuevo con su ficha
  completa (mismas reglas que la ficha: no inventes pines ni tensiones). Si cambias el tipo, deja la ficha del tipo
  actual tal cual: no es la de esta pieza.
- Tipos que ya existen (id = nombre): ${ctx.tipos.map((t) => `${t.id} = ${t.nombre}`).join(' · ')}` : ''}
- En "motivos", "campo" es uno de: ficha.nombre, ficha.categoria, ficha.resumen, ficha.voltaje, ficha.interfaz,
  ficha.alias, ficha.pines, ficha.datos, ficha.ojo${conPieza ? ', pieza.nombre, pieza.tipo, pieza.notas, pieza.datos' : ''}.
- NO INVENTES: si no estás seguro de un pinout, una tensión o un dato, déjalo como está y pregúntalo en "dudas"
  (preguntas cortas que el usuario pueda contestar). Un pinout o una tensión inventados pueden quemar una placa.
${GUIA_OPCIONES}
- Categorías: ${ctx.categorias.map((c) => `${c.id} = ${c.nombre}`).join(' · ')}
- Textos cortos y llanos, sin emojis.
- Un texto que ya dice lo correcto no se cambia por escribirlo de otra manera (mayúsculas, puntuación, sinónimos, orden).

${guiaEstilo(ctx.estilo)}`;
}

function esquemaRevision(ctx, conPieza, conTipo = true) {
  const dato = z.object({dato: z.string(), valor: z.string()});
  const ficha = z.object({
    nombre: z.string(), categoria: z.enum(ctx.categorias.map((c) => c.id)), resumen: z.string(), voltaje: z.string(),
    interfaz: z.array(z.string()), alias: z.array(z.string()),
    pines: z.array(z.object({pin: z.string().describe('UN solo pin'), uso: z.string(), funcion: z.enum(ctx.funciones.map((f) => f.id)), nota: z.string().describe('Algo más de ese pin, o vacío')})),
    datos: z.array(dato), ojo: z.string(),
  });
  const forma = {
    motivos: z.array(z.object({campo: z.string(), motivo: z.string()})),
    dudas: z.array(DUDA),
    confianza: z.enum(['alta', 'media', 'baja']),
  };
  if (conTipo) forma.tipo = ficha;
  if (conPieza) forma.pieza = z.object({nombre: z.string(), notas: z.string(), datos_pieza: z.array(dato),
    tipo_existente: (ctx.tipos.length ? z.enum(ctx.tipos.map((t) => t.id)) : z.string()).nullable().describe('id del tipo correcto de la lista, o null'),
    tipo_nuevo: ficha.nullable().describe('ficha del tipo nuevo si no encaja ninguno, o null')});
  return z.object(forma);
}

// la ficha y la pieza en la forma del esquema (pines y datos como objetos), para dárselas al modelo
const fichaSalida = (f) => ({nombre: f.nombre, categoria: f.categoria, resumen: f.resumen, voltaje: f.voltaje, interfaz: f.interfaz, alias: f.alias,
  pines: f.pines.map(([pin, uso, funcion, nota]) => ({pin, uso, funcion, nota: nota || ''})), datos: f.datos.map(([dato, valor]) => ({dato, valor})), ojo: f.ojo});

// pide la revisión y devuelve {propuesta: {objetivo, actual, nueva, cambios, motivos, dudas, confianza, coste}, modelo}
async function proponerRevision(db, entrada, foto, sesion, mas = {}) {
  const {m, clave, baseUrl, proveedor} = await modeloElegido(db, entrada.modelo, entrada.proveedor);
  const {diferencias, estadoActual} = await import('./revision.mjs');
  const obj = entrada.objetivo;
  const actual = estadoActual(db, obj);
  if (!actual.tipo && !actual.pieza) throw new Error('Lo que había que corregir ya no existe');
  const conPieza = !!actual.pieza, conTipo = !!actual.tipo;
  const ctx = contexto(db);
  const datosTexto = JSON.stringify({ficha: actual.tipo ? fichaSalida(actual.tipo) : null,
    pieza: conPieza ? {nombre: actual.pieza.nombre, tipo_actual: actual.pieza.tipo_id || null, notas: actual.pieza.notas,
      datos_pieza: actual.pieza.datos_pieza.map(([dato, valor]) => ({dato, valor}))} : undefined});
  // vueltas anteriores: lo que preguntó el modelo y lo que contestó el usuario (para rehacer las correcciones con eso)
  let antes = (foto && m.vision ? 1 + arr(mas.extra).length : 0); // fotos que van delante de las de cada vuelta
  const vueltas = arr(entrada.rondas).map((r) => { const base = antes; antes += m.vision ? arr(r.fotos).length : 0; return [...arr(r.respuestas).map((x) =>
    `- Preguntaste «${x.duda}» → ${x.respuesta || 'te lo enseño en una foto'}${x.fotos?.length && m.vision ? ` (es la foto nº ${x.fotos.map((n) => base + n).join(' y ')} de las que te mando)` : ''}`),
    ...(r.extra ? [`- Además: ${r.extra}`] : []), ...(r.fotos?.length && m.vision ? [`- Te mando ${r.fotos.length === 1 ? 'una foto más' : `${r.fotos.length} fotos más`}.`] : [])].join('\n'); }).filter(Boolean);
  const respuestas = vueltas.length ? `Respuestas a tus dudas de antes (tenlas en cuenta y no vuelvas a preguntarlas):\n${vueltas.join('\n')}\n\n` : '';
  const contenido = [{type: 'text', text: `${entrada.texto ? `Lo que quiero que revises: ${entrada.texto}\n\n` : 'Revisa la ficha entera.\n\n'}${respuestas}Lo que hay guardado:\n${datosTexto}`}];
  // la foto (y las otras que mandó el usuario al pedirla), y después las que añadió al contestar las dudas, en orden
  if (foto && m.vision) contenido.push(parteFoto(foto), ...arr(mas.extra).map(parteFoto));
  if (m.vision) contenido.push(...arr(mas.rondas).flat().map(parteFoto));
  let error, nivel = nivelRazonar(db), sinRazonar = false, mActual = m, formatos = 0;
  for (let paso = 1; paso <= 4; paso++) {
    const opts = opcionesLlamada(mActual, nivel, {sinRazonar});
    try {
      const r = await llamar(mActual, {clave, baseUrl}, sesion, {system: instruccionesRevision(ctx, conPieza, conTipo, idiomaDe(db)), messages: [{role: 'user', content: contenido}],
        schema: esquemaRevision(ctx, conPieza, conTipo), name: 'revision', description: 'Ficha corregida'}, nivel, {sinRazonar});
      const o = r.salida;
      if (!o.tipo && !o.pieza) throw new SinFormato(JSON.stringify(o), r.uso); // sin formato fijo: ni ficha ni pieza
      // la ficha propuesta pasa por la misma limpieza que un alta (categorías y funciones válidas, longitudes, «no aplica»…)
      const limpia = normalizar(db, {nombre: o.tipo?.nombre || 'x', tipo_nuevo: o.tipo || null, datos_pieza: o.pieza?.datos_pieza, dudas: o.dudas, confianza: o.confianza});
      // tipo de la pieza: a otro que ya existe, o uno nuevo (que se crea al aplicar); null = se queda como está
      let tipoPieza = null;
      if (conPieza) {
        const tp = normalizar(db, {nombre: 'x', tipo_existente: o.pieza?.tipo_existente || null, tipo_nuevo: o.pieza?.tipo_existente ? null : o.pieza?.tipo_nuevo || null});
        limpia.dudas.push(...tp.dudas.filter((d) => !limpia.dudas.includes(d)));
        if (tp.tipo_existente && tp.tipo_existente !== (actual.pieza.tipo_id || null)) tipoPieza = {existente: tp.tipo_existente};
        else if (!tp.tipo_existente && tp.tipo_nuevo) tipoPieza = {nuevo: tp.tipo_nuevo};
      }
      const nueva = {
        tipo: actual.tipo && o.tipo && limpia.tipo_nuevo ? {...actual.tipo, ...limpia.tipo_nuevo} : actual.tipo,
        pieza: conPieza ? {nombre: txt(o.pieza?.nombre, 200) || actual.pieza.nombre, notas: String(o.pieza?.notas ?? actual.pieza.notas).slice(0, 2000),
          datos_pieza: limpia.datos_pieza, tipo: tipoPieza} : undefined,
      };
      const categorias = Object.fromEntries(ctx.categorias.map((c) => [c.id, c.nombre]));
      const funciones = Object.fromEntries(ctx.funciones.map((f) => [f.id, f.nombre]));
      return {
        modelo: mActual.id,
        propuesta: {
          objetivo: obj, cambios: diferencias(actual, nueva, {categorias, funciones, tipos: Object.fromEntries(ctx.tipos.map((t) => [t.id, t.nombre]))}),
          motivos: arr(o.motivos).map((x) => ({campo: txt(x.campo, 60), motivo: txt(x.motivo, 300)})).filter((x) => x.motivo).slice(0, 20),
          dudas: limpia.dudas, opciones: limpia.opciones, confianza: limpia.confianza, coste: coste(mActual, r.uso),
        },
      };
    } catch (e) {
      error = e;
      if (rechazaPensar(e, opts)) { console.warn(`[ia] ${mActual.id}: no admite razonar «${nivel}»; se repite sin razonamiento`); sinRazonar = true; continue; }
      if (rechazaEstructurada(e, mActual)) { console.warn(`[ia] ${mActual.id}: no admite salida estructurada; se repite pidiendo JSON en texto`); mActual = {...mActual, estructurada: false}; continue; }
      if (!reintentable(e) || ++formatos >= 2) break;
      if (e instanceof SinRespuesta) { anotarSinRespuesta(mActual, e, formatos); continue; }
      console.warn(`[ia] ${mActual.id}: revisión con formato no válido (intento ${formatos}): ${txt(e.cause?.message || e.message, 300)}`);
      console.warn(`[ia] ${mActual.id}: texto devuelto: ${txt(e.text, 800) || '(vacío)'}`);
    }
  }
  throw new Error(explicarError(error, proveedor));
}

// ---------- foto con varias piezas: el modelo dice qué piezas hay y dónde está cada una ----------
// Solo las separa (nombre aproximado y recuadro). La ficha de cada una sale después, con su propio recorte, por el
// camino de siempre («alta»): así cada pieza se identifica de cerca y el usuario confirma una a una o todas juntas.
export const MAX_DETECTADAS = 40;
const instruccionesDetectar = (lang = 'en') => `Eres el asistente de un almacén personal de componentes de electrónica. El usuario te enseña UNA foto con VARIAS
piezas (módulos, sensores, placas, pasivos, cables, tornillería…) para darlas de alta. Di qué piezas hay y dónde está cada una.
${reglaIdioma(lang)}

Reglas:
- Una entrada por cada pieza distinta. Piezas iguales que están juntas (un montón de resistencias iguales, una tira de
  pines) son UNA entrada con su "cantidad". Dos piezas iguales separadas en la foto: una entrada con cantidad 2 y el
  recuadro de la que mejor se vea.
- "nombre": lo que se pueda decir con seguridad mirando la foto («Módulo ultrasonidos HC-SR04», «Placa azul de 4 pines
  sin identificar»). No inventes modelos: si no se lee, descríbela.
- "descripcion": una frase con lo que se ve y ayude a identificarla después (serigrafía, color, número de pines, conector).
- Recuadro de la pieza en milésimas de la imagen (enteros de 0 a 1000): "x" e "y" son la esquina de arriba a la
  izquierda, "ancho" y "alto" su tamaño. Ajustado a la pieza entera, con sus pines.
- No cuentes el fondo, la mesa, las manos ni las sombras. Como mucho ${MAX_DETECTADAS} piezas: si hay más, las más claras.
- "dudas": como mucho 3 frases cortas si algo de la foto impide separarlas bien (piezas tapadas, foto movida).
- Textos cortos y llanos, sin emojis.`;
const esquemaDetectar = z.object({
  piezas: z.array(z.object({nombre: z.string(), descripcion: z.string(), cantidad: z.number().nullable(),
    x: z.number(), y: z.number(), ancho: z.number(), alto: z.number()})),
  dudas: z.array(z.string()),
});
// limpia lo que devuelve el modelo: recuadros dentro de la imagen (en milésimas), nombres con tope, sin entradas vacías
function normalizarDeteccion(o) {
  const lista = arr(Array.isArray(o) ? o : o?.piezas).filter((p) => p && typeof p === 'object');
  // algunos modelos dan fracciones (0–1) aunque se les pidan milésimas
  const nums = lista.flatMap((p) => [p.x, p.y, p.ancho, p.alto].map(Number)).filter(Number.isFinite);
  const escala = nums.length && Math.max(...nums) <= 1 ? 1000 : 1;
  const piezas = lista.map((p) => {
    const nombre = txt(p.nombre, 200);
    if (!nombre) return null;
    const [x, y, an, al] = [p.x, p.y, p.ancho ?? p.width, p.alto ?? p.height].map((v) => Math.round(Number(v) * escala));
    const x0 = Math.min(1000, Math.max(0, x)), y0 = Math.min(1000, Math.max(0, y));
    const ancho = Math.min(1000 - x0, an), alto = Math.min(1000 - y0, al);
    const cant = Number(p.cantidad);
    return {nombre, descripcion: txt(p.descripcion, 300),
      cantidad: p.cantidad != null && Number.isFinite(cant) && cant >= 1 ? Math.min(99999, Math.round(cant)) : null,
      caja: [x0, y0, ancho, alto].every(Number.isFinite) && ancho >= 10 && alto >= 10 ? {x: x0, y: y0, ancho, alto} : null}; // sin recuadro: la foto entera
  }).filter(Boolean).slice(0, MAX_DETECTADAS);
  return {piezas, dudas: arr(o?.dudas).map((d) => txt(d, 300)).filter(Boolean).slice(0, 5)};
}
async function detectar(db, entrada, foto, sesion) {
  const {m, clave, baseUrl, proveedor} = await modeloElegido(db, entrada.modelo, entrada.proveedor);
  if (!m.vision) throw new Error(`${m.nombre} no ve fotos: para separar las piezas de una foto elige un modelo que las entienda.`);
  if (!foto) throw new Error('Falta la foto');
  const contenido = [{type: 'text', text: entrada.texto ? `Lo que sé de estas piezas: ${entrada.texto}` : 'Separa las piezas de la foto.'},
    {type: 'file', mediaType: 'image/jpeg', data: {type: 'data', data: foto}}];
  let error, nivel = nivelRazonar(db), sinRazonar = false, mActual = m, formatos = 0;
  for (let paso = 1; paso <= 4; paso++) {
    const opts = opcionesLlamada(mActual, nivel, {sinRazonar});
    try {
      const r = await llamar(mActual, {clave, baseUrl}, sesion, {system: instruccionesDetectar(idiomaDe(db)), messages: [{role: 'user', content: contenido}], schema: esquemaDetectar,
        name: 'piezas', description: 'Las piezas que hay en la foto y dónde está cada una'}, nivel, {sinRazonar});
      const d = normalizarDeteccion(r.salida);
      if (!d.piezas.length) throw new Error('El modelo no ha encontrado piezas en la foto. Prueba con otra foto (más cerca y con luz) o con otro modelo.');
      return {propuesta: {...d, coste: coste(mActual, r.uso)}, modelo: mActual.id};
    } catch (e) {
      error = e;
      if (rechazaPensar(e, opts)) { sinRazonar = true; continue; }
      if (rechazaEstructurada(e, mActual)) { mActual = {...mActual, estructurada: false}; continue; }
      if (!reintentable(e) || ++formatos >= 2) break;
      if (e instanceof SinRespuesta) { anotarSinRespuesta(mActual, e, formatos); continue; }
      console.warn(`[ia] ${mActual.id}: detección con formato no válido (intento ${formatos}): ${txt(e.cause?.message || e.message, 300)}`);
      const d = normalizarDeteccion(extraerJson(e.text)); // rescate: casi lo pedido
      if (d.piezas.length) return {propuesta: {...d, coste: coste(mActual, e.usage)}, modelo: mActual.id};
    }
  }
  throw new Error(explicarError(error, proveedor));
}

// ejecuta una tarea ya creada (estado 'pendiente'): alta, revisión o detección; deja 'propuesta' o 'error'. No lanza excepciones.
export async function ejecutarAlta(db, fotosDir, id) {
  const t = db.prepare('SELECT * FROM ia_tareas WHERE id = ?').get(id);
  const entrada = JSON.parse(t.entrada);
  try {
    const foto = entrada.foto ? await readFile(`${fotosDir}/${entrada.foto}`) : null;
    // las otras fotos del principio y las de cada respuesta (si alguna ya no está, se sigue sin ella)
    const leer = (lista) => Promise.all(arr(lista).map((n) => readFile(`${fotosDir}/${n}`).catch(() => null))).then((l) => l.filter(Boolean));
    const mas = {extra: await leer(entrada.fotos_extra), rondas: await Promise.all(arr(entrada.rondas).map((r) => leer(r.fotos)))};
    const {propuesta, modelo} = t.clase === 'detectar' ? await detectar(db, entrada, foto, `circuitbin-tarea-${id}`)
      : t.clase === 'revisar' ? await proponerRevision(db, entrada, foto, `circuitbin-tarea-${id}`, mas)
      : await proponer(db, entrada, foto, `circuitbin-tarea-${id}`, mas);
    db.prepare("UPDATE ia_tareas SET estado = 'propuesta', propuesta = ?, modelo = ?, error = NULL WHERE id = ? AND estado = 'pendiente'")
      .run(JSON.stringify(propuesta), modelo, id);
  } catch (e) {
    console.error(`[ia] tarea ${id}:`, e.message);
    db.prepare("UPDATE ia_tareas SET estado = 'error', error = ?, modelo = ? WHERE id = ? AND estado = 'pendiente'")
      .run(txt(e.message, 500), entrada.modelo || config(db, entrada.proveedor).modelo, id);
  }
}

// al arrancar: una tarea que quedó 'pendiente' es que el servidor se reinició a mitad
export function cerrarInterrumpidas(db) {
  db.prepare("UPDATE ia_tareas SET estado = 'error', error = 'Interrumpida: el servidor se reinició mientras el modelo pensaba' WHERE estado = 'pendiente'").run();
}
