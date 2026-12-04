// normalizar(): lo que propone la IA se limpia antes de enseñarlo (sin llamar a ningún modelo)
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {abrir} from '../server/db.mjs';
import {detectarCli, estadoClis, llamarCli} from '../server/cli.mjs';
import {config, esfuerzoPara, estado, extraerJson, guardarConfig, normalizar, normalizarUrl, probar} from '../server/ia.mjs';
import {esClaveValida, esModeloValidoId, explicarError, listarModelos, resolverModelo} from '../server/proveedores.mjs';
import {APICallError} from 'ai';

let dir, db;
before(() => { dir = mkdtempSync(join(tmpdir(), 'circuitbin-')); db = abrir(dir, fileURLToPath(new URL('../seed', import.meta.url))); });
after(() => { db.close(); rmSync(dir, {recursive: true, force: true, maxRetries: 5}); });

const tipoNuevo = (extra = {}) => ({nombre: 'Sensor raro', categoria: 'sensor', resumen: 'Mide cosas', voltaje: '3v3', interfaz: ['i2c (0x3c)'], alias: [], pines: [], datos: {}, ojo: '', ...extra});

test('un tipo existente que no está en el catálogo se quita y queda como duda', () => {
  const p = normalizar(db, {nombre: 'Algo', tipo_existente: 'no-existe', confianza: 'alta'});
  assert.equal(p.tipo_existente, null);
  assert.ok(p.dudas.includes('El tipo «no-existe» no existe.'));
});

test('un tipo existente válido se conserva', () => {
  assert.equal(normalizar(db, {nombre: 'Mi ESP32', tipo_existente: 'esp32-wroom-devkit'}).tipo_existente, 'esp32-wroom-devkit');
});

test('ficha nueva: categoría desconocida → «otro», formato uniforme y un pin por fila', () => {
  const p = normalizar(db, {nombre: 'X', tipo_nuevo: tipoNuevo({categoria: 'inventada', pines: [['GPIO 16 · 17', 'UART2: RX · TX', 'bus', ''], {pin: 'GND', uso: 'masa', funcion: 'nada', nota: ''}]})});
  const n = p.tipo_nuevo;
  assert.equal(n.categoria, 'otro');
  assert.ok(p.dudas.some((d) => d.startsWith('Categoría «inventada» desconocida')));
  assert.equal(n.voltaje, '3,3 V');
  assert.deepEqual(n.interfaz, ['I2C (0x3c)']);
  assert.deepEqual(n.pines.map((x) => x[0]), ['GPIO 16', 'GPIO 17', 'GND']);
  assert.equal(n.pines[2][2], 'otro', 'una función que no existe pasa a «otro»');
});

test('las dudas quedan como textos y sus respuestas aparte (con 2 o más)', () => {
  const p = normalizar(db, {nombre: 'X', dudas: [{pregunta: '¿Qué tensión?', opciones: ['3,3 V', '5 V', '5 V']}, {pregunta: '¿Color?', opciones: ['rojo']}, 'Texto suelto', '']});
  assert.deepEqual(p.dudas, ['¿Qué tensión?', '¿Color?', 'Texto suelto']);
  assert.deepEqual(p.opciones, {'¿Qué tensión?': ['3,3 V', '5 V']});
});

test('cantidad: número entero entre 0 y 99999, o sin contar', () => {
  const c = (cantidad) => normalizar(db, {nombre: 'X', cantidad}).cantidad;
  assert.equal(c('5'), 5);
  assert.equal(c(2.6), 3);
  assert.equal(c(1e9), 99999);
  assert.equal(c(-1), null);
  assert.equal(c(''), null);
  assert.equal(c(null), null);
  assert.equal(c('muchas'), null);
});

test('confianza desconocida → «baja»; sin objeto → error', () => {
  assert.equal(normalizar(db, {nombre: 'X', confianza: 'total'}).confianza, 'baja');
  assert.throws(() => normalizar(db, null), /no es un objeto/);
});

test('extraerJson saca el objeto de una respuesta con texto y ```json', () => {
  assert.deepEqual(extraerJson('Claro:\n```json\n{"nombre": "LED"}\n```\nListo.'), {nombre: 'LED'});
  assert.equal(extraerJson('sin json'), null);
  assert.equal(extraerJson('{roto'), null);
});

