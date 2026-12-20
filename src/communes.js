// Rattache les points et le tracé aux communes, et décrit la position d'un point
// par les routes qui s'y croisent. Données IGN (BD TOPO).
import { passages, pointA, preparer } from './geo.js'

const WFS = 'https://data.geopf.fr/wfs?'
const LIMITE = 50 // m : plus près que ça d'une autre commune, le rattachement est à vérifier
const CROISEMENT = 25 // m : rayon dans lequel on cherche les routes d'un carrefour
const COUPURE = 1000 // m : une sortie du secteur d'un village plus courte que ça ne compte pas

// À changer quand ce qui est cherché à l'IGN change : les fichiers déjà remplis seront refaits.
export const REGLE = 3

const EST = 111320 * Math.cos((48.8 * Math.PI) / 180)
const NORD = 110574

async function objets(couche, champs, filtre) {
  const r = await fetch(WFS + new URLSearchParams({
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: 'BDTOPO_V3:' + couche,
    OUTPUTFORMAT: 'application/json', SRSNAME: 'EPSG:4326', COUNT: '5000', PROPERTYNAME: ['geometrie', ...champs].join(), CQL_FILTER: filtre,
  }), { signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`l'IGN a répondu ${r.status}`)
  return (await r.json()).features
}

const boite = (coords, marge) => {
  const bord = (i, f, m) => (f(...coords.map((c) => c[i])) + m).toFixed(5)
  const [dx, dy] = [marge / EST, marge / NORD]
  return `BBOX(geometrie,${bord(0, Math.min, -dx)},${bord(1, Math.min, -dy)},${bord(0, Math.max, dx)},${bord(1, Math.max, dy)},'EPSG:4326')`
}

// distance en mètres d'un point à une ligne
function distance(p, ligne) {
  let min = Infinity
  for (let i = 1; i < ligne.length; i++) {
    const ax = (ligne[i - 1][0] - p[0]) * EST
    const ay = (ligne[i - 1][1] - p[1]) * NORD
    const ux = (ligne[i][0] - ligne[i - 1][0]) * EST
    const uy = (ligne[i][1] - ligne[i - 1][1]) * NORD
    const l2 = ux * ux + uy * uy
    const t = l2 ? Math.max(0, Math.min(1, -(ax * ux + ay * uy) / l2)) : 0
    min = Math.min(min, Math.hypot(ax + t * ux, ay + t * uy))
  }
  return min
}

function contient({ cadre, anneaux }, [x, y]) {
  if (x < cadre[0] || x > cadre[2] || y < cadre[1] || y > cadre[3]) return false
  let dedans = false
  for (const a of anneaux) {
    for (let i = 1; i < a.length; i++) {
      const [ax, ay] = a[i - 1]
      const [bx, by] = a[i]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) dedans = !dedans
    }
  }
  return dedans
}

// Les anciennes communes (associées ou déléguées, comme Griesbach-le-Bastberg à Bouxwiller)
// comptent à part : elles passent avant la commune qui les contient.
async function contours(coords) {
  const zone = boite(coords, LIMITE * 2)
  const [communes, anciennes] = await Promise.all([
    objets('commune', ['nom_officiel', 'code_insee'], zone),
    objets('commune_associee_ou_deleguee', ['nom_officiel', 'code_insee_de_la_commune_de_rattach'], zone),
  ])
  return [...anciennes, ...communes].map((f) => {
    const anneaux = f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates.flat()
    const cadre = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [x, y] of anneaux.flat()) {
      cadre[0] = Math.min(cadre[0], x)
      cadre[1] = Math.min(cadre[1], y)
      cadre[2] = Math.max(cadre[2], x)
      cadre[3] = Math.max(cadre[3], y)
    }
    return { nom: f.properties.nom_officiel, code: f.properties.code_insee, mere: f.properties.code_insee_de_la_commune_de_rattach, anneaux, cadre }
  })
}

// Communes traversées, en mètres depuis le début du GPX : [{ nom, de, a }]
export async function traversees(trace) {
  const parcours = preparer(trace)
  const communes = await contours(trace)
  const liste = []
  for (let m = 0; m <= parcours.longueur; m += 25) {
    const coord = pointA(parcours, m)
    const derniere = liste.at(-1)
    // le plus souvent, on est encore dans la même commune
    const ici = derniere && contient(derniere.commune, coord) ? derniere.commune : communes.find((c) => contient(c, coord))
    if (ici && ici === derniere?.commune && m - derniere.a <= 25) derniere.a = m
    else if (ici) liste.push({ commune: ici, de: m, a: m })
  }
  return liste.map(({ commune, de, a }) => ({ nom: commune.nom, de, a }))
}

// Les villages d'un jour sont ceux du tableau des horaires, et eux seuls. Un endroit va
// au village traversé de sa commune (le plus proche s'il y en a plusieurs) ; si la course
// n'en traverse aucun dans cette commune, au village traversé le plus proche.
export function rattachement(d, parcours) {
  const communes = d.communes ?? []
  const villages = (d.villages ?? []).map((v) => {
    const [m] = passages(parcours, v.coord).passages
    return { nom: v.nom, coord: v.coord, commune: communes.find((c) => m >= c.de - 25 && m <= c.a + 25)?.nom }
  })
  const traversee = (commune) => villages.some((v) => v.commune === commune)
  const village = (commune, coord) => {
    const dedans = villages.filter((v) => v.commune === commune)
    let proche = { nom: commune, d: Infinity }
    for (const v of dedans.length ? dedans : villages) {
      const d = Math.hypot((v.coord[0] - coord[0]) * EST, (v.coord[1] - coord[1]) * NORD)
      if (d < proche.d) proche = { nom: v.nom, d }
    }
    return proche.nom
  }

  // le tracé, découpé de la même façon : [{ nom, de, a, propre }]
  const secteurs = []
  for (const c of communes) {
    for (let m = c.de; m <= c.a; m += 100) {
      const nom = village(c.nom, pointA(parcours, m))
      const a = Math.min(m + 100, c.a)
      const dernier = secteurs.at(-1)
      const propre = traversee(c.nom)
      if (dernier?.nom === nom && dernier.propre === propre && m - dernier.a <= 25) dernier.a = a
      else secteurs.push({ nom, de: m, a, propre })
    }
  }
  return { village, traversee, secteurs }
}

