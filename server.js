import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { config, ErreurApi } from './lib/config.js';
import { actualiserSoldes, chargerCles, masquer } from './lib/cles.js';
import { accepteImage, calculerBudget, listerModeles, produitMedia, reglagesEconomiques, reglagesUtilisateur, tarif, trouverModele } from './lib/modeles.js';
import { ouvertAuxComptesGratuits } from './lib/acces.js';
import { preparerImage } from './lib/image.js';
import { effacer, enFile, enregistrer, historiqueCourt, lire, purger } from './lib/conversations.js';
import { cleCache, demander, ecrireCache, lireCache } from './lib/poe.js';

export const app = express();
app.disable('x-powered-by');
app.set('json spaces', 2);
app.use((_req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  next();
});

app.get('/', (_req, res) => res.json({
  nom: 'API Poe',
  routes: {
    texte: '/api/poe?chat=Bonjour comment ça va?&model=gemma-4-31b&uid=123',
    image: '/api/poe?chat=décrivez bien cette photo&model=gemma-4-31b&image_url=URL_IMAGE_ICI&uid=123',
    modeles: '/api/poe/models',
    modeles_utilisables: '/api/poe/models?accessible=1',
    soldes: '/api/poe/quota',
    effacer_conversation: '/api/poe/reset?uid=123',
  },
}));

app.use('/api/poe', (req, _res, next) => {
  if (!config.apiToken) return next();
  const h = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest();
  next(crypto.timingSafeEqual(h(req.query.token), h(config.apiToken)) ? undefined : new ErreurApi(401, 'token_invalide', 'Paramètre token manquant ou incorrect.'));
});

const texte = (v) => (typeof v === 'string' ? v.trim() : '');
const vrai = (v) => ['1', 'true', 'oui'].includes(texte(v).toLowerCase());
const route = (f) => (req, res, next) => f(req, res).catch(next);

