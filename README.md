# API Poe

API REST en GET pour tous les modèles de Poe, avec rotation des clés de `poe.txt` et plafond de points.

## Démarrer (Node 20.10 ou plus)

Créez `poe.txt` avec une clé Poe par ligne, puis :

```bash
npm install
npm start     # http://localhost:3000
npm test      # faux serveur Poe, aucun point dépensé
npm run verifier   # met à jour MODELES.md et modeles.json, aucun point dépensé
```

## Routes

| Route | Rôle |
|---|---|
| `GET /api/poe?chat=...&model=...&uid=123` | Texte, conversation suivie par `uid` |
| `GET /api/poe?chat=...&model=...&image_url=URL&uid=123` | Texte + image, les questions suivantes n'ont plus besoin de `image_url` |
| `POST /api/poe` | Mêmes paramètres en JSON, plus `images` : jusqu'à 4 images (URL ou `data:image/...;base64,...`) |
| `GET /api/poe/models` | Tous les modèles, du moins cher au plus cher (`?accessible=1`, `?gratuit=1`, `?vision=1`, `?q=claude`) |
| `GET /api/poe/quota` | Solde de chaque clé (0 point) |
| `GET /api/poe/reset?uid=123` | Efface une conversation |

Si l'adresse de l'image contient `&`, encodez-la avec `encodeURIComponent()`.

### Paramètres facultatifs

| Paramètre | Effet |
|---|---|
| `max_points=100` | Change le plafond pour cette requête (50 par défaut) |
| `confirm=1` | Autorise un modèle sans prix plafonnable (image, vidéo, audio) |
| `nocache=1` | Force une nouvelle réponse |
| `detail=high` | Image en 1536 px au lieu de 768 (utile pour lire du petit texte) |
| `token=...` | Obligatoire si `API_TOKEN` est défini |
| autres | Réglages propres au modèle, ex. `duration=5`, `aspect_ratio=9:16` (voir `parametres` dans `/api/poe/models`) |

## Réduction de la consommation

- Coût estimé avant l'envoi : au-dessus du plafond, rien n'est envoyé.
- Longueur de réponse calculée selon le prix du modèle.
- Réflexion au minimum, recherche web et outils coupés.
- Historique limité aux 6 derniers messages et à 4 000 caractères.
- Image réduite à 768 px, seule la dernière est renvoyée.
- Question identique dans le même contexte : réponse du cache, 0 point.

Le plafond repose sur une estimation des tokens d'entrée : un léger dépassement reste possible.

## Rotation des clés

Tour de rôle sur `poe.txt` (une clé par ligne, relu automatiquement s'il change). Clé invalide : écartée. Limite de débit : pause. Solde trop bas : clé sautée. Modèle réservé aux abonnés : seules les clés avec abonnement ou points achetés sont essayées, les autres modèles restent disponibles. Si Poe ne répond pas, la requête n'est pas relancée, pour ne pas payer deux fois.

## Déployer sur Vercel

1. Sur [vercel.com/new](https://vercel.com/new), importez ce dépôt.
2. Fournissez les clés, au choix :
   - `poe.txt`, déjà présent à la racine du dépôt ;
   - ou la variable d'environnement `POE_KEYS` (clés séparées par des virgules ou une par ligne), qui remplace `poe.txt`.

   Ajoutez aussi la variable `API_TOKEN` : un mot de passe de votre choix, à mettre ensuite dans les URL avec `&token=...`.
3. Pour que la conversation par `uid` soit conservée, ajoutez une base **Upstash Redis** dans l'onglet *Storage* du projet, puis redéployez. Sans elle, Vercel oublie les conversations dès que le serveur se met en veille.

Une génération qui dépasse 280 secondes (certaines vidéos) est abandonnée sur Vercel.

## Configuration (variables d'environnement)

| Variable | Défaut |
|---|---|
| `PORT` | 3000 |
| `POE_KEYS` | vide (utilise `poe.txt`) |
| `API_TOKEN` | vide (API ouverte à tous) |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | vides (conversations dans des fichiers) |
| `DEFAULT_MODEL` | `gemma-4-31b` |
| `MAX_POINTS` | 50 |
| `MAX_TOKENS` | 2048 |
| `HISTORY_MESSAGES` / `HISTORY_CHARS` | 6 / 4000 |
| `CONVERSATION_TTL_HOURS` / `CACHE_TTL_HOURS` | 24 / 24 |

## Limites à connaître

- **Accès** (vérifié le 23/12/2026) : les 291 modèles du catalogue Poe sont dans l'API, mais Poe en réserve 285 aux abonnés. Liste complète dans [MODELES.md](MODELES.md). Dès qu'une clé de `poe.txt` a un abonnement ou des points achetés, l'API l'utilise pour ces modèles.
- `grok-imagine-video` est ouvert aux comptes gratuits, mais 300 points ne suffisent pas, même pour 1 seconde.
- Les nouveaux modèles de Poe apparaissent automatiquement (catalogue relu toutes les heures).
- **Conditions de Poe** : [la politique d'utilisation](https://poe.com/pages/usage-guidelines) interdit de contourner les limites. Cumuler des comptes gratuits peut entraîner leur suspension.
- **En ligne** : définissez `API_TOKEN`. Sans lui, toute personne qui a l'adresse peut utiliser vos points et lire une conversation en devinant son `uid`.
- `poe.txt` est dans le dépôt : si celui-ci est public, tout le monde peut utiliser ces clés. N'y mettez pas la clé d'un compte payant, utilisez plutôt `POE_KEYS`.
