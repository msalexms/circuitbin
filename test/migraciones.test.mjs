// Base de datos: crear una nueva desde seed/ y migrar una v9 real (test/datos/v9.sql) al modelo actual, siempre en carpetas temporales
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {abrir, VERSION} from '../server/db.mjs';

const SEED = fileURLToPath(new URL('../seed', import.meta.url));
// carpeta temporal que se borra al acabar la prueba (antes se cierran sus bases de datos: en Windows, abiertas no se borran)
const carpeta = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'circuitbin-')), abiertas = [];
  t.after(() => { abiertas.forEach((db) => db.isOpen && db.close()); rmSync(dir, {recursive: true, force: true, maxRetries: 5}); });
  return {dir, abrir: () => { const db = abrir(dir, SEED); abiertas.push(db); return db; }};
};
const version = (db) => db.prepare('PRAGMA user_version').get().user_version;
const hay = (db, tipo, nombre) => !!db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(tipo, nombre);
const contar = (db, tabla) => db.prepare(`SELECT count(*) AS n FROM ${tabla}`).get().n;
const copiasPrevias = (dir) => (existsSync(join(dir, 'copias')) ? readdirSync(join(dir, 'copias')).filter((f) => f.startsWith('lab-antes-')) : []);

test('una base de datos nueva sale en la versión actual, con el catálogo básico y las piezas de ejemplo', (t) => {
  const db = carpeta(t).abrir();
  const seed = (f) => JSON.parse(readFileSync(join(SEED, f), 'utf8'));
  assert.equal(version(db), VERSION);
  assert.equal(contar(db, 'componentes'), seed('componentes.json').length);
  assert.ok(contar(db, 'tipos') >= Object.keys(seed('glosario.json')).length);
  assert.ok(!hay(db, 'table', 'historial'));
  assert.ok(hay(db, 'table', 'ia_proveedores'));
});

test('una v9 migra a la actual sin perder piezas, con copia previa y sin la tabla historial', (t) => {
  const c = carpeta(t);
  const vieja = new DatabaseSync(join(c.dir, 'lab.db'));
  vieja.exec(readFileSync(new URL('./datos/v9.sql', import.meta.url), 'utf8'));
  assert.equal(version(vieja), 9);
  const piezas = (db) => db.prepare('SELECT id, nombre, cantidad FROM componentes ORDER BY id').all().map((x) => ({...x}));
  const antes = piezas(vieja), tipos = contar(vieja, 'tipos'), auditoria = contar(vieja, 'auditoria');
  vieja.close();

  const db = c.abrir();
  assert.equal(version(db), VERSION);
  assert.deepEqual(piezas(db), antes);
  assert.equal(contar(db, 'tipos'), tipos);
  assert.ok(contar(db, 'auditoria') >= auditoria);
  assert.ok(!hay(db, 'table', 'historial'));
  for (const tr of ['historial_alta', 'historial_stock', 'historial_baja']) assert.ok(!hay(db, 'trigger', tr), tr);
  assert.ok(copiasPrevias(c.dir).some((f) => f.startsWith('lab-antes-v9-')), 'falta la copia previa');
  db.prepare('UPDATE componentes SET cantidad = 7 WHERE id = ?').run(antes[0].id); // ningún trigger apunta ya a la tabla quitada
});

test('abrir otra vez una base de datos ya al día no la migra ni copia', (t) => {
  const c = carpeta(t);
  c.abrir().close();
  assert.equal(version(c.abrir()), VERSION);
  assert.deepEqual(copiasPrevias(c.dir), []);
});

test('una base de datos de una versión más nueva no se abre', (t) => {
  const c = carpeta(t);
  const db = new DatabaseSync(join(c.dir, 'lab.db'));
  db.exec(`CREATE TABLE componentes (id INTEGER); PRAGMA user_version = ${VERSION + 1}`);
  db.close();
  assert.throws(() => c.abrir(), /versión más nueva/);
});

