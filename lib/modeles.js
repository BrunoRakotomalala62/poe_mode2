// Catalogue des modèles et calcul du coût en points.
import { config, ErreurApi } from './config.js';

export const POINTS_PAR_DOLLAR = 1e6 / 30; // tarif Poe : 30 $ = 1 000 000 points
const TOKENS_IMAGE = 1200; // estimation haute pour une image réduite à 768 px

let catalogue = { le: 0, liste: [] };

export async function listerModeles() {
  if (catalogue.liste.length && Date.now() - catalogue.le < 3600e3) return catalogue.liste;
  try {
    const r = await fetch(`${config.poeUrl}/v1/models`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    catalogue = { le: Date.now(), liste: (await r.json()).data };
  } catch (e) {
    if (!catalogue.liste.length) throw new ErreurApi(502, 'catalogue_indisponible', `Liste des modèles Poe indisponible (${e.message}).`);
  }
  return catalogue.liste;
}

const normaliser = (s) => s.trim().toLowerCase().replace(/[\s_]+/g, '-');

export async function trouverModele(nom) {
  const liste = await listerModeles();
  const cible = normaliser(nom);
  const m = liste.find((x) => x.id === cible || normaliser(x.metadata?.display_name || '') === cible);
  if (m) return m;
  const mots = cible.split('-').filter((x) => x.length > 2);
  const proches = liste.filter((x) => mots.some((w) => x.id.includes(w))).slice(0, 8).map((x) => x.id);
  throw new ErreurApi(404, 'modele_inconnu', `Modèle « ${nom} » introuvable. Voir /api/poe/models.`, { suggestions: proches });
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

// Prix en points. `connu` = on peut garantir un plafond avant l'appel.
export function tarif(m) {
  const p = m.pricing || {};
  const [requete, entree, sortie, image] = [p.request, p.prompt, p.completion, p.image].map(num);
  const texte = (m.architecture?.output_modalities || []).includes('text');
  const connu = texte && image === null && (requete !== null || (entree !== null && sortie !== null));
  return {
    connu,
    requete: (requete || 0) * POINTS_PAR_DOLLAR,
    entree: (entree || 0) * POINTS_PAR_DOLLAR,
    sortie: (sortie || 0) * POINTS_PAR_DOLLAR,
    gratuit: connu && !requete && !entree && !sortie,
  };
}

export const accepteImage = (m) => (m.architecture?.input_modalities || []).includes('image');
export const produitMedia = (m) => !(m.architecture?.output_modalities || []).includes('text');

export function estimerTokensEntree(messages) {
  let total = 0;
  for (const msg of messages) {
    total += 10;
    const parties = typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : msg.content;
    for (const x of parties) total += x.type === 'image_url' ? TOKENS_IMAGE : Math.ceil(x.text.length / 3);
  }
  return total;
}

// Traduit un plafond de points en max_tokens, ou refuse avant toute dépense.
export function calculerBudget(m, messages, maxPoints, confirme) {
  const t = tarif(m);
  const limiteModele = m.context_window?.max_output_tokens || Infinity;
  if (t.gratuit) return { cout: 0, maxTokens: Math.min(8192, limiteModele) };
  if (!t.connu) {
    if (!confirme) {
      throw new ErreurApi(402, 'cout_inconnu',
        `Poe ne publie pas de prix plafonnable pour « ${m.id} » (image, vidéo, audio ou outil) : une seule réponse peut dépasser 300 points. Rien n'a été envoyé. Ajoutez &confirm=1 pour l'appeler quand même.`,
        { description: m.description?.slice(0, 300) });
    }
    return { cout: 1, maxTokens: null };
  }
  const fixe = t.requete + t.entree * estimerTokensEntree(messages);
  const refuser = (necessaire) => {
    throw new ErreurApi(402, 'plafond_depasse',
      `« ${m.id} » coûterait au moins ${necessaire} points, au-dessus du plafond de ${maxPoints}. Rien n'a été envoyé. Ajoutez &max_points=${necessaire} ou choisissez un modèle moins cher (/api/poe/models).`,
      { max_points: maxPoints, minimum_necessaire: necessaire });
  };
  if (!t.sortie) {
    const cout = Math.ceil(fixe);
    if (cout > maxPoints) refuser(cout);
    return { cout, maxTokens: Math.min(config.maxTokens, limiteModele) };
  }
  const possible = Math.floor((maxPoints - fixe) / t.sortie);
  if (possible < config.minTokens) refuser(Math.ceil(fixe + config.minTokens * t.sortie));
  const maxTokens = Math.min(possible, config.maxTokens, limiteModele);
  return { cout: Math.ceil(fixe + maxTokens * t.sortie), maxTokens };
}

const valeur = (s) => {
  const n = parseFloat(s);
  return /k$/i.test(String(s)) ? n * 1000 : n;
};
const plusPetit = (options) => [...options].filter((x) => !Number.isNaN(valeur(x))).sort((a, b) => valeur(a) - valeur(b))[0];

// Options les moins chères du modèle : réflexion minimale, recherche web coupée, petite résolution…
export function reglagesEconomiques(m) {
  const o = {};
  for (const { name, schema = {} } of m.parameters || []) {
    const choix = schema.enum;
    if (['reasoning_effort', 'effort', 'thinking_level'].includes(name) && choix) {
      const v = ['none', 'off', 'minimal', 'low', 'medium'].find((x) => choix.includes(x));
      if (v) o[name] = v;
    } else if (name === 'thinking_budget' && schema.minimum !== undefined) o[name] = schema.minimum;
    else if (schema.type === 'boolean' && /^(enable_thinking|enable_reasoning|show_reasoning|thinking_display|web_search|enable_web_search|generate_audio|tool_.+)$/.test(name)) o[name] = false;
    else if (name === 'quality' && choix?.includes('low')) o[name] = 'low';
    else if (['duration', 'resolution'].includes(name)) {
      const v = choix ? plusPetit(choix) : schema.minimum;
      if (v !== undefined) o[name] = v;
    } else if (name === 'max_output_tokens' && schema.minimum !== undefined) o[name] = schema.minimum;
  }
  return o;
}

const RESERVES = new Set(['chat', 'model', 'image_url', 'uid', 'token', 'max_points', 'confirm', 'nocache', 'detail', 'max_tokens']);

// Paramètres propres au modèle passés dans l'URL, ex. &duration=5&aspect_ratio=9:16
export function reglagesUtilisateur(m, query) {
  const o = {};
  for (const { name, schema = {} } of m.parameters || []) {
    const brut = query[name];
    if (RESERVES.has(name) || typeof brut !== 'string') continue;
    let v = brut;
    if (schema.type === 'boolean') v = ['1', 'true', 'oui'].includes(brut.toLowerCase());
    else if (schema.type === 'number') v = Number(brut);
    const horsLimites = schema.type === 'number' && (!Number.isFinite(v) || v < (schema.minimum ?? -Infinity) || v > (schema.maximum ?? Infinity));
    if (horsLimites || (schema.enum && !schema.enum.includes(v))) {
      throw new ErreurApi(400, 'parametre_invalide', `Valeur invalide pour « ${name} ».`, { accepte: schema.enum || { min: schema.minimum, max: schema.maximum } });
    }
    o[name] = v;
  }
  return o;
}
