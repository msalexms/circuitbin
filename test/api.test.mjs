// La API de verdad: arranca server/index.mjs con una base de datos nueva en una carpeta temporal y un puerto libre
// (la IA apunta a una dirección cerrada: ninguna prueba llama a un modelo)
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer as createHttpServer} from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

let dir, srv, base;
const puertoLibre = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const {port} = s.address(); s.close(() => ok(port)); }); });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'circuitbin-'));
  const mockClaude = join(dir, 'claude-mock.mjs');
  writeFileSync(mockClaude, `
    import {readFileSync} from 'node:fs';
    if (process.argv.includes('--version')) { console.log('2.1.336 (Claude Code)'); process.exit(0); }
    const evt = JSON.parse(readFileSync(0, 'utf8').trim());
    const txt = (evt.message?.content || []).find((p) => p.type === 'text')?.text || '';
    if (txt.includes('Responde solo: ok')) {
      console.log(JSON.stringify({type: 'result', is_error: false, result: 'ok'}));
      process.exit(0);
    }
    const resp = {
      nombre: 'Resistencia 220 Ω',
      tipo_existente: null,
      tipo_nuevo: {nombre: 'Resistencia 220 Ω', categoria: 'pasivo', resumen: 'Resistencia axial de 220 Ω.', voltaje: '', interfaz: [], alias: [], pines: [], datos: [], ojo: ''},
      datos_pieza: [],
      cantidad: 1,
      dudas: [],
      confianza: 'alta',
    };
    console.log(JSON.stringify({type: 'result', is_error: false, result: JSON.stringify(resp), usage: {input_tokens: 90, output_tokens: 35}}));
  `);
  const port = await puertoLibre();
  base = `http://127.0.0.1:${port}`;
  srv = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
    env: {...process.env, CIRCUITBIN_DATA: dir, AMS_LAB_DATA: dir, PORT: String(port), IA_BASE: 'http://127.0.0.1:9', IA_CLAVE: '', IA_MODELO: '', IA_CLAUDE_BIN: mockClaude},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let salida = '';
  srv.stdout.on('data', (d) => (salida += d));
  srv.stderr.on('data', (d) => (salida += d));
  for (let i = 0; i < 100; i++) { // hasta 10 s
    try { if ((await fetch(`${base}/salud`)).ok) return; } catch {}
    if (srv.exitCode != null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`el servidor no arranca:\n${salida}`);
});
after(async () => {
  if (srv && srv.exitCode == null) { const fin = new Promise((r) => srv.once('exit', r)); srv.kill(); await fin; }
  rmSync(dir, {recursive: true, force: true, maxRetries: 5});
});

