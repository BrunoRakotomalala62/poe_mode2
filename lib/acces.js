// Résultat de `npm run verifier` : quels modèles Poe ouvre par API aux comptes gratuits.
import donnees from '../modeles.json' with { type: 'json' };

const acces = donnees.compte_gratuit;

export const ouvertAuxComptesGratuits = (id) => acces[id] ?? null;
export const modelesAccessibles = () => Object.keys(acces).filter((id) => acces[id]);
