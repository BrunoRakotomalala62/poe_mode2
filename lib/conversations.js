// Mémoire des conversations : Redis s'il est configuré, sinon un fichier par uid.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const hacher = (uid) => crypto.createHash('sha256').update(uid).digest('hex');
const fichier = (uid) => path.join(config.dossierData, `${hacher(uid)}.json`);
const cleRedis = (uid) => `poe:${hacher(uid)}`;

async function redis(...commande) {
  const r = await fetch(config.redisUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.redisToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commande),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Redis HTTP ${r.status}`);
  return (await r.json()).result;
}

export async function lire(uid) {
  if (uid) {
    try {
      const brut = config.redisUrl ? await redis('GET', cleRedis(uid)) : await fs.readFile(fichier(uid), 'utf8');
      const c = brut && JSON.parse(brut);
      if (c && Date.now() - c.le < config.conversationTtlMs) return c;
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('Lecture de la conversation :', e.message);
    }
  }
  return { messages: [], image: null };
}

// Un échec d'écriture ne doit pas faire perdre une réponse déjà payée.
export async function enregistrer(uid, conv) {
  if (!uid) return;
  const brut = JSON.stringify({ ...conv, messages: conv.messages.slice(-30), le: Date.now() });
  try {
    if (config.redisUrl) return void (await redis('SET', cleRedis(uid), brut, 'PX', config.conversationTtlMs));
    await fs.mkdir(config.dossierData, { recursive: true });
    const f = fichier(uid);
    await fs.writeFile(`${f}.tmp`, brut);
    await fs.rename(`${f}.tmp`, f);
  } catch (e) {
    console.error('Enregistrement de la conversation :', e.message);
  }
}

export const effacer = (uid) => (config.redisUrl ? redis('DEL', cleRedis(uid)) : fs.rm(fichier(uid), { force: true }));

export async function purger() {
  for (const f of await fs.readdir(config.dossierData).catch(() => [])) {
    const p = path.join(config.dossierData, f);
    const s = await fs.stat(p).catch(() => null);
    if (s && Date.now() - s.mtimeMs > config.conversationTtlMs) await fs.rm(p, { force: true });
  }
}

// Ne renvoie que les derniers échanges, dans la limite de caractères : c'est ce qui évite que le coût grimpe à chaque message.
export function historiqueCourt(messages) {
  const garde = [];
  let reste = config.historiqueCaracteres;
  for (const m of messages.slice(-config.historiqueMessages).reverse()) {
    if (m.content.length > reste) break;
    reste -= m.content.length;
    garde.unshift(m);
  }
  while (garde.length && garde[0].role !== 'user') garde.shift();
  return garde;
}

// Un seul message traité à la fois par uid, pour garder l'ordre de la conversation.
const files = new Map();
export function enFile(uid, tache) {
  if (!uid) return tache();
  const p = (files.get(uid) || Promise.resolve()).then(tache);
  const fin = p.catch(() => {}).finally(() => files.get(uid) === fin && files.delete(uid));
  files.set(uid, fin);
  return p;
}