test('una v10 migra a v11 pasando la clave y el modelo de OpenCode Go a ia_proveedores', (t) => {
  const c = carpeta(t);
  const vieja = new DatabaseSync(join(c.dir, 'lab.db'));
  vieja.exec(readFileSync(new URL('./datos/v9.sql', import.meta.url), 'utf8'));
  vieja.exec(`DROP TRIGGER IF EXISTS historial_alta; DROP TRIGGER IF EXISTS historial_stock; DROP TRIGGER IF EXISTS historial_baja;
    DROP TABLE IF EXISTS historial;
    UPDATE ia_config SET clave = 'oc-test-key-1234567890', modelo = 'claude-haiku-5-5' WHERE id = 1;
    PRAGMA user_version = 10;`);
  vieja.close();

  const db = c.abrir();
  assert.equal(version(db), VERSION);
  assert.ok(copiasPrevias(c.dir).some((f) => f.startsWith('lab-antes-v10-')), 'falta la copia previa de v10');
  assert.equal(db.prepare('SELECT proveedor FROM ia_config WHERE id = 1').get().proveedor, 'opencode');
  const fila = db.prepare("SELECT clave, modelo, base_url FROM ia_proveedores WHERE proveedor = 'opencode'").get();
  assert.deepEqual({...fila}, {clave: 'oc-test-key-1234567890', modelo: 'claude-haiku-5-5', base_url: null});
});

test('una v11 migra a v12 conservando los proveedores existentes y admitiendo los CLI locales', (t) => {
  const c = carpeta(t);
  const vieja = new DatabaseSync(join(c.dir, 'lab.db'));
  vieja.exec(readFileSync(new URL('./datos/v9.sql', import.meta.url), 'utf8'));
  vieja.exec(`DROP TRIGGER IF EXISTS historial_alta; DROP TRIGGER IF EXISTS historial_stock; DROP TRIGGER IF EXISTS historial_baja;
    DROP TABLE IF EXISTS historial; DROP TABLE ia_config;
    CREATE TABLE ia_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      proveedor TEXT CHECK (proveedor IS NULL OR proveedor IN ('opencode', 'openai', 'anthropic', 'google', 'openrouter', 'compatible')),
      actualizado TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO ia_config (id, proveedor) VALUES (1, 'openai');
    CREATE TABLE ia_proveedores (
      proveedor TEXT PRIMARY KEY CHECK (proveedor IN ('opencode', 'openai', 'anthropic', 'google', 'openrouter', 'compatible')),
      clave TEXT CHECK (clave IS NULL OR (length(clave) BETWEEN 1 AND 500 AND clave NOT GLOB '*[ 	]*')),
      modelo TEXT CHECK (modelo IS NULL OR (length(modelo) BETWEEN 1 AND 160 AND modelo NOT GLOB '*[ 	]*')),
      base_url TEXT CHECK (base_url IS NULL OR (length(base_url) BETWEEN 8 AND 500 AND (base_url GLOB 'http://*' OR base_url GLOB 'https://*'))),
      actualizado TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO ia_proveedores (proveedor, clave, modelo, base_url) VALUES
      ('openai', 'sk-openai-12345678', 'gpt-6-luna', NULL),
      ('compatible', NULL, 'qwen2.5vl:7b', 'http://localhost:11434/v1');
    PRAGMA user_version = 11;`);
  vieja.close();

  const db = c.abrir();
  assert.equal(version(db), VERSION);
  assert.ok(copiasPrevias(c.dir).some((f) => f.startsWith('lab-antes-v11-')), 'falta la copia previa de v11');
  assert.equal(db.prepare('SELECT proveedor FROM ia_config WHERE id = 1').get().proveedor, 'openai');
  const openai = db.prepare("SELECT clave, modelo, base_url FROM ia_proveedores WHERE proveedor = 'openai'").get();
  const comp = db.prepare("SELECT clave, modelo, base_url FROM ia_proveedores WHERE proveedor = 'compatible'").get();
  assert.deepEqual({...openai}, {clave: 'sk-openai-12345678', modelo: 'gpt-6-luna', base_url: null});
  assert.deepEqual({...comp}, {clave: null, modelo: 'qwen2.5vl:7b', base_url: 'http://localhost:11434/v1'});
  for (const cli of ['codex-cli', 'claude-cli', 'gemini-cli']) {
    db.prepare('INSERT INTO ia_proveedores (proveedor, clave, modelo, base_url) VALUES (?, NULL, ?, NULL)').run(cli, 'modelo-test');
    db.prepare('UPDATE ia_config SET proveedor = ? WHERE id = 1').run(cli);
  }
  assert.equal(db.prepare('SELECT proveedor FROM ia_config WHERE id = 1').get().proveedor, 'gemini-cli');
});
