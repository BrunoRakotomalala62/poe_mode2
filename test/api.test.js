// Tests contre un faux serveur Poe : aucune clé réelle, aucun point dépensé.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-'));
const fichier = path.join(tmp, 'poe.txt');
let appels = [], soldes = {}, achetes = {}, repondre, faux, serveur, url, serie = 0;

const modele = (id, pricing, extra = {}) => ({
  id, owned_by: 'x', pricing, parameters: [], metadata: { display_name: id.toUpperCase() },
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, ...extra,
});
const prix = (p, c, r = null) => ({ prompt: p, completion: c, request: r, image: null });
const modeles = [
  modele('gratuit', prix(null, null, '0.00')),
  modele('leger', prix('0.0000003', '0.0000003'), { parameters: [
    { name: 'reasoning_effort', schema: { enum: ['low', 'high'] } }, { name: 'web_search', schema: { type: 'boolean' } }, { name: 'enable_reasoning', schema: { type: 'boolean' } }] }),
  modele('abonnes', prix('0.0000003', '0.0000003')),
  modele('reserve', prix('0.0000003', '0.0000003')),
  modele('cher', prix('0.000004', '0.00002')),
  modele('aveugle', prix(null, null, '0.00'), { architecture: { input_modalities: ['text'], output_modalities: ['text'] } }),
  modele('video', null, { architecture: { input_modalities: ['text'], output_modalities: ['video'] }, parameters: [
    { name: 'duration', schema: { type: 'number', minimum: 4, maximum: 15 } }] }),
];
const ok = (t = 'salut', fin = 'stop') => ({ status: 200, corps: { choices: [{ message: { content: t }, finish_reason: fin }] } });
const err = (status, message = 'x') => ({ status, corps: { error: { message } } });

before(async () => {
  faux = http.createServer((req, res) => {
    const cle = (req.headers.authorization || '').slice(7);
    const json = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/v1/models') return json(200, { data: modeles });
    if (req.url === '/usage/current_balance') return json(200, { current_point_balance: achetes[cle] ?? soldes[cle] ?? 300, addon_point_balance: achetes[cle] ?? 0, next_daily_grant_amount: 300, next_daily_grant_time: (Date.now() + 1e6) * 1000 });
    let d = '';
    req.on('data', (x) => (d += x)).on('end', () => {
      const corps = JSON.parse(d);
      appels.push({ cle, corps });
      const r = repondre(cle, corps);
      json(r.status, r.corps);
    });
  }).listen(0);
  await new Promise((r) => faux.once('listening', r));
  Object.assign(process.env, { POE_BASE_URL: `http://127.0.0.1:${faux.address().port}`, POE_KEYS_FILE: fichier, DATA_DIR: path.join(tmp, 'data'), DEFAULT_MODEL: 'gratuit' });
  fs.writeFileSync(fichier, 'init\n');
  const { app } = await import('../server.js');
  serveur = app.listen(0);
  await new Promise((r) => serveur.once('listening', r));
  url = `http://127.0.0.1:${serveur.address().port}`;
});
after(() => { faux.close(); serveur.close(); fs.rmSync(tmp, { recursive: true }); });

let cles;
beforeEach(() => { // clés neuves à chaque test
  serie++;
  cles = ['a', 'b', 'c'].map((x) => `sk-poe-${x}${serie}`);
  fs.writeFileSync(fichier, cles.join('\n'));
  fs.utimesSync(fichier, serie, serie);
  appels = []; soldes = {}; achetes = {}; repondre = () => ok();
});
const get = async (p) => {
  const r = await fetch(`${url}/api/poe?nocache=1&${new URLSearchParams(p)}`);
  return { status: r.status, j: await r.json() };
};

