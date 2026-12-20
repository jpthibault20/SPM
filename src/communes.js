// Rattache les points et le tracé aux communes, et décrit la position d'un point
// par les routes qui s'y croisent. Données IGN (BD TOPO).
import { pointA, preparer } from './geo.js'

const WFS = 'https://data.geopf.fr/wfs?'
const LIMITE = 50 // m : plus près que ça d'une autre commune, le rattachement est à vérifier
const CROISEMENT = 25 // m : rayon dans lequel on cherche les routes d'un carrefour
const COUPURE = 1000 // m : une sortie de commune plus courte que ça ne compte pas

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

async function contours(coords) {
  const liste = await objets('commune', ['nom_officiel'], boite(coords, LIMITE * 2))
  return liste.map((f) => {
    const anneaux = f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates.flat()
    const cadre = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [x, y] of anneaux.flat()) {
      cadre[0] = Math.min(cadre[0], x)
      cadre[1] = Math.min(cadre[1], y)
      cadre[2] = Math.max(cadre[2], x)
      cadre[3] = Math.max(cadre[3], y)
    }
    return { nom: f.properties.nom_officiel, anneaux, cadre }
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

// Passages de la course dans une commune, tous tours compris : [{ de, a }] en mètres.
export function passagesCommune(j, nom) {
  // un tour, avec le raccord entre la fin du tracé et son début
  const tour = j.d.tours > 1 ? (j.parcours.longueur - j.tour) / (j.d.tours - 1) : j.tour
  const bruts = Array.from({ length: j.d.tours }, (_, n) => (j.d.communes ?? []).filter((c) => c.nom === nom).map((c) => ({ de: c.de + n * tour, a: c.a + n * tour })))
    .flat().filter((p) => p.de < j.fin).map((p) => ({ de: p.de, a: Math.min(p.a, j.fin) }))
  const reunis = []
  for (const p of bruts) {
    if (reunis.length && p.de - reunis.at(-1).a < COUPURE) {
      reunis.at(-1).a = p.a
      reunis.at(-1).morceaux.push(p)
    } else reunis.push({ ...p, morceaux: [p] })
  }
  // moins de 100 m : la route longe la limite ou coupe un angle
  return reunis.filter((p) => p.a - p.de >= 100)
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
  return coords.map((coord, i) => ({
    commune: communes.find((c) => contient(c, coord))?.nom ?? null,
    limite: communes.filter((c) => !contient(c, coord) && c.anneaux.some((a) => distance(coord, a) < LIMITE)).map((c) => c.nom),
    position: decrire(coord, routes[Math.floor(i / 40)]),
  }))
}
