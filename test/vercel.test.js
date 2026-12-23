// Configuration Vercel : clés dans POE_KEYS et conversations dans Redis (faux serveurs).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const memoire = new Map();
const vus = [];
const faux = http.createServer((req, res) => {
  let d = '';
  req.on('data', (x) => (d += x)).on('end', () => {
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/redis') {
      const [op, cle, valeur] = JSON.parse(d);
      if (op === 'SET') memoire.set(cle, valeur);
      if (op === 'DEL') memoire.delete(cle);
      return json({ result: op === 'GET' ? memoire.get(cle) ?? null : 'OK' });
    }
    if (req.url === '/v1/models') return json({ data: [{ id: 'g', pricing: { request: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] });
    vus.push({ cle: req.headers.authorization.slice(7), n: JSON.parse(d).messages.length });
    json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] });
  });
}).listen(0);
await new Promise((r) => faux.once('listening', r));
const base = `http://127.0.0.1:${faux.address().port}`;
Object.assign(process.env, { VERCEL: '1', POE_BASE_URL: base, POE_KEYS: 'k1, k2\nk3', POE_KEYS_FILE: '/inexistant', DEFAULT_MODEL: 'g', KV_REST_API_URL: `${base}/redis`, KV_REST_API_TOKEN: 't', API_TOKEN: 'secret' });
const { default: app } = await import('../server.js');
const serveur = app.listen(0);
await new Promise((r) => serveur.once('listening', r));
const url = `http://127.0.0.1:${serveur.address().port}/api/poe`;
after(() => { faux.close(); serveur.close(); });

test('POE_KEYS, Redis et API_TOKEN', async () => {
  assert.equal((await fetch(`${url}?chat=a&uid=1`)).status, 401);
  for (const c of ['a', 'b', 'c']) assert.equal((await fetch(`${url}?chat=${c}&uid=1&token=secret`)).status, 200);
  assert.deepEqual(vus.map((v) => v.n), [1, 3, 5]);
  assert.deepEqual(vus.map((v) => v.cle).sort(), ['k1', 'k2', 'k3']);
  assert.equal(memoire.size, 1);
  await fetch(`${url}/reset?uid=1&token=secret`);
  assert.equal(memoire.size, 0);
});