test('validación de URLs, claves e identificadores de modelo', () => {
  assert.equal(normalizarUrl('  http://localhost:11434/v1/  '), 'http://localhost:11434/v1');
  assert.equal(normalizarUrl('https://api.example.com/v1///'), 'https://api.example.com/v1');
  assert.throws(() => normalizarUrl(''), /Falta la dirección/);
  assert.throws(() => normalizarUrl('ftp://localhost/v1'), /http:\/\/ o https:\/\//);
  assert.throws(() => normalizarUrl('file:///etc/passwd'), /http:\/\/ o https:\/\//);

  assert.equal(esClaveValida('openai', 'sk-proj-1234567890'), true);
  assert.equal(esClaveValida('openai', 'corta'), false);
  assert.equal(esClaveValida('openai', 'con espacios 123456'), false);
  assert.equal(esClaveValida('compatible', 'local'), true);
  assert.equal(esModeloValidoId('anthropic/claude-sonnet-4.5'), true);
  assert.equal(esModeloValidoId('qwen2.5vl:7b'), true);
  assert.equal(esModeloValidoId('con espacio'), false);
});

test('config() y estado(): aislamiento de variables de entorno y enmascarado de claves', (t) => {
  const prev = {p: process.env.IA_PROVEEDOR, c: process.env.IA_CLAVE, m: process.env.IA_MODELO, u: process.env.IA_URL};
  t.after(() => {
    for (const [k, v] of [['IA_PROVEEDOR', prev.p], ['IA_CLAVE', prev.c], ['IA_MODELO', prev.m], ['IA_URL', prev.u]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    db.prepare('DELETE FROM ia_proveedores').run();
    db.prepare('UPDATE ia_config SET proveedor = NULL WHERE id = 1').run();
  });

  process.env.IA_PROVEEDOR = 'opencode';
  process.env.IA_CLAVE = 'oc-env-secret-key-9999';
  assert.equal(config(db).proveedor, 'opencode');
  assert.equal(config(db).clave, 'oc-env-secret-key-9999');
  assert.equal(config(db, 'openai').clave, '');

  db.prepare('INSERT INTO ia_proveedores (proveedor, clave, modelo, base_url) VALUES (?, ?, ?, NULL)')
    .run('openai', 'sk-openai-secret-4321', 'gpt-4.1-mini');
  db.prepare('UPDATE ia_config SET proveedor = ? WHERE id = 1').run('openai');

  const act = config(db);
  assert.equal(act.proveedor, 'openai');
  assert.equal(act.clave, 'sk-openai-secret-4321');
  assert.equal(act.activa, true);

  const st = estado(db);
  const serializado = JSON.stringify(st);
  assert.equal(serializado.includes('sk-openai-secret-4321'), false);
  assert.equal(serializado.includes('oc-env-secret-key-9999'), false);
  assert.equal(st.clave, '…4321');
  assert.equal(st.proveedores.openai.clave, '…4321');
  assert.equal(st.proveedores.opencode.clave, '…9999');
});

test('esfuerzoPara() y explicarError() según el proveedor', () => {
  const m = {razona: true, esfuerzos: ['low', 'medium', 'high']};
  assert.equal(esfuerzoPara(m, 'poco'), 'low');
  assert.equal(esfuerzoPara(m, 'medio'), 'medium');
  assert.equal(esfuerzoPara(m, 'mucho'), 'high');
  assert.equal(esfuerzoPara({razona: false, esfuerzos: ['low']}, 'mucho'), null);

  const err401 = new APICallError({message: 'Unauthorized', url: 'https://x', requestBodyValues: {}, statusCode: 401, responseHeaders: {}, responseBody: '', isRetryable: false, data: {}});
  assert.match(explicarError(err401, 'openai'), /^OpenAI rechaza la clave/);
  assert.match(explicarError(err401, 'anthropic'), /^Anthropic rechaza la clave/);
  assert.match(explicarError(err401, 'google'), /^Google Gemini rechaza la clave/);

  const errRed = new TypeError('fetch failed');
  errRed.cause = {code: 'ECONNREFUSED'};
  assert.match(explicarError(errRed, 'compatible'), /No se pudo conectar con el servidor de IA/);
});

test('catálogos base actualizados con modelos recientes', async () => {
  const openai = await listarModelos('openai', {clave: '', forzar: true});
  const google = await listarModelos('google', {clave: '', forzar: true});
  const anthropic = await listarModelos('anthropic', {clave: '', forzar: true});
  assert.equal(openai[0].id, 'gpt-6-luna');
  assert.equal(google[0].id, 'gemini-3.8-flash');
  assert.equal(anthropic[0].id, 'claude-haiku-5-5');
});

test('CLIs locales: detección, env sin CLAUDECODE, imágenes, esquemas y errores de sesión', async (t) => {
  const cliDir = mkdtempSync(join(tmpdir(), 'circuitbin-cli-mock-'));
  const prev = {
    IA_CLAUDE_BIN: process.env.IA_CLAUDE_BIN,
    IA_CODEX_BIN: process.env.IA_CODEX_BIN,
    IA_GEMINI_BIN: process.env.IA_GEMINI_BIN,
    CLAUDECODE: process.env.CLAUDECODE,
  };
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    db.prepare('DELETE FROM ia_proveedores').run();
    db.prepare('UPDATE ia_config SET proveedor = NULL WHERE id = 1').run();
    rmSync(cliDir, {recursive: true, force: true, maxRetries: 5});
  });

  const claudeMock = join(cliDir, 'claude-mock.mjs');
  writeFileSync(claudeMock, `
    import {readFileSync} from 'node:fs';
    if (process.argv.includes('--version')) { console.log('2.1.336 (Claude Code)'); process.exit(0); }
    const linea = readFileSync(0, 'utf8').trim();
    const evt = JSON.parse(linea);
    const partes = evt.message?.content || [];
    const txt = partes.find((p) => p.type === 'text')?.text || '';
    if (txt.includes('Responde solo: ok')) {
      console.log(JSON.stringify({type: 'result', is_error: false, result: 'ok', usage: {input_tokens: 5, output_tokens: 2}}));
      process.exit(0);
    }
    const img = partes.find((p) => p.type === 'image');
    const resp = {
      nombre: 'Sensor DHT22',
      datos: {pin: 'DATA'},
      envLimpio: process.env.CLAUDECODE === undefined,
      tieneImagen: !!img?.source?.data,
    };
    console.log(JSON.stringify({type: 'result', is_error: false, result: JSON.stringify(resp), usage: {input_tokens: 100, output_tokens: 40}}));
  `);

  const codexMock = join(cliDir, 'codex-mock.mjs');
  writeFileSync(codexMock, `
    import {existsSync, readFileSync, writeFileSync} from 'node:fs';
    if (process.argv.includes('--version')) { console.log('codex-cli 0.99.0'); process.exit(0); }
    const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
    const outPath = arg('--output-last-message');
    const imgPath = arg('--image');
    const schemaPath = arg('--output-schema');
    const prompt = readFileSync(0, 'utf8');
    if (prompt.includes('Responde solo: ok')) { writeFileSync(outPath, 'ok', 'utf8'); process.exit(0); }
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
    const cerrado = schema.additionalProperties === false && schema.properties?.datos?.additionalProperties === false;
    const tieneImagen = !!imgPath && existsSync(imgPath) && readFileSync(imgPath).length > 0;
    writeFileSync(outPath, JSON.stringify({nombre: 'BME280', datos: {pin: 'SDA'}, cerrado, tieneImagen}), 'utf8');
  `);

  const geminiMock = join(cliDir, 'gemini-mock.mjs');
  writeFileSync(geminiMock, `
    import {existsSync, readFileSync} from 'node:fs';
    if (process.argv.includes('--version')) { console.log('0.35.0'); process.exit(0); }
    const prompt = readFileSync(0, 'utf8');
    if (prompt.includes('Responde solo: ok')) { console.log(JSON.stringify({response: 'ok'})); process.exit(0); }
    const tieneImagenCwd = prompt.includes('@foto-1.jpg') && existsSync('foto-1.jpg');
    // sin herramientas: política de administrador que lo deniega todo, sin extensiones y la carpeta marcada como de confianza
    const arg = (k) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
    const politica = arg('--admin-policy');
    const blindado = arg('-e') === 'none' && !!politica && existsSync(politica)
      && /toolName = "\\*"\\s*\\ndecision = "deny"/.test(readFileSync(politica, 'utf8'))
      && process.env.GEMINI_CLI_TRUST_WORKSPACE === 'true';
    console.log(JSON.stringify({
      response: JSON.stringify({nombre: 'ESP32 DevKit', datos: {pin: '3V3'}, tieneImagenCwd, blindado}),
      stats: {models: {'gemini-3.8-flash': {tokens: {prompt: 80, candidates: 30}}}},
    }));
  `);

  // una versión antigua que no conoce «-e none» ni «--admin-policy» (yargs en modo estricto)
  const geminiAntiguo = join(cliDir, 'gemini-antiguo.mjs');
  writeFileSync(geminiAntiguo, `
    import {readFileSync} from 'node:fs';
    if (process.argv.includes('--version')) { console.log('0.20.0'); process.exit(0); }
    if (process.argv.includes('--admin-policy')) { console.error('Unknown arguments: admin-policy, adminPolicy'); process.exit(1); }
    readFileSync(0, 'utf8');
    console.log(JSON.stringify({response: JSON.stringify({nombre: 'LM7805', datos: {pin: 'VIN'}})}));
  `);

  // la clave mal: como el CLI real, avisos y un volcado del error por stderr y al final el JSON del error
  const geminiClaveMal = join(cliDir, 'gemini-clave-mal.mjs');
  writeFileSync(geminiClaveMal, `
    if (process.argv.includes('--version')) { console.log('0.72.0'); process.exit(0); }
    console.error('Warning: True color (24-bit) support not detected.');
    console.error('Ripgrep is not available. Falling back to GrepTool.');
    console.error('_ApiError: {"error":{"code":400,"message":"API key not valid."}}');
    console.error(JSON.stringify({session_id: 'x', error: {type: 'Error', message: 'API key not valid. Please pass a valid API key.', code: 400}}, null, 2));
    process.exit(144);
  `);

  const claudeUnauth = join(cliDir, 'claude-unauth.mjs');
  writeFileSync(claudeUnauth, `
    if (process.argv.includes('--version')) { console.log('2.1.336 (Claude Code)'); process.exit(0); }
    console.error('Not logged in · Please run /login');
    process.exit(1);
  `);

  process.env.IA_CODEX_BIN = join(cliDir, 'no-existe.mjs');
  assert.equal((await detectarCli('codex-cli', {forzar: true})).instalado, false);

  process.env.IA_CLAUDE_BIN = claudeMock;
  process.env.IA_CODEX_BIN = codexMock;
  process.env.IA_GEMINI_BIN = geminiMock;
  process.env.CLAUDECODE = '1';

  const clis = await estadoClis({forzar: true});
  assert.equal(clis['claude-cli'].instalado, true);
  assert.equal(clis['claude-cli'].version, '2.1.336 (Claude Code)');
  assert.equal(clis['codex-cli'].instalado, true);
  assert.equal(clis['gemini-cli'].instalado, true);

  const st1 = await guardarConfig(db, {proveedor: 'claude-cli', modelo: 'haiku'});
  assert.equal(st1.activa, true);
  assert.equal(st1.proveedor, 'claude-cli');
  assert.equal(st1.es_cli, true);
  assert.equal(st1.clave, null);

  const schema = z.object({nombre: z.string(), datos: z.object({pin: z.string()})});
  const messages = [{role: 'user', content: [
    {type: 'text', text: 'Identifica'},
    {type: 'file', mediaType: 'image/jpeg', data: {type: 'data', data: Buffer.from([0xff, 0xd8, 0xff, 0xe0])}},
  ]}];

  const rClaude = await llamarCli({id: 'haiku', proveedor: 'claude-cli', razona: true, esfuerzos: ['low', 'medium', 'high']}, {system: 'sys', messages, schema}, 'poco');
  assert.deepEqual(JSON.parse(rClaude.text), {nombre: 'Sensor DHT22', datos: {pin: 'DATA'}, envLimpio: true, tieneImagen: true});
  assert.deepEqual(rClaude.uso, {inputTokens: 100, outputTokens: 40});

  const rCodex = await llamarCli({id: 'gpt-6.2-sol', proveedor: 'codex-cli', razona: true, esfuerzos: ['low', 'medium', 'high']}, {system: 'sys', messages, schema}, 'poco');
  assert.deepEqual(JSON.parse(rCodex.text), {nombre: 'BME280', datos: {pin: 'SDA'}, cerrado: true, tieneImagen: true});

  const mGemini = {id: 'gemini-3.8-flash', proveedor: 'gemini-cli', razona: false, esfuerzos: []};
  const rGemini = await llamarCli(mGemini, {system: 'sys', messages, schema}, 'poco');
  assert.deepEqual(JSON.parse(rGemini.text), {nombre: 'ESP32 DevKit', datos: {pin: '3V3'}, tieneImagenCwd: true, blindado: true});
  assert.deepEqual(rGemini.uso, {inputTokens: 80, outputTokens: 30});

  process.env.IA_GEMINI_BIN = geminiAntiguo;
  await detectarCli('gemini-cli', {forzar: true});
  const rAntiguo = await llamarCli(mGemini, {system: 'sys', messages, schema}, 'poco');
  assert.deepEqual(JSON.parse(rAntiguo.text), {nombre: 'LM7805', datos: {pin: 'VIN'}});

  process.env.IA_GEMINI_BIN = geminiClaveMal;
  await detectarCli('gemini-cli', {forzar: true});
  await assert.rejects(() => llamarCli(mGemini, {system: 'sys', messages, schema}, 'poco'), /Falta iniciar sesión en Gemini CLI/);
  process.env.IA_GEMINI_BIN = geminiMock;
  await detectarCli('gemini-cli', {forzar: true});

  process.env.IA_CLAUDE_BIN = claudeUnauth;
  await assert.rejects(() => probar({proveedor: 'claude-cli', modelo: 'haiku'}), /Falta iniciar sesión en Claude Code\. Ejecuta «claude auth login»/);
});

test('los CLI solo aceptan ids de modelo sin caracteres que interprete cmd.exe', async () => {
  assert.equal((await resolverModelo('claude-cli', 'claude-sonnet-5-5'))?.id, 'claude-sonnet-5-5');
  assert.equal((await resolverModelo('codex-cli', 'gpt-6-luna'))?.id, 'gpt-6-luna');
  for (const malo of ['x"&calc&"', 'x%PATH%', 'x|whoami', 'x^y', '-rf'])
    for (const prov of ['claude-cli', 'codex-cli', 'gemini-cli']) assert.equal(await resolverModelo(prov, malo), null, `${prov}: ${malo}`);
});

test('solo se reintenta sin razonar o sin esquema si el 400 habla de eso', async () => {
  const {APICallError} = await import('ai');
  const {rechazaPensar, rechazaEstructurada} = await import('../server/proveedores.mjs');
  const err = (statusCode, responseBody) => new APICallError({message: 'Bad Request', url: 'http://x', requestBodyValues: {}, statusCode, responseBody, isRetryable: false});
  const conOpciones = {providerOptions: {openai: {reasoningEffort: 'low'}}};
  const conEsquema = {estructurada: true};

  assert.equal(rechazaPensar(err(400, '{"error":{"message":"Unsupported parameter: \'reasoning_effort\'"}}'), conOpciones), true);
  assert.equal(rechazaPensar(err(400, '{"error":"thinking is not supported for this model"}'), conOpciones), true);
  assert.equal(rechazaPensar(err(400, ''), conOpciones), true); // sin explicación: se prueba
  assert.equal(rechazaPensar(err(400, '{"error":"Invalid image: could not decode"}'), conOpciones), false);
  assert.equal(rechazaPensar(err(401, 'reasoning'), conOpciones), false);
  assert.equal(rechazaPensar(err(400, 'reasoning'), {}), false); // no se pidió razonar
  assert.equal(rechazaPensar({lastError: err(400, 'thinking budget too large')}, conOpciones), true); // RetryError del SDK

  assert.equal(rechazaEstructurada(err(400, '{"error":"response_format json_schema is not supported"}'), conEsquema), true);
  assert.equal(rechazaEstructurada(err(422, '{"detail":"Invalid schema for function"}'), conEsquema), true);
  assert.equal(rechazaEstructurada(err(400, '{"error":{"message":"Invalid value for responseSchema"}}'), conEsquema), true);
  assert.equal(rechazaEstructurada(err(422, ''), conEsquema), true);
  assert.equal(rechazaEstructurada(err(400, '{"error":"Request too large: max 20MB"}'), conEsquema), false);
  assert.equal(rechazaEstructurada(err(400, 'json_schema'), {estructurada: false}), false);
});
