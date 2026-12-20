// Contenu d'un fichier de jour, références des points et import de fichiers.
import { types } from './config.js'

export const typeDe = (id) => types.find((t) => t.id === id)

export const vide = () => ({
  depart: null, // heure du départ réel, « 13:30 »
  dernierDepart: null, // contre-la-montre : heure de départ du dernier coureur
  moyennes: [36, 42], // km/h, lente puis rapide
  tours: 1, // nombre de fois où le tracé est parcouru
  trace: [],
  altitudes: null, // { pas, valeurs }
  // { type, num, coord, consigne, personnes, choix }, choix : rangs des passages où le point compte
  // lieu : commune et position trouvées par l'IGN ; commune et position : corrections faites à la main
  points: [],
  villages: null, // [{ nom, coord, manuel }], null tant que la recherche n'a pas été faite
  villagesRetires: [],
  communes: null, // communes traversées sur un tour : [{ nom, de, a }] en mètres depuis le début du GPX
  rattachement: null, // version de la recherche des communes (REGLE)
  // Ajoutés à chaque modification : fichier (son nom), modifieLe (date) et,
  // pour une proposition faite sur le site, partiDe (date de la version de départ).
})

export function lireJour(texte) {
  const d = JSON.parse(texte)
  if (!Array.isArray(d?.trace) || !Array.isArray(d.points)) throw new Error("ce n'est pas un fichier de parcours")
  return { ...vide(), ...d }
}

// --- Références

export function reference(p) {
  const t = typeDe(p.type)
  return t.unique ?? (t.code ? `POI_${t.code} #${String(p.num).padStart(3, '0')}` : p.nom ?? t.nom)
}

export const personnes = (p) => p.personnes ?? typeDe(p.type).personnes ?? 0

// forme courte pour les liens et la recherche : S12
export const refCourte = (p) => typeDe(p.type).unique ?? (typeDe(p.type).code ? typeDe(p.type).code + p.num : null)

// « POI_S #012 », « poi_(s) 12 », « S12 », « 12 »
export function lireReference(texte) {
  const brut = texte.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const fixe = types.find((t) => t.unique === brut)
  if (fixe) return { type: fixe.id }
  const [, code, num] = brut.match(/^(?:POI)?([A-Z]*?)0*(\d+)$/) ?? []
  if (!num) return null
  if (!code) return { num: Number(num) }
  const type = types.find((t) => t.code === code)
  return type ? { type: type.id, num: Number(num) } : null
}

const diese = (n) => '#' + String(n).padStart(3, '0')

// « #002 à #005 », ou « #002, #004 » si les numéros ne se suivent pas
export const listeNumeros = (nums) =>
  nums.length > 2 && nums.every((n, i) => n === nums[0] + i) ? `${diese(nums[0])} à ${diese(nums.at(-1))}` : nums.map(diese).join(', ')

// Un numéro par passage : ceux du fichier, puis les suivants s'il en manque.
export function numerosPassages({ num, nums = [num] }, combien) {
  const liste = nums.slice(0, combien)
  while (liste.length < combien) liste.push(Math.max(...liste) + 1)
  return liste
}

// points calculés par charger() : un GPM sur une boucle y figure une fois par numéro
const tousLesPoints = (jours) => jours.flatMap((j) => j.points.filter((p) => !p.auto).map((p) => ({ ...p, jourId: j.id })))

// Un numéro ne sert qu'une fois sur l'ensemble des jours.
export function numeroSuivant(jours, jour, typeId) {
  const type = typeDe(typeId)
  if (!type.code) return undefined
  const points = tousLesPoints(jours)
  const famille = type.zone ? types.filter((t) => t.zone?.nom === type.zone.nom).map((t) => t.id) : [typeId]
  if (type.zone) {
    // compléter d'abord une zone commencée ce jour-là
    const autre = famille.find((id) => id !== typeId)
    const seul = points.filter((p) => p.jourId === jour.id && p.type === autre && !points.some((q) => q.type === typeId && q.num === p.num))
    if (seul.length) return Math.min(...seul.map((p) => p.num))
  }
  return Math.max(0, ...points.filter((p) => famille.includes(p.type)).map((p) => p.num)) + 1
}