async function repondre(q) {
  const chat = texte(q.chat);
  const imageUrl = texte(q.image_url);
  const uid = texte(q.uid);
  if (!chat) throw new ErreurApi(400, 'chat_manquant', 'Le paramètre chat est obligatoire.');
  const maxPoints = q.max_points === undefined ? config.maxPoints : Number(q.max_points);
  if (!(maxPoints >= 0)) throw new ErreurApi(400, 'max_points_invalide', 'max_points doit être un nombre positif.');

  const modele = await trouverModele(texte(q.model) || config.modeleDefaut);
  const media = produitMedia(modele);
  if (imageUrl && !accepteImage(modele)) {
    throw new ErreurApi(400, 'image_non_supportee', `« ${modele.id} » ne lit pas les images. Voir /api/poe/models?vision=1`);
  }

  const conv = await lire(uid);
  if (imageUrl) conv.image = await preparerImage(imageUrl, media || texte(q.detail) === 'high' ? 1536 : 768);

  const messages = [
    ...(media ? [] : historiqueCourt(conv.messages)),
    { role: 'user', content: chat },
  ];
  if (conv.image && accepteImage(modele)) {
    messages[messages.length - 1] = { role: 'user', content: [{ type: 'text', text: chat }, { type: 'image_url', image_url: { url: conv.image } }] };
  }

  const { gratuit } = tarif(modele);
  let budget = calculerBudget(modele, messages, maxPoints, vrai(q.confirm));
  if (!gratuit && budget.maxTokens && budget.maxTokens < 800) {
    // Demander une réponse courte évite de payer une réponse coupée au milieu.
    const consigne = { role: 'system', content: `Réponds de façon complète mais concise, en ${Math.floor(budget.maxTokens * 0.4)} mots maximum.` };
    budget = calculerBudget(modele, [consigne, ...messages], maxPoints, true);
    messages.unshift(consigne);
  }

  const base = { model: modele.id, messages, stream: false, ...(budget.maxTokens && { max_tokens: budget.maxTokens }) };
  const options = { ...reglagesEconomiques(modele), ...reglagesUtilisateur(modele, q) };
  const id = cleCache({ base, options });

  let resultat = vrai(q.nocache) ? null : lireCache(id);
  const depuisCache = Boolean(resultat);
  if (!resultat) {
    const r = await demander({ base, options, cout: budget.cout, gratuit, delaiMs: media ? config.delaiMediaMs : 180e3 });
    const choix = r.json.choices?.[0] || {};
    const contenu = typeof choix.message?.content === 'string' ? choix.message.content.trim() : '';
    const coupe = choix.finish_reason === 'length';
    if (!contenu) {
      throw new ErreurApi(502, 'reponse_vide', coupe
        ? 'Le modèle a utilisé toute la limite pour réfléchir. Augmentez max_points ou changez de modèle.'
        : 'Le modèle a renvoyé une réponse vide.', { points_consommes: r.points });
    }
    resultat = { contenu, coupe, points: r.points, restants: r.restants, cle: r.cle };
    if (!coupe) ecrireCache(id, resultat);
  }

  conv.messages.push({ role: 'user', content: chat }, { role: 'assistant', content: resultat.contenu });
  await enregistrer(uid, conv);

  return {
    success: true,
    model: modele.id,
    uid: uid || null,
    response: resultat.contenu,
    ...(media && { medias: resultat.contenu.match(/https?:\/\/[^\s)\]"'<>]+/g) || [] }),
    tronque: resultat.coupe,
    points: {
      consommes: depuisCache ? 0 : resultat.points,
      maximum_prevu: tarif(modele).connu ? budget.cout : null,
      restants_sur_cette_cle: depuisCache ? null : resultat.restants,
    },
    cle: depuisCache ? null : resultat.cle,
    cache: depuisCache,
  };
}

app.get('/api/poe', route(async (req, res) => {
  res.json(await enFile(texte(req.query.uid), () => repondre(req.query)));
}));

app.get('/api/poe/models', route(async (req, res) => {
  const q = texte(req.query.q).toLowerCase();
  const abonne = (await actualiserSoldes()).some((k) => k.abonne && !k.invalide);
  const liste = (await listerModeles()).map((m) => {
    const t = tarif(m);
    return {
      model: m.id,
      createur: m.owned_by,
      // Exemple : 300 tokens lus (≈ 200 mots) et 500 tokens écrits (≈ 350 mots)
      points_reponse_type: t.connu ? Math.ceil(t.requete + 300 * t.entree + 500 * t.sortie) : null,
      gratuit: t.gratuit,
      accessible: abonne || ouvertAuxComptesGratuits(m.id), // null = modèle pas encore vérifié
      vision: accepteImage(m),
      sortie: m.architecture?.output_modalities || [],
      parametres: (m.parameters || []).map((p) => p.name),
    };
  }).filter((m) => (!vrai(req.query.gratuit) || m.gratuit) && (!vrai(req.query.vision) || m.vision) && (!vrai(req.query.accessible) || m.accessible) && (!q || m.model.includes(q)))
    .sort((a, b) => (a.points_reponse_type ?? Infinity) - (b.points_reponse_type ?? Infinity) || a.model.localeCompare(b.model));
  res.json({ success: true, total: liste.length, models: liste });
}));

app.get('/api/poe/quota', route(async (_req, res) => {
  const cles = await actualiserSoldes(true);
  const maintenant = Date.now();
  res.json({
    success: true,
    total_points: cles.reduce((s, k) => s + (k.invalide ? 0 : k.solde || 0), 0),
    cles: cles.map((k) => ({
      cle: masquer(k.cle),
      points: k.solde,
      etat: k.invalide ? 'invalide' : k.pauseJusqua > maintenant ? 'en pause' : 'ok',
      compte: k.abonne === null ? 'inconnu' : k.abonne ? 'abonnement ou points achetés' : 'gratuit',
      renouvellement: k.renouvellement ? new Date(k.renouvellement).toISOString() : null,
    })),
  });
}));

app.get('/api/poe/reset', route(async (req, res) => {
  const uid = texte(req.query.uid);
  if (!uid) throw new ErreurApi(400, 'uid_manquant', 'Le paramètre uid est obligatoire.');
  await enFile(uid, () => effacer(uid));
  res.json({ success: true, uid, message: 'Conversation effacée.' });
}));

app.use((_req, _res, next) => next(new ErreurApi(404, 'route_inconnue', 'Route inconnue. Voir /')));
app.use((e, _req, res, _next) => {
  const connue = e instanceof ErreurApi;
  if (!connue) console.error(e);
  res.status(connue ? e.status : e.status || 500).json({
    success: false,
    error: { code: connue ? e.code : 'erreur_interne', message: connue ? e.message : 'Erreur interne.', ...(connue && e.details) },
  });
});

export default app; // point d'entrée utilisé par Vercel

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`${chargerCles().length} clés chargées`);
  purger();
  setInterval(purger, 3600e3).unref();
  app.listen(config.port, '0.0.0.0', () => console.log(`API Poe prête sur le port ${config.port}`));
}