// petición: devuelve {status, body} (body = JSON si lo es)
async function pedir(metodo, ruta, cuerpo, cabeceras = {}) {
  const r = await fetch(base + ruta, {method: metodo, headers: {'content-type': 'application/json', ...cabeceras},
    body: cuerpo === undefined ? undefined : typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo)});
  const texto = await r.text();
  let body = texto;
  try { body = JSON.parse(texto); } catch {}
  return {status: r.status, body};
}
const ok = async (metodo, ruta, cuerpo, esperado = 200) => {
  const r = await pedir(metodo, ruta, cuerpo);
  assert.equal(r.status, esperado, `${metodo} ${ruta} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

test('salud, datos y la página con su import map', async () => {
  assert.equal((await pedir('GET', '/salud')).body, 'ok');
  const d = await ok('GET', '/api/datos');
  assert.ok(Array.isArray(d.componentes) && d.componentes.length > 0);
  assert.ok(Object.keys(d.tipos).length > 0);
  const html = (await pedir('GET', '/')).body;
  assert.match(html, /<script type="importmap">/);
  assert.match(html, /js\/app\.js\?v=[0-9a-f]{10}/);
  assert.equal((await fetch(`${base}/js/base.js`)).status, 200);
});

test('una pieza: alta, cantidad, edición, historial, borrar y deshacer', async () => {
  const c = await ok('POST', '/api/componentes', {nombre: 'Pieza de prueba', cantidad: 2, ubicacion: 'Caja de pruebas'}, 201);
  assert.equal(c.cantidad, 2);
  assert.equal((await ok('POST', `/api/componentes/${c.id}/ajuste`, {delta: 3})).cantidad, 5);
  assert.equal((await ok('POST', `/api/componentes/${c.id}/ajuste`, {delta: -9})).cantidad, 0, 'nunca baja de 0');
  assert.equal((await ok('PATCH', `/api/componentes/${c.id}`, {notas: 'apuntes', revisar: true})).notas, 'apuntes');

  const hist = await ok('GET', '/api/auditoria');
  const deEsta = (hist.filas || hist).filter((f) => f.objeto === 'pieza' && String(f.objeto_id ?? f.id_objeto ?? f.objetoId) === String(c.id));
  assert.ok(deEsta.length >= 3, `el historial apunta los cambios (${deEsta.length})`);

  const borrada = await ok('DELETE', `/api/componentes/${c.id}`);
  assert.ok(borrada.deshacer);
  assert.ok(!(await ok('GET', '/api/datos')).componentes.some((x) => x.id === c.id));
  const vuelta = await ok('POST', '/api/componentes/restaurar', {token: borrada.deshacer});
  assert.equal((await ok('GET', '/api/datos')).componentes.find((x) => x.id === vuelta.id)?.nombre, 'Pieza de prueba');
  assert.equal((await pedir('POST', '/api/componentes/restaurar', {token: borrada.deshacer})).status >= 400, true, 'un token solo vale una vez');
});

test('un proyecto: crear, estado, tareas y borrar', async () => {
  const p = await ok('POST', '/api/proyectos', {nombre: 'Proyecto de prueba'}, 201);
  assert.equal((await ok('PATCH', `/api/proyectos/${p.id}`, {estado: 'en_marcha'})).estado, 'en_marcha');
  const conTarea = await ok('POST', `/api/proyectos/${p.id}/tareas`, {texto: 'Soldar'}, 201);
  const tarea = conTarea.tareas.find((x) => x.texto === 'Soldar');
  assert.ok(tarea);
  assert.equal((await ok('PATCH', `/api/proyectos/${p.id}/tareas/${tarea.id}`, {columna: 'hecho'})).tareas.find((x) => x.id === tarea.id).columna, 'hecho');
  await ok('DELETE', `/api/proyectos/${p.id}`);
  assert.equal((await pedir('GET', `/api/proyectos/${p.id}`)).status, 404);
});

test('ajustes: solo valores válidos', async () => {
  assert.equal((await pedir('PUT', '/api/ajustes/tema', {valor: 'rosa'})).status, 400);
  assert.equal((await pedir('PUT', '/api/ajustes/inventado', {valor: 'x'})).status, 404);
  assert.deepEqual(await ok('PUT', '/api/ajustes/tema', {valor: 'noche'}), {clave: 'tema', valor: 'noche'});
});

test('errores: ruta desconocida, método que no toca, JSON roto, dirección rota y datos que faltan', async () => {
  assert.deepEqual(await pedir('GET', '/api/nada'), {status: 404, body: {error: 'Ruta no encontrada'}});
  const id = (await ok('GET', '/api/datos')).componentes[0].id;
  assert.equal((await pedir('GET', `/api/componentes/${id}`)).status, 404, 'GET de una pieza no es una ruta');
  assert.equal((await pedir('PUT', '/api/componentes', {nombre: 'x'})).status, 404);
  assert.equal((await pedir('POST', '/api/componentes', '{roto')).status, 400);
  assert.equal((await pedir('POST', '/api/componentes', {cantidad: 1})).status, 400, 'sin nombre');
  assert.equal((await pedir('POST', '/api/componentes', {nombre: 'x', tipo: 'no-existe'})).status, 400);
  assert.equal((await pedir('PATCH', '/api/componentes/999999', {notas: 'x'})).status, 404);
  assert.equal((await pedir('GET', '/api/%E0%A4%A')).status, 400);
  assert.equal((await pedir('GET', '/../server/index.mjs')).status === 200, false);
});

test('la IA sin clave avisa en vez de llamar a nadie', async () => {
  const r = await pedir('POST', '/api/ia/alta', {texto: 'un LED rojo'});
  assert.equal(r.status, 503, JSON.stringify(r.body)); // servicio no disponible: falta la clave
  assert.match(r.body.error, /clave/);
  assert.equal((await ok('GET', '/api/ia/config')).activa, false);
});

test('proveedor compatible (Ollama/local): detectar modelos, guardar sin/con clave, ocultar clave y quitar', async (t) => {
  let ultimaAuth = null;
  const mock = createHttpServer((req, res) => {
    ultimaAuth = req.headers.authorization || null;
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({data: [{id: 'mock-vision', name: 'Mock Vision'}, {id: 'otro-modelo'}]}));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let cuerpo = '';
      req.on('data', (c) => (cuerpo += c)).on('end', () => {
        const b = JSON.parse(cuerpo || '{}');
        const texto = JSON.stringify(b.messages || []);
        const contenido = /Responde solo: ok/.test(texto)
          ? 'ok'
          : JSON.stringify({nombre: 'LED rojo 5 mm', tipo_existente: 'led', tipo_nuevo: null, datos_pieza: [], cantidad: 1, dudas: [], confianza: 'alta'});
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({
          id: 'cmpl-mock', object: 'chat.completion', created: 1, model: b.model,
          choices: [{index: 0, message: {role: 'assistant', content: contenido}, finish_reason: 'stop'}],
          usage: {prompt_tokens: 10, completion_tokens: 5, total_tokens: 15},
        }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  t.after(() => mock.close());
  const mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;

  // URL no válida → 400
  assert.equal((await pedir('PUT', '/api/ia/config', {proveedor: 'compatible', base_url: 'ftp://mal/v1', modelo: 'x'})).status, 400);
  assert.equal((await pedir('POST', '/api/ia/modelos', {proveedor: 'compatible', base_url: 'file:///etc/passwd'})).status, 400);

  // Detectar modelos sin guardar nada todavía
  const detectados = await ok('POST', '/api/ia/modelos', {proveedor: 'compatible', base_url: mockUrl});
  assert.equal(detectados.some((m) => m.id === 'mock-vision'), true);

  // Guardar compatible sin clave
  const c1 = await ok('PUT', '/api/ia/config', {proveedor: 'compatible', base_url: mockUrl, modelo: 'mock-vision'});
  assert.equal(c1.activa, true);
  assert.equal(c1.proveedor, 'compatible');
  assert.equal(c1.modelo, 'mock-vision');
  assert.equal(c1.clave, null);
  assert.equal(ultimaAuth, null);

  // Alta real contra el servidor compatible simulado
  const tarea = await pedir('POST', '/api/ia/alta', {texto: 'un LED rojo'});
  assert.equal(tarea.status, 202);
  let estadoTarea = tarea.body;
  for (let i = 0; i < 40 && estadoTarea.estado === 'pendiente'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    estadoTarea = await ok('GET', `/api/ia/tareas/${tarea.body.id}`);
  }
  assert.equal(estadoTarea.estado, 'propuesta', estadoTarea.error);
  assert.equal(estadoTarea.propuesta.nombre, 'LED rojo 5 mm');
  assert.equal(estadoTarea.propuesta.coste, null);
  await ok('POST', `/api/ia/tareas/${tarea.body.id}/descartar`);

  // Guardar compatible CON clave y comprobar que nunca se filtra en config, datos ni export
  const secreto = 'sk-secret-test-9876543210';
  const c2 = await ok('PUT', '/api/ia/config', {proveedor: 'compatible', base_url: mockUrl, modelo: 'mock-vision', clave: secreto});
  assert.equal(c2.clave, '…3210');
  assert.equal(ultimaAuth, `Bearer ${secreto}`);
  for (const ruta of ['/api/ia/config', '/api/datos', '/api/exportar']) {
    const res = await pedir('GET', ruta);
    assert.equal(res.status, 200);
    const raw = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    assert.equal(raw.includes(secreto), false, `${ruta} no debe exponer la clave`);
  }

  // Quitar configuración
  const c3 = await ok('PUT', '/api/ia/config', {proveedor: 'compatible', quitarConfig: true});
  assert.equal(c3.activa, false);
  assert.equal(c3.proveedores.compatible.configurada, false);
});

test('CLI local de suscripción (claude-cli): detección, modelos nuevos, alta y desactivar', async () => {
  const cfg = await ok('GET', '/api/ia/config');
  assert.equal(cfg.clis['claude-cli'].instalado, true);

  const mOpenai = await ok('GET', '/api/ia/modelos?proveedor=openai');
  const mGoogle = await ok('GET', '/api/ia/modelos?proveedor=google');
  assert.equal(mOpenai[0].id, 'gpt-6-luna');
  assert.equal(mGoogle[0].id, 'gemini-3.8-flash');

  const activado = await ok('PUT', '/api/ia/config', {proveedor: 'claude-cli', modelo: 'haiku'});
  assert.equal(activado.activa, true);
  assert.equal(activado.proveedor, 'claude-cli');
  assert.equal(activado.es_cli, true);
  assert.equal(activado.clave, null);

  const tarea = await pedir('POST', '/api/ia/alta', {texto: 'resistencia 220 ohm'});
  assert.equal(tarea.status, 202);
  let st = tarea.body;
  for (let i = 0; i < 60 && st.estado === 'pendiente'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    st = await ok('GET', `/api/ia/tareas/${tarea.body.id}`);
  }
  assert.equal(st.estado, 'propuesta', st.error);
  assert.equal(st.propuesta.nombre, 'Resistencia 220 Ω');
  assert.equal(st.propuesta.coste, null);
  await ok('POST', `/api/ia/tareas/${tarea.body.id}/descartar`);

  const off = await ok('PUT', '/api/ia/config', {proveedor: 'claude-cli', quitarConfig: true});
  assert.equal(off.activa, false);
});

// espera a que una tarea de la IA deje de estar «pendiente»
async function esperarTarea(id) {
  let st = await ok('GET', `/api/ia/tareas/${id}`);
  for (let i = 0; i < 100 && st.estado === 'pendiente'; i++) {
    await new Promise((r) => setTimeout(r, 50));
    st = await ok('GET', `/api/ia/tareas/${id}`);
  }
  return st;
}

test('proveedores sin configurar: no se aceptan consultas y las ya hechas avisan en vez de cambiar de proveedor', async () => {
  // sin ninguna IA activa, ni se mira el resto
  assert.equal((await pedir('POST', '/api/ia/alta', {texto: 'resistencia'})).status, 503);

  // con el CLI activo, pedir con OpenAI (sin configurar) no crea la tarea
  await ok('PUT', '/api/ia/config', {proveedor: 'claude-cli', modelo: 'haiku'});
  const sinCfg = await pedir('POST', '/api/ia/alta', {texto: 'resistencia', proveedor: 'openai', modelo: 'gpt-6-luna'});
  assert.equal(sinCfg.status, 400);
  assert.match(sinCfg.body.error, /OpenAI no está configurado/);

  // una consulta con el CLI y su modelo concreto; después se desactiva el CLI y se contesta a la propuesta
  const tarea = await pedir('POST', '/api/ia/alta', {texto: 'resistencia 220 ohm', modelo: 'sonnet'});
  assert.equal(tarea.status, 202);
  const st = await esperarTarea(tarea.body.id);
  assert.equal(st.estado, 'propuesta', st.error);
  assert.equal(st.proveedor, 'claude-cli');
  await ok('PUT', '/api/ia/config', {proveedor: 'claude-cli', quitarConfig: true});

  assert.equal((await pedir('POST', `/api/ia/tareas/${tarea.body.id}/responder`, {extra: 'Es de 1/4 W'})).status, 202);
  const st2 = await esperarTarea(tarea.body.id);
  assert.equal(st2.estado, 'error');
  assert.match(st2.error, /se pidió con Claude Code CLI \(modelo «sonnet»\), que ya no está configurado/);
});

test('el coste medio de cada modelo es el de su proveedor', async () => {
  const {DatabaseSync} = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'lab.db'));
  db.exec('PRAGMA busy_timeout = 3000');
  const ins = db.prepare("INSERT INTO ia_tareas (clase, entrada, estado, modelo, propuesta) VALUES ('alta', ?, 'descartada', 'claude-haiku-5-5', ?)");
  ins.run(JSON.stringify({texto: 'a', proveedor: 'anthropic'}), JSON.stringify({coste: {dolares: 0.01}}));
  ins.run(JSON.stringify({texto: 'b', proveedor: 'anthropic'}), JSON.stringify({coste: {dolares: 0.03}}));
  ins.run(JSON.stringify({texto: 'c'}), JSON.stringify({coste: {dolares: 0.5}})); // de antes de v11: OpenCode Go
  ins.run(JSON.stringify({texto: 'd', proveedor: 'openrouter'}), JSON.stringify({coste: {dolares: 0.9}}));
  db.close();

  const lista = await ok('GET', '/api/ia/modelos?proveedor=anthropic');
  const haiku = lista.find((m) => m.id === 'claude-haiku-5-5');
  assert.equal(haiku.coste_medio.consultas, 2);
  assert.ok(Math.abs(haiku.coste_medio.dolares - 0.02) < 1e-9);
});
