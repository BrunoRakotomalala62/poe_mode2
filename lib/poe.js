// Appel à Poe avec changement de clé en cas d'échec.
import crypto from 'node:crypto';
import { config, ErreurApi } from './config.js';
import { modelesAccessibles } from './acces.js';
import { choisirCle, libererCle, lireSolde, masquer, noterRefus, toutesRefusees } from './cles.js';

const PAUSE_ERREUR_MS = 30e3;
const cache = new Map();

export const cleCache = (corps) => crypto.createHash('sha256').update(JSON.stringify(corps)).digest('hex');
export function lireCache(id) {
  const c = cache.get(id);
  return c && Date.now() - c.le < config.cacheTtlMs ? c.valeur : null;
}
export function ecrireCache(id, valeur) {
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(id, { le: Date.now(), valeur });
}

async function envoyer(k, corps, delaiMs) {
  try {
    const r = await fetch(`${config.poeUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.cle}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(delaiMs),
    });
    const texte = await r.text();
    let j = {};
    try { j = JSON.parse(texte); } catch { /* réponse non JSON */ }
    return { status: r.status, attente: Number(r.headers.get('retry-after')) || 0, j, message: j.error?.message || texte.slice(0, 200) };
  } catch (e) {
    // La réponse a pu être facturée : on ne relance pas, pour ne pas payer deux fois.
    throw new ErreurApi(504, 'poe_injoignable', `Pas de réponse de Poe (${e.name}). Pas de nouvel essai, pour éviter une double facturation.`);
  }
}

export async function demander({ base, options, cout, gratuit, delaiMs }) {
  const exclues = new Set();
  let corps = { ...base, ...options };
  let sansOptions = false;
  let echecsServeur = 0;
  let derniere = null;
  let minimum = cout; // augmente si Poe juge le solde d'une clé insuffisant

  for (;;) {
    const reserve = minimum;
    const k = await choisirCle(reserve, exclues, base.model);
    if (!k) break;
    try {
      const soldeAvant = k.solde;
      let r = await envoyer(k, corps, delaiMs);
      if (r.status === 400 && !sansOptions && Object.keys(options).length) {
        sansOptions = true; // le modèle refuse un réglage : on retente sans, max_tokens reste appliqué
        corps = base;
        r = await envoyer(k, corps, delaiMs);
      }
      if (r.status === 200) {
        if (!gratuit) await lireSolde(k);
        return {
          json: r.j,
          cle: masquer(k.cle),
          points: gratuit ? 0 : soldeAvant !== null && k.solde !== null ? Math.max(0, soldeAvant - k.solde) : null,
          restants: k.solde,
        };
      }

      derniere = { status: r.status, message: r.message };
      const abonnement = r.j.error?.type === 'subscription_required' || /requires an active .*subscription/i.test(r.message);
      if (r.status === 401) k.invalide = true;
      else if (abonnement) noterRefus(k, base.model);
      else if (r.status === 402) {
        await lireSolde(k);
        minimum = Math.max(minimum, (k.solde ?? 0) + 1); // seule une clé plus riche peut réussir
      } else if (r.status === 429) k.pauseJusqua = Date.now() + (r.attente * 1000 || PAUSE_ERREUR_MS);
      else if ([408, 500, 502, 503, 529].includes(r.status) && echecsServeur < 2) echecsServeur++;
      else throw new ErreurApi([400, 403, 404, 413].includes(r.status) ? r.status : 502, 'erreur_poe', r.message, { statut_poe: r.status });
      exclues.add(k.cle);
    } finally {
      libererCle(k, reserve);
    }
  }

  if (toutesRefusees(base.model)) {
    throw new ErreurApi(402, 'abonnement_requis',
      `Poe réserve « ${base.model} » aux comptes avec abonnement ou points achetés pour l'accès par API. Aucun point dépensé. Modèles utilisables avec vos clés : /api/poe/models?accessible=1`,
      { modeles_accessibles: modelesAccessibles() });
  }
  if (derniere?.status === 402) {
    throw new ErreurApi(402, 'solde_insuffisant', `Aucune clé n'a assez de points pour « ${base.model} ».`, { message_poe: derniere.message });
  }
  if (derniere) throw new ErreurApi(503, 'cles_indisponibles', "Aucune clé n'a pu répondre.", { statut_poe: derniere.status, message_poe: derniere.message });
  throw new ErreurApi(gratuit ? 503 : 402, 'cles_indisponibles',
    gratuit
      ? 'Toutes les clés sont invalides ou en pause. Voir /api/poe/quota.'
      : `Aucune clé n'a ${cout} points disponibles. Voir /api/poe/quota.`);
}
