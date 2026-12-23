const nombre = (nom, defaut) => {
  const v = Number(process.env[nom]);
  return process.env[nom] !== undefined && Number.isFinite(v) ? v : defaut;
};

export const config = {
  port: nombre('PORT', 3000),
  poeUrl: process.env.POE_BASE_URL || 'https://api.poe.com',
  fichierCles: process.env.POE_KEYS_FILE || 'poe.txt',
  clesEnv: process.env.POE_KEYS || '', // remplace poe.txt sur Vercel (clés séparées par une virgule ou un retour à la ligne)
  dossierData: process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/poe-data' : 'data'),
  // Redis (Upstash) : mémoire durable des conversations sur Vercel
  redisUrl: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '',
  redisToken: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '',
  delaiMediaMs: process.env.VERCEL ? 280e3 : 600e3, // Vercel coupe à 300 s
  apiToken: process.env.API_TOKEN || '', // si défini, &token=... devient obligatoire
  modeleDefaut: process.env.DEFAULT_MODEL || 'gemma-4-31b', // 0 point
  maxPoints: nombre('MAX_POINTS', 50), // plafond de points par réponse
  maxTokens: nombre('MAX_TOKENS', 2048), // longueur maximale (modèles payants)
  minTokens: nombre('MIN_TOKENS', 120), // en dessous, la réponse serait inutilisable : on refuse
  historiqueMessages: nombre('HISTORY_MESSAGES', 6),
  historiqueCaracteres: nombre('HISTORY_CHARS', 4000),
  conversationTtlMs: nombre('CONVERSATION_TTL_HOURS', 24) * 3600e3,
  cacheTtlMs: nombre('CACHE_TTL_HOURS', 24) * 3600e3,
};

export class ErreurApi extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