// Renvoie la raison du refus, ou null si la référence est libre.
export function refusReference(jours, jour, { type, num }, index = -1) {
  const t = typeDe(type)
  if (t.unique) {
    return jour.d.points.some((p, i) => i !== index && p.type === type) ? `Il y a déjà un point ${t.unique} ce jour-là.` : null
  }
  if (!Number.isInteger(num) || num < 1) return 'Le numéro doit être un entier positif.'
  for (const j of jours) {
    const deja = j.points.some((p) => !p.auto && p.type === type && p.num === num && !(j === jour && p.index === index))
    if (deja) return `${reference({ type, num })} existe déjà (${j.nom}).`
    // une zone commence et finit le même jour
    if (t.zone && j !== jour && j.d.points.some((p) => p.num === num && typeDe(p.type).zone?.nom === t.zone.nom)) {
      return `La zone #${num} est déjà utilisée (${j.nom}).`
    }
  }
  return null
}

// --- Import

const tous = (n, nom) => [...n.getElementsByTagNameNS('*', nom)]
const texteDe = (n, nom) => [...n.children].find((e) => e.localName === nom)?.textContent.trim() ?? ''
const arrondi = (c) => c.map((v) => Number(v.toFixed(6)))
const valide = (c) => c.length === 2 && c.every(Number.isFinite)

// Renvoie { jour } pour un fichier de l'application, sinon { trace, points }.
export async function lireFichier(fichier) {
  let octets = new Uint8Array(await fichier.arrayBuffer())
  // un KMZ est un zip qui contient un KML
  if (octets[0] === 0x50 && octets[1] === 0x4b) {
    const { unzipSync } = await import('fflate')
    const contenu = Object.values(unzipSync(octets, { filter: (f) => /\.kml$/i.test(f.name) }))
    if (!contenu.length) throw new Error('Pas de KML dans ce fichier KMZ.')
    octets = contenu[0]
  }
  const texte = new TextDecoder().decode(octets)
  if (texte.trimStart().startsWith('{')) {
    try {
      return { jour: lireJour(texte) }
    } catch {
      throw new Error("Ce fichier JSON n'est pas un fichier de parcours.")
    }
  }
  const doc = new DOMParser().parseFromString(texte, 'application/xml')
  const racine = doc.documentElement.localName
  const lu = doc.querySelector('parsererror') ? null : racine === 'gpx' ? lireGpx(doc) : racine === 'kml' ? lireKml(doc) : null
  if (!lu) throw new Error("Ce fichier n'est ni un GPX ni un KML valide.")
  if (lu.trace.length < 2 && !lu.points.length) throw new Error('Ce fichier ne contient ni tracé ni point.')
  return lu
}

function point(nom, coord, consigne) {
  const p = { ...lireNom(nom), coord: arrondi(coord) }
  p.consigne = [p.consigne, consigne].filter(Boolean).join('\n')
  return p
}