// Passages de la course près d'un village, tous tours compris : [{ de, a, morceaux }] en mètres.
export function passagesVillage(j, nom) {
  // un tour, avec le raccord entre la fin du tracé et son début
  const tour = j.d.tours > 1 ? (j.parcours.longueur - j.tour) / (j.d.tours - 1) : j.tour
  const bruts = Array.from({ length: j.d.tours }, (_, n) => j.secteurs.filter((c) => c.nom === nom).map((c) => ({ ...c, de: c.de + n * tour, a: c.a + n * tour })))
    .flat().filter((p) => p.de < j.fin).map((p) => ({ ...p, a: Math.min(p.a, j.fin) }))
  const reunis = []
  for (const p of bruts) {
    if (reunis.length && p.de - reunis.at(-1).a < COUPURE) {
      reunis.at(-1).a = p.a
      reunis.at(-1).morceaux.push(p)
    } else reunis.push({ de: p.de, a: p.a, morceaux: [p] })
  }
  return reunis
}

// --- Position d'un point

const ABREGES = { R: 'rue', RTE: 'route', CHE: 'chemin', PL: 'place', AV: 'avenue', IMP: 'impasse', ALL: 'allée', BD: 'boulevard' }
const PETITS = ['de', 'des', 'du', 'la', 'le', 'les', 'l', 'd', 'et', 'aux', 'au', 'en', 'à', 'sur']

// « R DE L EGLISE » devient « Rue de l'Eglise »
function nomPropre(nom) {
  if (nom !== nom.toUpperCase()) return nom
  const mots = nom.split(/\s+/).map((m, i) => {
    const bas = (i === 0 && ABREGES[m]?.toLowerCase()) || m.toLowerCase()
    return i && PETITS.includes(bas) ? bas : bas.replace(/^(d'|l')?(.)/, (_, p = '', c) => p + c.toUpperCase())
  })
  return mots.join(' ').replace(/\b([ld]) /g, "$1'")
}

function decrire(coord, troncons) {
  const voies = new Map()
  let sansNom = null
  for (const { geometry, properties: p } of troncons) {
    const d = distance(coord, geometry.coordinates)
    if (d > CROISEMENT) continue
    const rue = p.nom_voie_ban_gauche || p.nom_voie_ban_droite || p.nom_collaboratif_gauche || p.nom_collaboratif_droite
    const nom = p.cpx_numero || (rue && nomPropre(rue))
    if (!nom) {
      if (d < 15 && !/bac|piste cyclable/i.test(p.nature)) sansNom = /chemin|sentier|empierrée|escalier/i.test(p.nature) ? 'un chemin' : 'une rue sans nom'
      continue
    }
    const v = voies.get(nom) ?? { nom, d: Infinity, numero: Boolean(p.cpx_numero), rue: null }
    v.d = Math.min(v.d, d)
    v.rue ??= p.cpx_numero && rue ? nomPropre(rue) : null
    voies.set(nom, v)
  }
  const liste = [...voies.values()].sort((a, b) => b.numero - a.numero || a.d - b.d)
  if (!liste.length) return sansNom ? `Sur ${sansNom}` : ''
  if (liste.length > 1) return `Croisement ${liste.slice(0, 3).map((v) => v.nom).join(' / ')}`
  const [v] = liste
  return v.nom + (v.rue ? ` (${v.rue})` : '') + (sansNom ? `, au niveau d'${sansNom}` : '')
}

// Pour chaque coordonnée : { commune, limite: [communes toutes proches], position }
export async function situer(coords) {
  const paquets = []
  for (let i = 0; i < coords.length; i += 40) paquets.push(coords.slice(i, i + 40))
  const champs = ['nature', 'cpx_numero', 'nom_voie_ban_gauche', 'nom_voie_ban_droite', 'nom_collaboratif_gauche', 'nom_collaboratif_droite']
  const [communes, ...routes] = await Promise.all([
    contours(coords),
    ...paquets.map((p) => objets('troncon_de_route', champs, p.map((c) => boite([c], CROISEMENT + 5)).join(' OR '))),
  ])
  const pres = (c, coord) => c.anneaux.some((a) => distance(coord, a) < LIMITE)
  return coords.map((coord, i) => {
    const ici = communes.find((c) => contient(c, coord))
    const limite = communes.filter((c) => !contient(c, coord) && pres(c, coord))
    // au bord d'une ancienne commune sans autre voisine : de l'autre côté, c'est la commune mère
    if (ici?.mere && !limite.length && pres(ici, coord)) limite.push(...communes.filter((c) => c.code === ici.mere))
    return { commune: ici?.nom ?? null, limite: [...new Set(limite.map((c) => c.nom))], position: decrire(coord, routes[Math.floor(i / 40)]) }
  })
}
