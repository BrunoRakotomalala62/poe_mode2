// Télécharge l'image, refuse les adresses internes, la réduit (moins de pixels = moins de tokens).
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import sharp from 'sharp';
import { ErreurApi } from './config.js';

const TAILLE_MAX = 15 * 1024 * 1024;
const v4 = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) v4.addSubnet(a, p, 'ipv4');
const v6 = new net.BlockList();
v6.addSubnet('2000::', 3, 'ipv6'); // seules les adresses IPv6 publiques sont admises
const v6Interdit = new net.BlockList();
for (const [a, p] of [['2002::', 16], ['2001::', 32], ['2001:db8::', 32]]) v6Interdit.addSubnet(a, p, 'ipv6');

export const ipPublique = (ip) => {
  if (net.isIPv4(ip)) return !v4.check(ip, 'ipv4');
  return net.isIPv6(ip) && v6.check(ip, 'ipv6') && !v6Interdit.check(ip, 'ipv6');
};
const interdit = () => new ErreurApi(400, 'image_url_interdite', "Cette adresse d'image n'est pas publique.");

// Le contrôle se fait au moment de la connexion : un DNS changeant ne peut pas le contourner.
function resoudre(hote, options, cb) {
  dns.lookup(hote, { ...options, all: true }, (err, adresses) => {
    if (err) return cb(err);
    if (!adresses.length || adresses.some((a) => !ipPublique(a.address))) return cb(interdit());
    options.all ? cb(null, adresses) : cb(null, adresses[0].address, adresses[0].family);
  });
}

function telecharger(adresse, sauts = 3) {
  return new Promise((ok, ko) => {
    let url;
    try {
      url = new URL(adresse);
    } catch {
      return ko(new ErreurApi(400, 'image_url_invalide', 'image_url doit être une adresse http(s) complète.'));
    }
    if (!['http:', 'https:'].includes(url.protocol)) return ko(new ErreurApi(400, 'image_url_invalide', 'image_url doit commencer par http:// ou https://.'));
    const hote = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(hote) && !ipPublique(hote)) return ko(interdit());

    const req = (url.protocol === 'https:' ? https : http).get(url, {
      lookup: resoudre,
      signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; poe-api/1.0)', Accept: 'image/*' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (!sauts) return ko(new ErreurApi(400, 'image_inaccessible', 'Trop de redirections.'));
        let suivante;
        try {
          suivante = new URL(res.headers.location, url).href;
        } catch {
          return ko(new ErreurApi(400, 'image_inaccessible', 'Redirection invalide.'));
        }
        return telecharger(suivante, sauts - 1).then(ok, ko);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return ko(new ErreurApi(400, 'image_inaccessible', `L'image répond HTTP ${res.statusCode}.`));
      }
      const morceaux = [];
      let taille = 0;
      res.on('data', (d) => {
        taille += d.length;
        if (taille > TAILLE_MAX) return res.destroy(new ErreurApi(413, 'image_trop_lourde', 'Image supérieure à 15 Mo.'));
        morceaux.push(d);
      });
      res.on('end', () => ok(Buffer.concat(morceaux)));
      res.on('error', ko);
    });
    req.on('error', (e) => ko(e instanceof ErreurApi ? e : new ErreurApi(400, 'image_inaccessible', `Téléchargement impossible (${e.code || e.message}).`)));
  });
}

export async function reduireImage(tampon, cote) {
  try {
    const jpeg = await sharp(tampon, { limitInputPixels: 60e6 })
      .rotate()
      .resize(cote, cote, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    throw new ErreurApi(400, 'image_illisible', "Le contenu de image_url n'est pas une image lisible.");
  }
}

// Accepte une adresse http(s) ou une image intégrée (data:image/…;base64,…).
export async function preparerImage(source, cote) {
  const integree = /^data:image\/[\w.+-]+;base64,/i.exec(source);
  return reduireImage(integree ? Buffer.from(source.slice(integree[0].length), 'base64') : await telecharger(source), cote);
}