test('rotation : chaque appel utilise la clé suivante', async () => {
  for (let i = 0; i < 6; i++) await get({ chat: 'a' });
  const u = appels.map((a) => a.cle);
  assert.equal(new Set(u.slice(0, 3)).size, 3);
  assert.deepEqual(u.slice(0, 3), u.slice(3));
});
test('clé invalide ou limitée : passe à la suivante puis ne la réutilise plus', async () => {
  repondre = (c) => (c === cles[0] ? err(401) : c === cles[1] ? err(429) : ok());
  for (let i = 0; i < 3; i++) assert.equal((await get({ chat: 'a' })).status, 200);
  assert.equal(appels.length, 5);
});
test('clé sans solde suffisant : jamais appelée', async () => {
  soldes = { [cles[0]]: 0, [cles[1]]: 2 };
  await get({ chat: 'a', model: 'leger' });
  await get({ chat: 'a', model: 'leger' });
  assert.deepEqual(appels.map((a) => a.cle), [cles[2], cles[2]]);
});
const abo = () => ({ status: 402, corps: { error: { type: 'subscription_required', message: 'The model abonnes requires an active Poe subscription for API access.' } } });
test('abonnement requis : un seul essai, et les autres modèles restent utilisables', async () => {
  repondre = (_c, b) => (b.model === 'abonnes' ? abo() : ok());
  assert.equal((await get({ chat: 'a', model: 'abonnes' })).j.error.code, 'abonnement_requis');
  assert.equal(appels.length, 1);
  assert.equal((await get({ chat: 'a', model: 'abonnes' })).j.error.code, 'abonnement_requis');
  assert.equal(appels.length, 1);
  assert.equal((await get({ chat: 'a', model: 'cher', max_points: 200 })).status, 200);
  assert.equal((await get({ chat: 'a' })).status, 200);
});
test('abonnement requis : une clé abonnée prend le relais', async () => {
  achetes = { [cles[2]]: 5000 };
  repondre = (c, b) => (b.model === 'reserve' && c !== cles[2] ? abo() : ok());
  assert.equal((await get({ chat: 'a', model: 'reserve' })).status, 200);
  assert.equal(appels.at(-1).cle, cles[2]);
  assert.ok(appels.length <= 2);
});
test('solde jugé insuffisant par Poe : pas de tournée inutile des clés', async () => {
  repondre = () => err(402, 'Insufficient points. Purchase add-on points.');
  assert.equal((await get({ chat: 'a', model: 'video', confirm: '1' })).j.error.code, 'solde_insuffisant');
  assert.equal(appels.length, 1);
});
test('modération 403 : pas de changement de clé', async () => {
  repondre = () => err(403, 'content policy');
  assert.equal((await get({ chat: 'a' })).status, 403);
  assert.equal(appels.length, 1);
});
test('plafond : modèle cher refusé sans appel, accepté et borné avec max_points', async () => {
  const r = await get({ chat: 'a', model: 'cher' });
  assert.equal(r.j.error.code, 'plafond_depasse');
  assert.equal(appels.length, 0);
  assert.equal((await get({ chat: 'a', model: 'cher', max_points: r.j.error.minimum_necessaire + 10 })).status, 200);
  const { max_tokens } = appels[0].corps;
  assert.ok(max_tokens >= 120 && max_tokens * 0.00002 * 1e6 / 30 <= r.j.error.minimum_necessaire + 10);
});
test('réglages économiques envoyés, puis retirés si le modèle les refuse', async () => {
  repondre = (_c, b) => (b.reasoning_effort ? err(400) : ok());
  assert.equal((await get({ chat: 'a', model: 'leger' })).status, 200);
  assert.equal(appels[0].corps.reasoning_effort, 'low');
  assert.equal(appels[0].corps.web_search, false);
  assert.equal(appels[0].corps.enable_reasoning, false);
  assert.ok(!('web_search' in appels[1].corps) && appels[1].corps.max_tokens);
});
test('coût inconnu : confirmation exigée, durée minimale', async () => {
  assert.equal((await get({ chat: 'a', model: 'video' })).j.error.code, 'cout_inconnu');
  assert.equal(appels.length, 0);
  repondre = () => ok('![v](https://x.y/v.mp4)');
  const r = await get({ chat: 'a', model: 'video', confirm: '1' });
  assert.deepEqual(r.j.medias, ['https://x.y/v.mp4']);
  assert.equal(appels[0].corps.duration, 4);
  assert.equal((await get({ chat: 'a', model: 'video', confirm: '1', duration: '99' })).status, 400);
});
test('conversation : suivie par uid, isolée, effaçable, limitée', async () => {
  await get({ chat: 'je suis Jo', uid: 'u1' });
  await get({ chat: 'mon nom ?', uid: 'u1' });
  assert.deepEqual(appels[1].corps.messages.map((m) => m.content), ['je suis Jo', 'salut', 'mon nom ?']);
  await get({ chat: 'x', uid: 'u2' });
  assert.equal(appels[2].corps.messages.length, 1);
  for (let i = 0; i < 6; i++) await get({ chat: `m${i}`, uid: 'u1' });
  assert.equal(appels.at(-1).corps.messages.length, 7);
  await fetch(`${url}/api/poe/reset?uid=u1`);
  await get({ chat: 'x', uid: 'u1' });
  assert.equal(appels.at(-1).corps.messages.length, 1);
});
test('messages simultanés du même uid : traités dans l’ordre', async () => {
  await Promise.all(['1', '2', '3'].map((c) => get({ chat: c, uid: 'sim' })));
  assert.deepEqual(appels.map((a) => a.corps.messages.length), [1, 3, 5]);
});
test('cache : question identique servie sans appel', async () => {
  const f = () => fetch(`${url}/api/poe?chat=cache-moi`).then((r) => r.json());
  await f();
  const r = await f();
  assert.equal(r.cache, true);
  assert.equal(appels.length, 1);
});
test('réponse vide ou coupée signalée', async () => {
  repondre = () => ok('', 'length');
  assert.equal((await get({ chat: 'a' })).j.error.code, 'reponse_vide');
  repondre = () => ok('début', 'length');
  assert.equal((await get({ chat: 'a' })).j.tronque, true);
});
test('image : adresses internes et modèles sans vision refusés', async () => {
  for (const u of ['http://127.0.0.1/a.png', 'http://localhost/a.png', 'http://169.254.169.254/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'file:///etc/passwd']) {
    assert.equal((await get({ chat: 'a', image_url: u })).status, 400, u);
  }
  assert.equal((await get({ chat: 'a', model: 'aveugle', image_url: 'https://a.b/c.png' })).j.error.code, 'image_non_supportee');
  assert.equal(appels.length, 0);
});
test('image : réduite à 768 px en JPEG', async () => {
  const sharp = (await import('sharp')).default;
  const { reduireImage } = await import('../lib/image.js');
  const png = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: 'red' } }).png().toBuffer();
  const m = await sharp(Buffer.from((await reduireImage(png, 768)).split(',')[1], 'base64')).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['jpeg', 768, 512]);
});
const post = async (corps) => {
  const r = await fetch(`${url}/api/poe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof corps === 'string' ? corps : JSON.stringify(corps) });
  return { status: r.status, j: await r.json() };
};
test('POST : photos intégrées, réduites, gardées pour la suite', async () => {
  const sharp = (await import('sharp')).default;
  const photo = async (c) => `data:image/png;base64,${(await sharp({ create: { width: 1000, height: 500, channels: 3, background: c } }).png().toBuffer()).toString('base64')}`;
  const images = [await photo('red'), await photo('blue')];
  assert.equal((await post({ chat: 'a', uid: 'p1', images })).status, 200);
  const envoyees = appels[0].corps.messages[0].content.slice(1).map((x) => x.image_url.url);
  assert.equal(envoyees.length, 2);
  assert.ok(envoyees.every((u) => u.startsWith('data:image/jpeg;base64,')) && envoyees[0] !== envoyees[1]);
  await get({ chat: 'b', uid: 'p1' });
  assert.equal(appels[1].corps.messages.at(-1).content.length, 3);
  assert.equal((await post({ chat: 'a', images: Array(5).fill(images[0]) })).status, 400);
  assert.equal((await post({ chat: 'a', images: ['data:image/png;base64,AAAA'] })).j.error.code, 'image_illisible');
  assert.equal((await post({ chat: 'a', images: ['http://127.0.0.1/a.png'] })).j.error.code, 'image_url_interdite');
});
test('POST : réglages numériques, erreurs et CORS', async () => {
  repondre = () => ok('https://x.y/v.mp4');
  assert.equal((await post({ chat: 'v', model: 'video', confirm: true, duration: 5, nocache: true })).status, 200);
  assert.equal(appels[0].corps.duration, 5);
  assert.equal((await post('{oups')).j.error.code, 'json_invalide');
  assert.equal((await post({ chat: 'x'.repeat(4.2e6) })).status, 413);
  const r = await fetch(`${url}/api/poe`, { method: 'OPTIONS' });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('access-control-allow-methods'), /POST/);
});
test('entrées invalides', async () => {
  assert.equal((await get({})).status, 400);
  assert.equal((await get({ chat: 'a', model: 'nexiste-pas' })).status, 404);
  assert.equal((await get({ chat: 'a', max_points: 'abc' })).status, 400);
});