// « POI_S #016 x2 + barrière » : signaleur 16, 2 personnes, consigne « + barrière ».
// « Barrière », « Sig x2 » : type reconnu, le numéro sera donné à l'import.
export function lireNom(nom) {
  const simple = nom.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  let p
  let reste
  const ref = simple.match(/^POIS?[\s_]*\(?([a-z]+)\)?\s*#?\s*0*(\d+)/i)
  const type = ref ? types.find((t) => t.code === ref[1].toUpperCase()) : types.find((t) => t.unique === simple.toUpperCase() || t.mots?.some((m) => simple.toLowerCase().startsWith(m)))
  if (!type) return { type: 'autre', nom: nom.trim() || 'Sans nom', consigne: '' }
  if (ref) {
    p = { type: type.id, num: Number(ref[2]) }
    reste = nom.trim().normalize('NFC').slice(ref[0].length)
  } else {
    p = { type: type.id }
    reste = type.unique ? '' : nom.trim().normalize('NFC').replace(/^\S+/, '')
  }
  const effectif = reste.match(/^\s*x\s*(\d+)/i)
  if (effectif) {
    p.personnes = Number(effectif[1])
    reste = reste.slice(effectif[0].length)
  }
  p.consigne = reste.trim()
  return p
}

function lireGpx(doc) {
  const coord = (n) => [Number(n.getAttribute('lon')), Number(n.getAttribute('lat'))]
  const trkpt = tous(doc, 'trkpt')
  const trace = (trkpt.length ? trkpt : tous(doc, 'rtept')).map(coord).filter(valide).map(arrondi)
  // Les autres repères d'un GPX sont en général des indications de guidage.
  const points = tous(doc, 'wpt').map((w) => point(texteDe(w, 'name'), coord(w), texteDe(w, 'desc'))).filter((p) => p.type !== 'autre')
  return { trace, points }
}

function lireKml(doc) {
  const coords = (n) => n.textContent.trim().split(/\s+/).map((c) => c.split(',').slice(0, 2).map(Number)).filter(valide).map(arrondi)
  const trace = tous(doc, 'LineString').flatMap((l) => tous(l, 'coordinates').flatMap(coords))
  const points = []
  const sansNom = []
  const parStyle = {} // types déjà rencontrés pour chaque style de repère
  for (const pm of tous(doc, 'Placemark')) {
    const c = tous(pm, 'Point').flatMap((p) => tous(p, 'coordinates').flatMap(coords))[0]
    if (!c) continue
    const html = new DOMParser().parseFromString(texteDe(pm, 'description').replace(/<br\s*\/?>/gi, '\n'), 'text/html')
    const p = point(texteDe(pm, 'name'), c, html.body.textContent.trim())
    points.push(p)
    const style = texteDe(pm, 'styleUrl')
    if (!texteDe(pm, 'name')) sansNom.push([p, style])
    else if (p.type !== 'autre') ((parStyle[style] ??= {})[p.type] ??= []).push(p)
  }
  // repère sans nom : il a l'apparence d'un type, on le lui donne
  for (const [p, style] of sansNom) {
    const [type] = Object.entries(parStyle[style] ?? {}).sort((a, b) => b[1].length - a[1].length)[0] ?? []
    if (!type || typeDe(type).unique) continue
    delete p.nom
    Object.assign(p, { type, consigne: 'Sans nom dans le KML, à vérifier' })
  }
  return { trace, points }
}

// Ajoute des points importés. Ceux déjà présents ce jour-là sont mis à jour :
// même référence, ou même type au même endroit pour les repères sans numéro.
// autres : les autres jours ; position : sert à numéroter dans l'ordre de la course.
export function fusionner(d, points, autres, position) {
  const bilan = { ajoutes: 0, existants: 0, numerotes: 0 }
  const memeEndroit = (a, b) => Math.abs(a[0] - b[0]) < 2e-5 && Math.abs(a[1] - b[1]) < 2e-5
  const aNumeroter = []
  for (const p of points) {
    const numerote = typeDe(p.type).code && p.num === undefined
    const deja = d.points.find((q) => q.type === p.type && (numerote || p.type === 'autre' ? memeEndroit(q.coord, p.coord) : reference(q) === reference(p)))
    if (deja) {
      bilan.existants++
      deja.coord = p.coord
      if (p.personnes !== undefined) deja.personnes = p.personnes
      // une consigne écrite dans l'application n'est pas écrasée
      if (!deja.consigne) deja.consigne = p.consigne
    } else if (numerote) aNumeroter.push(p)
    else {
      bilan.ajoutes++
      d.points.push(p)
    }
  }
  const rang = new Map(aNumeroter.map((p) => [p, position(p.coord)]))
  for (const p of aNumeroter.sort((a, b) => rang.get(a) - rang.get(b))) {
    const pris = [d, ...autres].flatMap((x) => x.points).filter((q) => q.type === p.type).flatMap((q) => q.nums ?? [q.num])
    d.points.push({ ...p, num: Math.max(0, ...pris) + 1 })
    bilan.ajoutes++
    bilan.numerotes++
  }
  return bilan
}

// Villages trouvés par l'IGN, corrigés de ce que l'utilisateur a retiré ou ajouté.
export function fusionnerVillages(d, trouves) {
  const manuels = (d.villages ?? []).filter((v) => v.manuel)
  d.villages = [...trouves.filter((v) => !d.villagesRetires.includes(v.nom)), ...manuels]
}
