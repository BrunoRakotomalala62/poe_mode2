// Vérifie quels modèles un compte gratuit peut appeler, sans dépenser de points :
// la demande est vide, Poe contrôle l'accès puis la rejette avant de générer quoi que ce soit.
import fs from 'node:fs';
import { config } from './lib/config.js';
import { actualiserSoldes, lireSolde } from './lib/cles.js';
import { accepteImage, listerModeles, tarif } from './lib/modeles.js';

const k = (await actualiserSoldes()).find((x) => !x.invalide && x.abonne === false);
if (!k) {
  console.log('Aucune clé de compte gratuit : tous les modèles sont en principe accessibles, rien à vérifier.');
  process.exit(0);
}
const modeles = await listerModeles();
const avant = k.solde;
const acces = {};
const file = [...modeles];

async function verifier(m) {
  for (let essai = 0; essai < 3; essai++) {
    const r = await fetch(`${config.poeUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${k.cle}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: m.id, messages: [] }),
      signal: AbortSignal.timeout(30000),
    }).catch(() => null);
    const erreur = (await r?.json().catch(() => null))?.error;
    if (erreur?.type === 'subscription_required') return false;
    if (r?.status === 400 && /messages/i.test(erreur?.message || '')) return true;
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  return null;
}
await Promise.all(Array.from({ length: 5 }, async () => {
  for (let m; (m = file.shift()); ) acces[m.id] = await verifier(m);
}));

const date = new Date().toISOString().slice(0, 10);
const tries = Object.fromEntries(Object.entries(acces).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(new URL('modeles.json', import.meta.url), `${JSON.stringify({ verifie_le: date, compte_gratuit: tries }, null, 2)}\n`);

const ligne = (m) => {
  const t = tarif(m);
  const pts = t.connu ? Math.ceil(t.requete + 300 * t.entree + 500 * t.sortie) : null;
  return { pts, texte: `| \`${m.id}\` | ${pts ?? 'inconnu'} | ${accepteImage(m) ? 'oui' : 'non'} | ${(m.architecture?.output_modalities || []).join(', ')} |` };
};
const tableau = (etat) => ['| Modèle | Points (300 tokens lus, 500 écrits) | Lit les images | Sortie |', '|---|---|---|---|',
  ...modeles.filter((m) => acces[m.id] === etat).map(ligne).sort((a, b) => (a.pts ?? 1e9) - (b.pts ?? 1e9)).map((x) => x.texte)].join('\n');
const compte = (etat) => Object.values(acces).filter((x) => x === etat).length;
fs.writeFileSync(new URL('MODELES.md', import.meta.url), `# Les ${modeles.length} modèles de l'API

Vérifié le ${date}. Tous s'appellent avec \`&model=NOM\`. Ceux dont le prix est inconnu demandent aussi \`&confirm=1\`.

## Utilisables avec un compte gratuit (${compte(true)})

${tableau(true)}

## Abonnement Poe ou points achetés requis (${compte(false)})

${tableau(false)}
${compte(null) ? `\n## Non vérifiés (${compte(null)})\n\n${tableau(null)}\n` : ''}`);

await lireSolde(k);
console.log(`${modeles.length} modèles : ${compte(true)} ouverts aux comptes gratuits, ${compte(false)} réservés aux abonnés, ${compte(null)} indéterminés. Solde ${avant} -> ${k.solde}.`);
