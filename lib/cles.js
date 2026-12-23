// Lecture de poe.txt (ou POE_KEYS) et rotation des clés.
import fs from 'node:fs';
import { config, ErreurApi } from './config.js';

const cles = new Map();
let version = null;
let curseur = Math.floor(Math.random() * 1000); // départ au hasard : un redémarrage ne retombe pas toujours sur la première clé

export const masquer = (cle) => `${cle.slice(0, 10)}…${cle.slice(-4)}`;

function lireSource() {
  if (config.clesEnv) return { version: 'env', texte: config.clesEnv };
  try {
    if (config.fichierCles) return { version: fs.statSync(config.fichierCles).mtimeMs, texte: fs.readFileSync(config.fichierCles, 'utf8') };
    // Chemin écrit en toutes lettres : c'est ainsi que Vercel sait qu'il doit embarquer poe.txt.
    return { version: fs.statSync(new URL('../poe.txt', import.meta.url)).mtimeMs, texte: fs.readFileSync(new URL('../poe.txt', import.meta.url), 'utf8') };
  } catch {
    throw new ErreurApi(500, 'cles_absentes', `Aucune clé : créez poe.txt ou définissez la variable POE_KEYS.`);
  }
}

// Relit poe.txt s'il a changé : on peut ajouter ou retirer une clé sans redémarrer.
export function chargerCles() {
  const source = lireSource();
  if (source.version !== version) {
    version = source.version;
    const lues = new Set(source.texte.split(/[\r\n,;]+/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
    for (const c of cles.keys()) if (!lues.has(c)) cles.delete(c);
    for (const c of lues) {
      if (!cles.has(c)) {
        cles.set(c, { cle: c, solde: null, soldeLe: 0, renouvellement: 0, reserve: 0, enCours: 0, invalide: false, pauseJusqua: 0, abonne: null });
      }
    }
  }
  return [...cles.values()];
}

// Lecture du solde : cet appel ne consomme aucun point.
export async function lireSolde(k) {
  try {
    const r = await fetch(`${config.poeUrl}/usage/current_balance`, {
      headers: { Authorization: `Bearer ${k.cle}` },
      signal: AbortSignal.timeout(15000),
    });
    if (r.status === 401) k.invalide = true;
    if (!r.ok) return null;
    const j = await r.json();
    k.invalide = false;
    k.solde = j.current_point_balance;
    k.soldeLe = Date.now();
    // Compte gratuit = ni points achetés, ni points mensuels, ni quota quotidien supérieur à 300.
    k.abonne = (j.addon_point_balance || 0) > 0 || (j.next_monthly_grant_amount || 0) > 0 || (j.next_daily_grant_amount || 0) > 300;
    k.renouvellement = (j.next_daily_grant_time || 0) / 1000; // microsecondes -> ms
    return k.solde;
  } catch {
    return null;
  }
}

const perime = (k) =>
  k.solde === null || Date.now() - k.soldeLe > 3600e3 || (k.renouvellement && k.renouvellement < Date.now() && k.soldeLe < k.renouvellement);

export async function actualiserSoldes(force = false) {
  const liste = chargerCles();
  await Promise.all(liste.filter((k) => force || (!k.invalide && perime(k))).map(lireSolde));
  return liste;
}

// Poe refuse certains modèles aux comptes sans abonnement. Le refus vaut pour ce modèle
// et pour toutes les clés gratuites : inutile de les essayer une par une.
const REFUS_MS = 6 * 3600e3;
const refus = new Map();
const idRefus = (k, modele) => `${modele}|${k.abonne === false ? 'gratuit' : k.cle}`;
export const noterRefus = (k, modele) => refus.set(idRefus(k, modele), Date.now() + REFUS_MS);
const refuse = (k, modele) => (refus.get(idRefus(k, modele)) || 0) > Date.now();
export const toutesRefusees = (modele) => {
  const actives = chargerCles().filter((k) => !k.invalide);
  return actives.length > 0 && actives.every((k) => refuse(k, modele));
};

// Choisit la clé suivante (tour de rôle) capable de payer `cout` points.
export async function choisirCle(cout, exclues, modele) {
  const liste = cout > 0 ? await actualiserSoldes() : chargerCles();
  if (!liste.length) throw new ErreurApi(500, 'aucune_cle', `Aucune clé dans poe.txt ni dans POE_KEYS.`);
  const maintenant = Date.now();
  const n = liste.length;
  let choix = null;
  for (let i = 0; i < n; i++) {
    const k = liste[(curseur + i) % n];
    if (exclues.has(k.cle) || k.invalide || k.pauseJusqua > maintenant || refuse(k, modele)) continue;
    if (cout > 0 && (k.solde ?? 0) - k.reserve < cout) continue;
    if (!choix || k.enCours < choix.k.enCours) choix = { k, i };
    if (k.enCours === 0) break;
  }
  if (!choix) return null;
  curseur = (curseur + choix.i + 1) % n;
  choix.k.reserve += cout;
  choix.k.enCours += 1;
  return choix.k;
}

export function libererCle(k, cout) {
  k.reserve -= cout;
  k.enCours -= 1;
}
