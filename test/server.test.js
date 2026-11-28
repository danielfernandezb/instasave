'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test, before, after } = require('node:test');

process.env.PUBLIC_MODE = '1';
process.env.RATE_LIMIT_PER_MIN = '120';
const server = require('../server');
let base;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeIdleConnections();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('sirve la interfaz y responde a HEAD', async () => {
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /InstaSave/);
  const head = await fetch(base, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('oculta las rutas y las cookies locales en el estado público', async () => {
  const response = await fetch(base + '/api/status');
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.publicMode, true);
  assert.equal(status.downloadsDir, null);
  assert.equal(status.hasCookiesFile, false);
});

test('bloquea operaciones con cookies de Instagram en modo público', async () => {
  for (const method of ['POST', 'DELETE']) {
    const response = await fetch(base + '/api/cookies', { method });
    assert.equal(response.status, 403);
    await response.text();
  }
});

test('restringe las miniaturas a dominios permitidos por HTTPS', async () => {
  for (const url of ['https://example-instagram.com/a', 'http://www.instagram.com/a']) {
    const response = await fetch(base + '/api/thumb?u=' + encodeURIComponent(url));
    assert.equal(response.status, 403);
    await response.text();
  }
});

test('distingue JSON inválido, contenido no admitido y exceso de tamaño', async () => {
  for (const [type, body, expected] of [
    ['application/json', 'null', 400],
    ['application/json', '{', 400],
    ['text/plain', '{}', 415],
    ['application/json', ' '.repeat(2 * 1024 * 1024 + 1), 413],
  ]) {
    const response = await fetch(base + '/api/library/delete', {
      method: 'POST', headers: { 'Content-Type': type }, body,
    });
    assert.equal(response.status, expected);
    assert.ok((await response.json()).error);
  }
});
