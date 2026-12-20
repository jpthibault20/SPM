import { passagesVillage, rattachement, REGLE, situer, traversees } from './communes.js'
import { contact, titre, jours as config, types } from './config.js'
import { denivele, passages, pointA, portion, preparer } from './geo.js'
import { fusionner, fusionnerVillages, lireFichier, lireJour, lireReference, listeNumeros, numerosPassages, numeroSuivant, personnes, refCourte, reference, refusReference, typeDe, vide } from './donnees.js'
import { adresse, altitudes, villages } from './ign.js'
import { CALQUES_POINTS, ajouterCalques, ajouterCommandes, changerFond, creerCarte, dessinerPicto, majPoints, majTraces, maplibregl } from './carte.js'
import { dessinerProfil } from './profil.js'
import { empreinte } from './empreinte.js'

const EN_LOCAL = import.meta.env.DEV

const $ = (id) => document.getElementById(id)

function el(nom, attributs = {}, ...enfants) {
  const e = document.createElement(nom)
  for (const [k, v] of Object.entries(attributs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else if (k in e && k !== 'style' && k !== 'list') e[k] = v
    else e.setAttribute(k, v)
  }
  e.append(...enfants.filter((x) => x !== null))
  return e
}

let minuteurMessage
function message(texte, duree = 6000) {
  $('message').replaceChildren(texte)
  // un message qui reste affiché doit pouvoir se fermer
  if (!duree && !texte.endsWith('...')) $('message').append(el('button', { className: 'fermer-message', ariaLabel: 'Fermer le message', onclick: () => message('') }, '×'))
  $('message').hidden = !texte
  clearTimeout(minuteurMessage)
  if (texte && duree) minuteurMessage = setTimeout(() => message(''), duree)
}

const pictos = Object.fromEntries(types.map((t) => [t.id, dessinerPicto(t).toDataURL()]))
const jours = config.map((c, i) => ({ ...c, id: i + 1, visible: true, publie: null, historique: [], brouillon: false, perime: false, enCours: false }))
const typesVisibles = new Set(types.map((t) => t.id))
let carte
let popup
let choisi = null // clé du point dont la fiche est ouverte
let mode = '' // '', 'ajout' ou 'points'
let typeSuivant = null // fin de zone à placer après un début
let jourTiroir = jours[0]

// --- Données

// types qui peuvent ne compter qu'à certains passages (un GPM sur deux tours, par exemple)
const AU_CHOIX = ['sprint', 'gpm', 'ravito-debut', 'poubelle-debut', 'vigilance']
const POSTES = ['signaleur', 'moto', 'barriere', 'vigilance', 'autre']
const cleStockage = (j) => 'parcours:' + j.fichier

// Calcule tout ce qui se déduit du contenu du fichier : kilomètres, zones, alertes.
function charger(j, d) {
  const tour = preparer(d.trace).longueur
  const parcours = d.tours > 1 ? preparer(Array(d.tours).fill(d.trace).flat()) : preparer(d.trace)
  const points = d.points.map((p, index) => ({ ...p, index, cle: `${j.id}-${index}`, jour: j, nom: reference(p), ...passages(parcours, p.coord), alertes: [] }))

  // le kilomètre 0 est au départ réel ; avant, c'est le défilé
  const depart = points.find((p) => p.type === 'depart' && !p.horsParcours)
  const zero = depart ? depart.passages[0] : 0
  const arrivee = points.find((p) => p.type === 'arrivee' && !p.horsParcours)
  // sur une boucle, la ligne d'arrivée est aussi franchie au départ
  const finales = arrivee?.passages.filter((m) => m > zero + 300) ?? []
  const fin = finales.at(-1) ?? parcours.longueur
  if (depart) depart.passages = [zero]
  if (finales.length) arrivee.passages = finales

  for (const p of points) {
    p.tousPassages = p.passages
    const choisis = AU_CHOIX.includes(p.type) && p.choix ? p.passages.filter((_, i) => p.choix.includes(i)) : []
    if (choisis.length) p.passages = choisis
    p.km = p.passages.map((m) => (m - zero) / 1000)
    if (!p.horsParcours) continue
    const ou = Number.isFinite(p.ecart) ? `hors parcours, à ${distance(p.ecart)} du tracé` : 'pas de tracé'
    // un poste peut être à l'écart (carrefours bloqués autour de l'arrivée), pas une ligne ni une zone
    if (POSTES.includes(p.type)) p.note = ou
    else p.alertes.push(ou)
  }

  const zones = []
  for (const p of points) {
    const { zone } = typeDe(p.type)
    if (!zone) continue
    const autre = points.find((q) => q !== p && q.num === p.num && typeDe(q.type).zone?.nom === zone.nom && typeDe(q.type).zone.bout !== zone.bout)
    if (!autre) p.alertes.push(zone.bout === 'debut' ? 'fin de zone manquante' : 'début de zone manquant')
    if (!autre || zone.bout === 'fin' || p.horsParcours || autre.horsParcours) continue
    const avant = zones.length
    const fins = []
    p.passages.forEach((de) => {
      const a = autre.passages.find((m) => m > de)
      if (a === undefined || a > (p.tousPassages.find((m) => m > de) ?? Infinity)) return
      fins.push(a)
      zones.push({ type: p.type, num: p.num, couleur: typeDe(p.type).fond, de: (de - zero) / 1000, a: (a - zero) / 1000, coords: portion(parcours, de, a), tour: Math.floor(de / (tour || 1)) })
    })
    if (zones.length === avant) p.alertes.push('la fin de zone est avant le début')
    else {
      // la fin ne compte qu'aux mêmes tours que le début
      autre.passages = fins
      autre.km = fins.map((m) => (m - zero) / 1000)
    }
  }

  // un GPM franchi quatre fois donne quatre GPM, chacun avec son numéro
  points.splice(0, points.length, ...points.flatMap((p) => {
    if (!typeDe(p.type).parPassage || p.km.length < 2) return [p]
    const nums = numerosPassages(p, p.km.length)
    return nums.map((num, rang) => ({
      ...p, num, nums, rang, kms: p.km, km: [p.km[rang]], passages: [p.passages[rang]],
      cle: rang ? `${p.cle}-${rang}` : p.cle, nom: reference({ type: p.type, num }),
    }))
  }))

  if (d.trace.length && (!depart || zero > 50)) {
    points.push({ type: 'fictif', auto: true, cle: j.id + '-fictif', jour: j, nom: depart ? 'Départ fictif' : 'Départ (début du GPX)', coord: d.trace[0], passages: [0], km: [-zero / 1000], alertes: [] })
  }
  if (d.trace.length && !finales.length && !points.some((p) => p.type === 'arrivee')) {
    points.push({ type: 'arrivee', auto: true, cle: j.id + '-arrivee', jour: j, nom: 'Arrivée (fin du GPX)', coord: d.trace.at(-1), passages: [fin], km: [(fin - zero) / 1000], alertes: [] })
  }
  points.sort((a, b) => a.km[0] - b.km[0])

  const lieux = !d.trace.length ? [] : (d.villages ?? []).flatMap((v, index) => {
    const p = passages(parcours, v.coord)
    return p.horsParcours ? [] : p.passages.filter((m) => m <= fin + 50).map((m) => ({ nom: v.nom, index, km: (m - zero) / 1000 }))
  }).sort((a, b) => a.km - b.km)
    // une route qui frôle deux fois le même village en moins d'un kilomètre
    .filter((v, i, liste) => !liste.slice(0, i).some((u) => u.nom === v.nom && v.km - u.km < 1))

  const { village, traversee, secteurs } = rattachement(d, parcours)
  for (const p of points) {
    // un point déplacé depuis la recherche est à situer de nouveau
    p.situe = p.lieu?.en === String(p.coord) ? p.lieu : null
    p.village = p.commune ?? (p.situe ? village(p.situe.commune, p.coord) : null)
    p.endroit = p.position ?? p.situe?.position ?? ''
    p.aVerifier = ''
    if (p.commune || !p.situe) continue
    const possibles = new Set([p.village, ...p.situe.limite.map((c) => village(c, p.coord))])
    if (possibles.size > 1) p.aVerifier = `à vérifier : limite ${[...possibles].join(' / ')}`
    else if (!traversee(p.situe.commune)) p.aVerifier = `à vérifier : ${p.situe.commune ?? 'commune inconnue'}, pas de village traversé`
  }

  Object.assign(j, { d, tour, parcours, points, zones, lieux, secteurs, zero, fin, longueur: (fin - zero) / 1000 })
}

// Un fichier récupéré sur plusieurs appareils peut contenir deux fois la même référence.
function chercherDoublons() {
  const vus = new Map()
  for (const p of jours.flatMap((j) => j.points)) {
    p.doublon = false
    if (!typeDe(p.type).code) continue
    const deja = vus.get(p.nom)
    if (deja) deja.doublon = p.doublon = true
    else vus.set(p.nom, p)
  }
}

const alertesDe = (p) => (p.doublon ? ['référence en double', ...p.alertes] : p.alertes)

async function chargerJour(j) {
  charger(j, vide())
  let erreur = null
  try {
    const r = await fetch('/parcours/' + encodeURIComponent(j.fichier), { cache: 'no-cache' })
    if (r.ok && !r.headers.get('content-type')?.includes('html')) {
      const brut = await r.text()
      const d = lireJour(brut)
      j.brut = brut
      // en local, la date du fichier dépanne tant qu'il n'a pas été modifié dans l'application
      if (EN_LOCAL && r.headers.get('last-modified')) j.dateFichier = new Date(r.headers.get('last-modified')).toISOString()
      charger(j, d)
      j.publie = JSON.stringify(d)
    } else if (r.status !== 404 && !r.ok) throw new Error(`erreur ${r.status}`)
  } catch (e) {
    erreur = `${j.nom} (${j.fichier}) : ${e.message}.`
  }
  try {
    const b = JSON.parse(localStorage.getItem(cleStockage(j)))
    const d = b && lireJour(b.texte)
    // le brouillon a été publié : il n'a plus lieu d'être
    if (d && JSON.stringify(d) === j.publie) localStorage.removeItem(cleStockage(j))
    else if (d) {
      charger(j, d)
      j.brouillon = true
      j.perime = b.base !== empreinte(j.publie)
    }
  } catch {
    // brouillon illisible ou stockage bloqué : on garde le fichier publié
  }
  return erreur
}

function enregistrer(j) {
  j.brouillon = true
  const base = j.perime ? null : empreinte(j.publie)
  try {
    localStorage.setItem(cleStockage(j), JSON.stringify({ texte: JSON.stringify(j.d), base }))
  } catch {
    message("Le navigateur refuse d'enregistrer : téléchargez le fichier avant de fermer la page.", 0)
  }
  rafraichir()
  if (EN_LOCAL && !j.perime) ecrireFichier(j)
}

// En local, les changements vont directement dans public/parcours/, l'un après l'autre.
function ecrireFichier(j) {
  j.ecriture = (j.ecriture ?? Promise.resolve()).then(async () => {
    const texte = JSON.stringify(j.d)
    if (texte === j.brut) return
    const r = await fetch('/enregistrer/' + j.fichier, { method: 'POST', body: JSON.stringify({ base: empreinte(j.brut), texte }) })
    if (!r.ok) throw new Error(await r.text())
    j.brut = j.publie = texte
    if (JSON.stringify(j.d) !== texte) return // un autre changement suit
    localStorage.removeItem(cleStockage(j))
    j.brouillon = j.perime = false
    afficherBrouillons()
  }).catch((e) => message(`${j.fichier} n'a pas pu être enregistré dans le projet (${e.message}). Vos changements restent dans ce navigateur : rechargez la page.`, 0))
}

// Toute modification passe par ici, pour pouvoir être annulée.
function modifier(j, action) {
  const d = structuredClone(j.d)
  action(d)
  d.fichier = j.fichier
  if (EN_LOCAL) delete d.partiDe
  else if (!j.perime) d.partiDe = (j.publie && lireJour(j.publie).modifieLe) ?? null
  d.modifieLe = new Date().toISOString()
  j.historique.push(j.d)
  charger(j, d)
  enregistrer(j)
  expliquer(() => {}, () => annuler(j))
  situerJour(j).catch(() => {}) // sans réseau, ce sera fait avant l'export
}

// rattachement absent ou fait avec une règle plus ancienne (fichier téléchargé avant une mise à jour) : tout est refait
const ancienneRegle = (j) => j.d.rattachement !== REGLE
const aSituer = (j) => j.d.points.filter((p) => ancienneRegle(j) || p.lieu?.en !== String(p.coord))
const incomplet = (j) => aSituer(j).length || (ancienneRegle(j) && j.d.trace.length > 1)

// Cherche la commune et la position des points qui ne les ont pas encore.
function situerJour(j) {
  j.recherche = (j.recherche ?? Promise.resolve()).catch(() => {}).then(async () => {
    const trace = JSON.stringify(j.d.trace)
    const coords = [...new Map(aSituer(j).map((p) => [String(p.coord), p.coord])).values()]
    if (!incomplet(j)) return
    const [lieux, communes] = await Promise.all([coords.length ? situer(coords) : [], ancienneRegle(j) ? traversees(j.d.trace) : null])
    const d = structuredClone(j.d) // relu ici : il a pu changer pendant la recherche
    for (const p of d.points) {
      const i = coords.findIndex((c) => String(c) === String(p.coord))
      if (i >= 0) p.lieu = { en: String(p.coord), ...lieux[i] }
    }
    if (communes && JSON.stringify(d.trace) === trace) Object.assign(d, { communes, rattachement: REGLE })
    charger(j, d)
    // ce n'est pas une modification de la personne : sur le site, cela ne crée pas de brouillon
    if (EN_LOCAL || j.brouillon) enregistrer(j)
    else {
      j.complete = JSON.stringify(d)
      rafraichir()
    }
  })
  return j.recherche
}

// Sur le site, explique une fois par visite comment proposer une modification.
let explique = EN_LOCAL
function expliquer(continuer, renoncer = () => {}) {
  if (explique) return continuer()
  const boite = $('explication')
  boite.returnValue = ''
  boite.onclose = () => {
    if (boite.returnValue !== 'ok') return renoncer()
    explique = true
    continuer()
  }
  $('explication-annuler').hidden = false
  boite.showModal()
}

function annuler(j) {
  popup?.remove()
  charger(j, j.historique.pop())
  if (!EN_LOCAL && [j.publie, j.complete].includes(JSON.stringify(j.d))) {
    // revenu à la version du site : il n'y a plus rien à proposer
    localStorage.removeItem(cleStockage(j))
    j.brouillon = false
    return rafraichir()
  }
  enregistrer(j)
}

function abandonner(j) {
  if (!confirm(`Abandonner toutes les modifications (${j.nom}) ?`)) return
  localStorage.removeItem(cleStockage(j))
  Object.assign(j, { brouillon: false, perime: false, historique: [] })
  charger(j, j.publie ? lireJour(j.publie) : vide())
  popup?.remove()
  rafraichir()
}

// Demande à l'IGN les altitudes et les villages du tracé.
async function completer(j) {
  const { trace } = j.d
  if (trace.length < 2 || j.enCours) return
  j.enCours = true
  afficherTiroir()
  message(`${j.nom} : recherche des altitudes et des villages...`, 0)
  const [alt, vil] = await Promise.allSettled([altitudes(trace), villages(trace)])
  j.enCours = false
  // le tracé a pu être remplacé entre-temps
  if (JSON.stringify(j.d.trace) !== JSON.stringify(trace)) return completer(j)
  const d = structuredClone(j.d)
  if (alt.status === 'fulfilled') d.altitudes = alt.value
  if (vil.status === 'fulfilled') fusionnerVillages(d, vil.value)
  charger(j, d)
  enregistrer(j)
  const rates = [alt.status === 'rejected' && 'altitudes', vil.status === 'rejected' && 'villages'].filter(Boolean)
  message(rates.length ? `${j.nom} : impossible de récupérer les ${rates.join(' et les ')} (${(alt.reason ?? vil.reason).message}).` : '')
}

// --- Textes

const nombre = (v, decimales = 1) => v.toFixed(decimales).replace('.', ',')
const distance = (m) => (m < 1000 ? Math.round(m) + ' m' : nombre(m / 1000) + ' km')
const dateLisible = (iso) => new Date(iso).toLocaleDateString('fr-FR')
const sansAccent = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const nomJour = (j) => (j.date ? `${j.nom} (${j.date})` : j.nom)

// Heures de passage [au plus tôt, au plus tard], ou null.
// Contre-la-montre : premier coureur à la vitesse rapide, dernier parti à la vitesse lente.
function heures(j, km) {
  if (!j.d.depart || km < 0) return null
  const passage = (depart, v) => {
    if (!depart) return ''
    const [h, m] = depart.split(':').map(Number)
    const t = Math.round(h * 60 + m + (km / v) * 60)
    return `${Math.floor(t / 60) % 24}h${String(t % 60).padStart(2, '0')}`
  }
  return [
    passage(j.d.depart, Math.max(...j.d.moyennes)),
    passage(j.contreLaMontre ? j.d.dernierDepart : j.d.depart, Math.min(...j.d.moyennes)),
  ]
}

function fourchette(j, km) {
  const h = heures(j, km)
  if (!h) return ''
  if (!h[1]) return `à partir de ${h[0]}`
  return h[0] === h[1] ? h[0] : h.join(' - ')
}

const pointsDuJour = () => jours.filter((j) => j.visible).flatMap((j) => j.points)
const pointsVisibles = () => pointsDuJour().filter((p) => typesVisibles.has(p.type))
const zonesVisibles = () => jours.filter((j) => j.visible).flatMap((j) => j.zones.filter((z) => z.tour === 0 && typesVisibles.has(z.type)))

// --- Panneau

function afficherFiltres() {
  $('jours').replaceChildren(...jours.map((j) =>
    el('label', { className: 'case' },
      el('input', {
        type: 'checkbox',
        checked: j.visible,
        onchange: (e) => {
          j.visible = e.target.checked
          if (j.visible) jourTiroir = j
          popup?.remove()
          rafraichir()
          cadrer()
        },
      }),
      el('span', { className: 'trait', style: `background:${j.couleur}` }),
      j.date ? `${j.nom}, ${j.date}` : j.nom,
      infoMaj(j),
      el('span', { className: 'droite' }, j.d.trace.length ? nombre(j.longueur) + ' km' : 'pas de tracé')),
  ))

  const points = pointsDuJour()
  $('types').replaceChildren(...types.flatMap((t) => {
    if (t.zone?.bout === 'fin') return [] // même case que le début
    const ids = types.filter((x) => x === t || (t.zone && x.zone?.nom === t.zone.nom)).map((x) => x.id)
    const total = points.filter((p) => p.type === t.id).length
    if (t.id === 'autre' && !total) return []
    return el('label', { className: 'case' },
      el('input', {
        type: 'checkbox',
        checked: ids.some((id) => typesVisibles.has(id)),
        onchange: (e) => {
          for (const id of ids) {
            if (e.target.checked) typesVisibles.add(id)
            else typesVisibles.delete(id)
          }
          popup?.remove()
          rafraichir()
        },
      }),
      el('img', { src: pictos[t.id], alt: '' }),
      t.zone ? t.zone.libelle : t.nom,
      el('span', { className: 'droite' }, String(total)))
  }))
}

function pointsCherches() {
  const saisie = $('recherche').value.trim()
  if (!saisie) return pointsVisibles()
  const ref = lireReference(saisie)
  // une référence se trouve même si son jour ou son type est décoché
  if (ref) {
    const exacts = jours.flatMap((j) => j.points).filter((p) => (!ref.type || p.type === ref.type) && p.num === ref.num)
    if (exacts.length) return exacts
  }
  const texte = sansAccent(saisie)
  return pointsVisibles().filter((p) => sansAccent(`${p.nom} ${typeDe(p.type).nom} ${p.consigne ?? ''} ${p.village ?? ''} ${p.endroit} ${p.aVerifier}`).includes(texte))
}

function afficherListe() {
  const points = pointsCherches()
  const effectif = points.reduce((s, p) => s + (p.rang ? 0 : personnes(p)), 0)
  $('total').textContent = `(${points.length})` + (effectif ? `, ${effectif} personne${effectif > 1 ? 's' : ''}` : '')
  $('liste').replaceChildren(...jours.flatMap((j) => {
    const duJour = points.filter((p) => p.jour === j)
    return duJour.length ? el('table', {}, el('caption', {}, j.nom, el('span', {}, 'km')), el('tbody', {}, ...duJour.map(ligne))) : []
  }))
}

function ligne(p) {
  // le détail de tous les passages est dans la fiche
  const passage = p.horsParcours || !p.km.length ? '' : [fourchette(p.jour, p.km[0]), p.km.length > 1 ? `${p.km.length} passages` : ''].filter(Boolean).join(', ')
  return el('tr', { className: p.cle === choisi ? 'point choisi' : 'point', id: 'ligne-' + p.cle, onclick: () => ouvrir(p, true) },
    el('td', {}, p.horsParcours || !p.km.length ? '-' : nombre(p.km[0])),
    el('td', {}, el('img', { src: pictos[p.type], alt: typeDe(p.type).nom })),
    el('td', {},
      el('button', {}, p.nom),
      p.personnes > 1 ? ` ${p.personnes} personnes` : null,
      p.consigne ? el('div', { className: 'note' }, p.consigne) : null,
      p.aVerifier && $('recherche').value.trim() ? el('div', { className: 'note' }, p.aVerifier) : null,
      alertesDe(p).length ? el('div', { className: 'alerte' }, alertesDe(p).join(', ')) : null,
      passage || p.note ? el('div', { className: 'note' }, passage || p.note) : null))
}

function afficherBrouillons() {
  $('brouillons').replaceChildren(...jours.filter((j) => j.brouillon || (EN_LOCAL && j.historique.length)).map((j) => {
    const annulation = j.historique.length ? [el('button', { onclick: () => annuler(j) }, 'Annuler le dernier changement'), ' '] : []
    const telechargement = el('button', {
      onclick: () => {
        telecharger(j.fichier, JSON.stringify(j.d), 'application/json')
        if (!EN_LOCAL) message(`${j.fichier} est dans vos téléchargements. Envoyez-le en pièce jointe à ${contact}.`, 0)
      },
    }, `Télécharger ${j.fichier}`)
    if (!j.brouillon) {
      return el('div', { className: 'brouillon ok' },
        `${j.nom} : déjà enregistré dans le projet (public/parcours/${j.fichier}), rien d'autre à faire.`,
        el('p', {}, telechargement, ' ', ...annulation))
    }
    return el('div', { className: 'brouillon' },
      `${j.nom} : modifications non publiées, visibles seulement sur cet appareil.`,
      j.perime ? el('p', { className: 'alerte' }, `${j.fichier} a changé entre-temps, ce brouillon part d’une ancienne version.`) : null,
      el('p', {},
        EN_LOCAL ? el('button', { onclick: () => ecrireFichier(j) }, `Enregistrer dans ${j.fichier}`) : null, ' ',
        telechargement, ' ',
        ...annulation,
        el('button', { onclick: () => abandonner(j) }, 'Tout abandonner')),
      EN_LOCAL ? null : el('p', {}, `Puis envoyez ce fichier en pièce jointe à `, el('a', { href: lienMail(j) }, contact), '.'))
  }))
}

const lienMail = (j) => `mailto:${contact}?subject=${encodeURIComponent(`${titre} : modification ${j.nom}`)}&body=${encodeURIComponent(`Bonjour,\n\nVoici ma proposition pour ${j.nom} (fichier ${j.fichier} en pièce jointe).\n\nCe que j'ai changé : `)}`

// Date de mise à jour : au survol, ou en touchant le « i » sur un téléphone.
function infoMaj(j) {
  const date = j.d.modifieLe ?? j.dateFichier
  if (!date) return null
  const texte = `${j.nom} : ${j.brouillon ? 'modifié sur cet appareil' : 'mis à jour'} le ${dateLisible(date)}`
  return el('button', { type: 'button', className: 'info', title: texte, ariaLabel: texte, onclick: (e) => { e.preventDefault(); message(texte) } }, 'i')
}

function rafraichir() {
  chercherDoublons()
  afficherFiltres()
  afficherListe()
  if ($('exporter').open) afficherVillages()
  afficherBrouillons()
  afficherBarre()
  afficherTiroir()
  majTraces(carte, jours)
  majPoints(carte, pointsVisibles(), zonesVisibles())
  majAdresse()
}

function cadrer(anime = true) {
  const b = new maplibregl.LngLatBounds()
  for (const j of jours.filter((j) => j.visible)) {
    for (const c of j.d.trace) b.extend(c)
    for (const p of j.points) b.extend(p.coord)
  }
  if (!b.isEmpty()) carte.fitBounds(b, { padding: 40, maxZoom: 16, animate: anime })
}

// --- Tiroir du bas : profil et horaires

function enTeteTiroir(nom, j, ...boutons) {
  return el('div', { className: 'tete' },
    el('b', { className: 'ordi' }, nom),
    el('div', { className: 'segments', role: 'group', ariaLabel: 'Jour' }, ...jours.map((x) => el('button', {
      className: x === j ? 'actif' : '',
      ariaPressed: String(x === j),
      onclick: () => {
        jourTiroir = x
        if (!jourTiroir.visible) {
          jourTiroir.visible = true
          rafraichir()
        } else afficherTiroir()
      },
    }, x.nom))),
    ...boutons,
    el('button', { className: 'fermer ordi', onclick: () => montrerVue('') }, 'Fermer'))
}

function afficherTiroir() {
  const { vue } = document.body.dataset
  const t = $('tiroir')
  t.hidden = vue !== 'profil' && vue !== 'horaires'
  marqueur.remove()
  if (t.hidden) return t.replaceChildren()
  if (!jourTiroir.visible) jourTiroir = jours.find((j) => j.visible) ?? jourTiroir
  const j = jourTiroir
  const pret = vue === 'profil' ? j.d.altitudes : j.d.villages
  if (j.d.trace.length < 2 || !pret) {
    const nom = vue === 'profil' ? 'Profil' : 'Villages et horaires'
    t.replaceChildren(enTeteTiroir(nom, j), el('p', { className: 'corps' },
      j.d.trace.length < 2 ? 'Importez d’abord le GPX de ce jour.'
        : j.enCours ? 'Recherche en cours...'
          : el('button', { onclick: () => completer(j) }, 'Chercher les altitudes et les villages')))
  } else if (vue === 'profil') afficherProfil(t, j)
  else afficherHoraires(t, j)
}

const marqueur = new maplibregl.Marker({ element: el('div', { className: 'curseur' }) })

function donneesProfil(j) {
  const { pas, valeurs } = j.d.altitudes
  const reperes = [
    ...j.points.filter((p) => ['depart', 'arrivee', 'sprint', 'gpm', 'ravito-debut'].includes(p.type) && !p.horsParcours)
      .flatMap((p) => p.km.map((km) => ({ km, important: true, texte: typeDe(p.type).unique ? typeDe(p.type).nom : p.type === 'ravito-debut' ? `Ravito ${p.num}` : `${typeDe(p.type).nom} ${p.num}` }))),
    ...j.lieux.map((v) => ({ km: v.km, texte: v.nom, important: false })),
  ]
  const points = Array.from({ length: j.d.tours }, (_, n) => valeurs.map((alt, i) => ({ km: (n * j.tour + i * pas - j.zero) / 1000, alt }))).flat()
    .filter((p) => p.km <= j.longueur + pas / 1000)
  return { points, reperes, zones: j.zones, couleur: j.couleur }
}

function resumeProfil(j, { points }) {
  const alts = points.filter((p) => p.km >= 0).map((p) => p.alt)
  return `${nombre(j.longueur)} km, environ ${denivele(alts)} m de dénivelé positif, altitude de ${Math.round(Math.min(...alts))} à ${Math.round(Math.max(...alts))} m`
}

function afficherProfil(t, j) {
  const donnees = donneesProfil(j)
  const resume = resumeProfil(j, donnees)
  const lecture = el('span', { className: 'lecture' }, resume)
  const c = el('canvas')
  const trait = el('div', { className: 'trait-profil', hidden: true })
  const zone = el('div', { className: 'zone-profil' }, c, trait)
  t.replaceChildren(
    enTeteTiroir('Profil', j, el('button', { onclick: (e) => pdf(e.target, (m) => m.exporterProfil({ titre: `${titre} - ${nomJour(j)} - Profil`, resume, donnees, nomFichier: nomFichier('profil', j) })) }, 'PDF')),
    el('div', { className: 'corps' }, lecture),
    zone)

  const l = zone.clientWidth
  const h = zone.clientHeight
  const densite = window.devicePixelRatio || 1
  c.width = l * densite
  c.height = h * densite
  const x = c.getContext('2d')
  x.scale(densite, densite)
  const dessin = dessinerProfil(x, { ...donnees, l, h })

  const suivre = (e) => {
    const p = dessin.lire(e.clientX - zone.getBoundingClientRect().left)
    lecture.textContent = `km ${nombre(p.km)}, ${Math.round(p.alt)} m, pente ${nombre(p.pente)} %`
    trait.hidden = false
    trait.style.cssText = `left:${dessin.X(p.km)}px;top:${dessin.haut}px;height:${dessin.base - dessin.haut}px`
    const coord = pointA(j.parcours, p.km * 1000 + j.zero)
    marqueur.setLngLat(coord).addTo(carte)
    return coord
  }
  zone.onpointermove = suivre
  zone.onpointerdown = suivre
  zone.onclick = (e) => carte.easeTo({ center: suivre(e), zoom: Math.max(carte.getZoom(), 14) })
  zone.onpointerleave = (e) => {
    if (e.pointerType !== 'mouse') return // au doigt, on garde la dernière position lue
    lecture.textContent = resume
    trait.hidden = true
    marqueur.remove()
  }
}

function lignesHoraires(j) {
  const course = j.points
    // sans START, la course part du début du GPX
    .filter((p) => ['depart', 'arrivee', 'sprint', 'gpm', 'ravito-debut', 'fictif'].includes(p.type) && !p.horsParcours)
    .flatMap((p) => p.km.map((km) => ({ km, nom: p.auto ? p.nom : typeDe(p.type).unique ? typeDe(p.type).nom : `${typeDe(p.type).nom} #${String(p.num).padStart(3, '0')}`, gras: true })))
  return [...course, ...j.lieux].filter((r) => r.km <= j.longueur + 0.05).sort((a, b) => a.km - b.km)
}

const colonnesHoraires = (j) => ['Lieu', 'Km', 'Reste', ...(j.contreLaMontre ? ['Premier', 'Dernier'] : [Math.max(...j.d.moyennes), Math.min(...j.d.moyennes)].map((v) => `${String(v).replace('.', ',')} km/h`))]
const cellulesHoraires = (j, r) => [r.nom, nombre(r.km), nombre(Math.max(0, j.longueur - r.km)), ...(heures(j, r.km) ?? ['', ''])]

function resumeHoraires(j) {
  const h = (v) => v.replace(':', 'h')
  const { depart, dernierDepart } = j.d
  const vitesses = `${nombre(j.longueur)} km, entre ${[...j.d.moyennes].sort((a, b) => a - b).map((v) => String(v).replace('.', ',')).join(' et ')} km/h`
  if (!depart) return `${vitesses}, heure de départ non renseignée`
  if (!j.contreLaMontre) return `Départ réel à ${h(depart)}, ${vitesses}`
  return `Contre-la-montre individuel, départs ${dernierDepart ? `de ${h(depart)} à ${h(dernierDepart)}` : `à partir de ${h(depart)}`}, ${vitesses}`
}

function afficherHoraires(t, j) {
  const lignes = lignesHoraires(j)
  // sur ordinateur le tableau défile seul, sur téléphone réglages et tableau défilent ensemble
  const defilement = ['.deux', '.defile'].map((s) => t.querySelector(s)?.scrollTop ?? 0)
  const heure = (cle, nom) => el('label', {}, nom + ' ', el('input', {
    type: 'time',
    value: j.d[cle] ?? '',
    onchange: (e) => {
      const h = { depart: j.d.depart, dernierDepart: j.d.dernierDepart, [cle]: e.target.value || null }
      if (j.contreLaMontre && h.depart && h.dernierDepart && h.dernierDepart < h.depart) {
        e.target.value = j.d[cle] ?? ''
        return message('Le dernier départ doit être après le premier.')
      }
      modifier(j, (d) => { d[cle] = h[cle] })
    },
  }))
  const vitesse = (i, nom) => el('label', {}, nom + ' ', el('input', {
    type: 'number', min: 5, max: 70, step: 0.5, value: j.d.moyennes[i],
    onchange: (e) => {
      const v = Number(e.target.value)
      if (!(v >= 5 && v <= 70)) {
        e.target.value = j.d.moyennes[i]
        return message('La vitesse doit être entre 5 et 70 km/h.')
      }
      modifier(j, (d) => { d.moyennes[i] = v })
    },
  }))

  t.replaceChildren(
    enTeteTiroir('Villages et horaires', j,
      el('button', { onclick: (e) => pdf(e.target, (m) => m.exporterHoraires({
        titre: `${titre} - ${nomJour(j)} - Horaires`,
        resume: resumeHoraires(j),
        colonnes: colonnesHoraires(j),
        lignes: lignes.map((r) => ({ cellules: cellulesHoraires(j, r), gras: r.gras })),
        nomFichier: nomFichier('horaires', j),
      })) }, 'PDF'),
      el('button', { onclick: () => telechargerCsv(nomFichier('horaires', j, 'csv'), [colonnesHoraires(j), ...lignes.map((r) => cellulesHoraires(j, r))]) }, 'CSV')),
    el('div', { className: 'deux' }, el('div', { className: 'reglages' },
      heure('depart', j.contreLaMontre ? 'Premier départ' : 'Départ réel'),
      j.contreLaMontre ? heure('dernierDepart', 'Dernier départ') : '',
      vitesse(0, 'Lente, km/h'),
      vitesse(1, 'Rapide, km/h'),
      el('label', {}, 'Tours ', el('input', {
        type: 'number', min: 1, max: 50, step: 1, value: j.d.tours,
        onchange: (e) => {
          const n = Math.round(Number(e.target.value))
          if (n >= 1 && n <= 50) modifier(j, (d) => { d.tours = n })
          else e.target.value = j.d.tours
        },
      }))),
    el('div', { className: 'defile' },
      el('table', { className: 'horaires' },
        el('thead', {}, el('tr', {}, ...colonnesHoraires(j).map((c) => el('th', {}, c)), el('th', {}))),
        el('tbody', {}, ...lignes.map((r) => el('tr', { className: r.gras ? 'gras' : '' },
          ...cellulesHoraires(j, r).map((c) => el('td', {}, c)),
          el('td', {}, r.gras ? null : el('button', { onclick: () => retirerVillage(j, r) }, 'Retirer')))))),
      formulaireVillage(j))))
  ;['.deux', '.defile'].forEach((s, i) => { t.querySelector(s).scrollTop = defilement[i] })
}

function retirerVillage(j, r) {
  modifier(j, (d) => {
    const [v] = d.villages.splice(r.index, 1)
    // retenu, pour ne pas revenir au prochain import de GPX
    if (!v.manuel) d.villagesRetires.push(v.nom)
  })
}

function formulaireVillage(j) {
  const nom = el('input', { placeholder: 'Ajouter un lieu', ariaLabel: 'Nom du lieu', required: true })
  const km = el('input', { type: 'number', step: 0.1, placeholder: 'Km', ariaLabel: 'Kilomètre', required: true, min: nombre(-j.zero / 1000, 1).replace(',', '.'), max: nombre(j.longueur, 1).replace(',', '.') })
  return el('form', {
    className: 'ajout-lieu',
    onsubmit: (e) => {
      e.preventDefault()
      const coord = pointA(j.parcours, Number(km.value) * 1000 + j.zero).map((v) => Number(v.toFixed(6)))
      modifier(j, (d) => d.villages.push({ nom: nom.value.trim(), coord, manuel: true }))
    },
  }, nom, km, el('button', { type: 'submit' }, 'Ajouter'))
}

// --- Fiche d'un point

function ouvrir(p, centrer = false) {
  if (!p.jour.visible || !typesVisibles.has(p.type)) {
    p.jour.visible = true
    typesVisibles.add(p.type)
    rafraichir()
  }
  if (centrer) {
    if (['points', 'filtres'].includes(document.body.dataset.vue)) montrerVue('')
    carte.jumpTo({ center: p.coord, zoom: Math.max(carte.getZoom(), 16) })
  }
  afficherPopup(p.coord, mode === 'points' && !p.auto ? formulaire(p) : fiche(p), p.cle)
  document.getElementById('ligne-' + p.cle)?.scrollIntoView({ block: 'nearest' })
}

// Surligne dans la liste le point dont la fiche est ouverte.
function marquer(cle) {
  choisi = cle
  for (const l of document.querySelectorAll('tr.point')) l.classList.toggle('choisi', l.id === 'ligne-' + cle)
}

function afficherPopup(coord, contenu, cle = null) {
  popup?.remove()
  marquer(cle)
  popup = new maplibregl.Popup({ offset: 14, maxWidth: '290px', focusAfterOpen: false }).setLngLat(coord).setDOMContent(contenu).addTo(carte)
  popup.on('close', () => marquer(null))
  recadrerPopup()
}

// Décale la carte si la fiche dépasse, par exemple quand le tableau est ouvert.
function recadrerPopup() {
  const cadre = $('carte').getBoundingClientRect()
  const boite = popup.getElement()
  boite.querySelector('.maplibregl-popup-content').style.maxHeight = cadre.height - 40 + 'px'
  const f = boite.getBoundingClientRect()
  const depasse = (debut, fin, min, max) => (debut < min + 8 ? debut - min - 8 : fin > max - 8 ? fin - max + 8 : 0)
  const dx = depasse(f.left, f.right, cadre.left, cadre.right)
  const dy = depasse(f.top, f.bottom, cadre.top, cadre.bottom)
  if (!dx && !dy) return
  // garde la fiche du même côté du point pendant le mouvement
  const cote = [...boite.classList].find((c) => c.startsWith('maplibregl-popup-anchor-'))?.slice(24)
  if (cote) popup.options.anchor = cote
  carte.panBy([dx, dy], { animate: false })
}

// Nom complet, avec tous ses numéros s'il compte à plusieurs passages.
const nomComplet = (p) => (p.kms ? `${p.nom.split(' #')[0]} ${listeNumeros(p.nums)}` : p.nom)

// [numéro, kilomètre, horaire] de chaque passage
const detailPassages = (p) => (p.kms ?? p.km).map((k, i) => [p.kms ? listeNumeros([p.nums[i]]) : '', `km ${nombre(k)}`, fourchette(p.jour, k) ?? ''])

function fiche(p) {
  const [lng, lat] = p.coord
  return el('div', { className: 'fiche' },
    el('b', { className: 'nom' }, el('img', { src: pictos[p.type], alt: '' }), nomComplet(p)),
    el('div', { className: 'note' }, `${typeDe(p.type).nom}, ${p.jour.nom}`),
    p.horsParcours || !p.km.length ? null : el('table', { className: 'passages' }, el('tbody', {}, ...detailPassages(p).map((cellules) =>
      el('tr', {}, ...cellules.filter((c, i) => i || c).map((c) => el('td', {}, c)))))),
    p.endroit ? el('div', {}, p.endroit) : null,
    p.village ? el('div', {}, p.village) : null,
    personnes(p) ? el('div', {}, effectif(p)) : null,
    p.note ? el('div', {}, p.note) : null,
    alertesDe(p).length ? el('div', { className: 'alerte' }, alertesDe(p).join(', ')) : null,
    p.consigne ? el('p', { className: 'texte' }, p.consigne) : null,
    el('p', { className: 'ligne' },
      el('button', { onclick: (e) => exporterFiches([p], e.target) }, 'Fiche PDF'),
      p.auto ? null : el('button', { onclick: () => expliquer(() => afficherPopup(p.coord, formulaire(p), p.cle)) }, 'Modifier')),
    el('p', { className: 'suite' },
      el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`, target: '_blank', rel: 'noopener' }, 'Itinéraire'), ' ',
      refCourte(p) ? el('a', { href: lienPoint(p), onclick: copierLien }, 'Copier le lien') : null))
}

const effectif = (p) => `${personnes(p)} personne${personnes(p) > 1 ? 's' : ''} attendue${personnes(p) > 1 ? 's' : ''}`

const lienPoint = (p) => `${location.origin}${location.pathname}#j=${p.jour.id}&ref=${refCourte(p)}`

async function copierLien(e) {
  e.preventDefault()
  const lien = e.currentTarget.href
  try {
    await navigator.clipboard.writeText(lien)
    message('Lien copié.', 2500)
  } catch {
    message(lien, 0)
  }
}

const optionsTypes = (choisi) => types.filter((t) => !t.auto && (t.id !== 'autre' || choisi === 'autre'))
  .map((t) => el('option', { value: t.id, selected: t.id === choisi }, t.nom))

const rang = (i) => (i ? `${i + 1}e` : '1er')

const AUTRE = '+' // choix « Autre » de la liste des villages

// Sert à modifier un point, ou à en créer un si p.nouveau.
function formulaire(p) {
  const j = p.jour
  const type = el('select', {}, ...optionsTypes(p.type))
  const num = el('input', { type: 'number', min: 1, step: 1, value: p.nums?.[0] ?? p.num ?? '' })
  const blocNum = el('label', {}, 'Numéro', num)
  const nb = el('input', { type: 'number', min: 0, step: 1, value: personnes(p) })
  const refus = el('div', { className: 'alerte' })
  // proposés : les villages du tableau des horaires, du plus proche au plus loin, puis ceux saisis à la main
  const eloignement = (v) => new maplibregl.LngLat(...v.coord).distanceTo(new maplibregl.LngLat(...p.coord))
  const proches = [...(j.d.villages ?? [])].sort((a, b) => eloignement(a) - eloignement(b)).map((v) => v.nom)
  const trouve = p.situe && rattachement(j.d, j.parcours).village(p.situe.commune, p.coord)
  const village = el('select', {}, el('option', { value: '' }, trouve ? `Automatique (${trouve})` : 'Automatique'),
    ...[...new Set([...proches, ...jours.flatMap((x) => x.d.points.map((q) => q.commune)), p.commune].filter(Boolean))]
      .map((nom) => el('option', { value: nom, selected: nom === p.commune }, nom)),
    el('option', { value: AUTRE }, 'Autre, à saisir...'))
  const autreVillage = el('input', { maxLength: 60 })
  const blocAutre = el('label', { hidden: true }, 'Nom du village', autreVillage)
  village.onchange = () => {
    blocAutre.hidden = village.value !== AUTRE
    recadrerPopup()
    if (!blocAutre.hidden) autreVillage.focus()
  }
  const position = el('input', { value: p.position ?? '', placeholder: p.situe?.position || 'Croisement, rue...' })
  const consigne = el('textarea', { value: p.consigne ?? (p.type === 'autre' ? p.nom : ''), rows: 3 })

  // le parcours passe plusieurs fois ici : sur quels passages le point compte-t-il ?
  const tousPassages = p.horsParcours ? [] : p.tousPassages
  const cases = tousPassages.map((_, i) => el('input', { type: 'checkbox', checked: p.choix?.includes(i) ?? true }))
  const numeros = cases.map((_, i) => el('input', { type: 'number', min: 1, step: 1, ariaLabel: `Numéro du ${rang(i)} passage` }))
  const blocPassages = el('fieldset', {}, el('legend', {}, 'Compte au passage'),
    ...cases.map((c, i) => el('div', { className: 'passage' }, el('label', {}, c, ` ${rang(i)}, km ${nombre((tousPassages[i] - j.zero) / 1000)}`), numeros[i])))

  // GPM et sprint : un numéro par passage coché, à la suite à partir du premier
  const parPassage = () => !blocPassages.hidden && typeDe(type.value).parPassage
  const numeroter = (nums) => {
    let n = 0
    cases.forEach((c, i) => {
      numeros[i].hidden = !c.checked || !parPassage()
      if (c.checked) numeros[i].value = nums[n++] ?? ''
    })
  }
  const alaSuite = () => numeroter(numerosPassages({ num: Number(num.value) || 1 }, cases.filter((c) => c.checked).length))
  for (const c of cases) c.onchange = alaSuite

  const adapter = () => {
    blocPassages.hidden = tousPassages.length < 2 || !AU_CHOIX.includes(type.value)
    blocNum.hidden = !typeDe(type.value).code || parPassage()
    blocPassages.firstChild.textContent = parPassage() ? 'Passages et numéros' : 'Compte au passage'
    alaSuite()
  }
  type.onchange = () => {
    num.value = type.value === p.type && !p.nouveau ? p.nums?.[0] ?? p.num ?? '' : numeroSuivant(jours, j, type.value) ?? ''
    if (p.personnes === undefined) nb.value = personnes({ type: type.value })
    refus.textContent = ''
    adapter()
  }
  adapter()
  if (p.kms) numeroter(p.nums)

  const valider = (e) => {
    e.preventDefault()
    const point = { type: type.value, coord: p.coord, consigne: consigne.value.trim() }
    if (p.lieu) point.lieu = p.lieu
    if (village.value === AUTRE) {
      const saisi = autreVillage.value.trim()
      if (!saisi) {
        refus.textContent = 'Indiquez le nom du village.'
        return
      }
      // déjà dans la liste, à une majuscule ou un accent près : on garde le nom connu
      point.commune = [...village.options].map((o) => o.value).find((nom) => nom && sansAccent(nom) === sansAccent(saisi)) ?? saisi
    } else if (village.value) point.commune = village.value
    if (position.value.trim()) point.position = position.value.trim()
    if (typeDe(point.type).code) point.num = Number(num.value)
    if (Number(nb.value) !== personnes({ type: point.type })) point.personnes = Number(nb.value)
    if (!blocPassages.hidden) {
      const choix = cases.flatMap((c, i) => (c.checked ? [i] : []))
      if (!choix.length) {
        refus.textContent = 'Cochez au moins un passage.'
        return
      }
      if (choix.length < cases.length) point.choix = choix
      if (parPassage()) {
        const nums = choix.map((i) => Number(numeros[i].value))
        if (new Set(nums).size < nums.length) {
          refus.textContent = 'Chaque passage doit avoir un numéro différent.'
          return
        }
        point.num = nums[0]
        if (nums.length > 1) point.nums = nums
      }
    }
    if (point.type === 'autre') point.nom = p.nom
    else {
      const raison = (point.nums ?? [point.num]).map((n) => refusReference(jours, j, { ...point, num: n }, p.index)).find(Boolean)
      if (raison) {
        refus.textContent = raison
        return
      }
    }
    popup.remove()
    typesVisibles.add(point.type)
    if (p.nouveau) {
      const { zone } = typeDe(point.type)
      // après le début d'une zone, on propose directement sa fin
      typeSuivant = zone?.bout === 'debut' ? types.find((t) => t.zone?.nom === zone.nom && t.zone.bout === 'fin').id : null
      modifier(j, (d) => d.points.push(point))
    } else modifier(j, (d) => { d.points[p.index] = point })
  }
  const supprimer = () => {
    popup.remove()
    modifier(j, (d) => d.points.splice(p.index, 1))
    message(`${nomComplet(p)} supprimé. « Annuler le dernier changement » permet de le remettre.`)
  }
  return el('form', { className: 'fiche', onsubmit: valider },
    el('b', {}, p.nouveau ? `Nouveau point, ${j.nom}` : nomComplet(p)),
    el('label', {}, 'Type', type),
    blocNum,
    blocPassages,
    el('label', {}, 'Personnes attendues', nb),
    el('label', {}, 'Position', position),
    el('label', {}, p.aVerifier ? `Village, ${p.aVerifier}` : 'Village', village),
    blocAutre,
    el('label', {}, 'Consigne', consigne),
    refus,
    el('p', { className: 'ligne' }, el('button', { type: 'submit', className: 'principal' }, p.nouveau ? 'Ajouter' : 'Enregistrer'),
    p.nouveau ? el('button', { type: 'button', onclick: () => popup.remove() }, 'Annuler') : el('button', { type: 'button', className: 'danger', onclick: supprimer }, 'Supprimer')))
}

// Première question à l'ajout : quel type de point ?
function choixType(choisir) {
  return el('div', { className: 'fiche' },
    el('b', {}, 'Quel type de point ?'),
    el('div', { className: 'choix-type' }, ...types.filter((t) => !t.auto && t.id !== 'autre').map((t) =>
      el('button', { onclick: () => choisir(t.id) }, el('img', { src: pictos[t.id], alt: '' }), t.nom))))
}

// --- Modification sur la carte

const jourAjout = () => {
  const visibles = jours.filter((j) => j.visible)
  return visibles.length === 1 ? visibles[0] : null
}

function changerMode(nouveau) {
  mode = mode === nouveau ? '' : nouveau
  popup?.remove()
  typeSuivant = null
  message('')
  if (mode && ['points', 'filtres'].includes(document.body.dataset.vue)) montrerVue('')
  document.body.classList.toggle('carte-ajout', mode === 'ajout')
  afficherBarre()
}

function afficherBarre() {
  const b = $('barre')
  b.hidden = !mode
  if (!mode) return
  const terminer = el('button', { onclick: () => changerMode('') }, 'Terminer')
  if (mode === 'points') return b.replaceChildren(el('span', {}, 'Faites glisser un point pour le déplacer, cliquez dessus pour le corriger.'), terminer)

  const j = jourAjout()
  if (!j) {
    return b.replaceChildren(el('span', {}, 'Ajouter des points à quel jour ?'), ...jours.flatMap((j) => [el('button', {
      onclick: () => {
        for (const x of jours) x.visible = x === j
        jourTiroir = j
        rafraichir()
        cadrer()
      },
    }, j.nom), ' ']), terminer)
  }
  b.replaceChildren(
    el('span', {}, typeSuivant ? `${j.nom} : cliquez pour placer « ${typeDe(typeSuivant).nom} ».` : `${j.nom} : cliquez sur la carte pour ajouter un point.`),
    ...(typeSuivant ? [el('button', { onclick: () => { typeSuivant = null; afficherBarre() } }, 'Autre type'), ' '] : []),
    ...(j.historique.length ? [el('button', { onclick: () => annuler(j) }, 'Annuler le dernier'), ' '] : []),
    terminer)
}

function placer(lieu) {
  const j = jourAjout()
  if (!j) return
  const coord = lieu.map((v) => Number(v.toFixed(6)))
  const { passages: tousPassages, horsParcours } = passages(j.parcours, coord)
  const remplir = (type) => {
    const contenu = formulaire({ nouveau: true, jour: j, coord, type, num: numeroSuivant(jours, j, type), tousPassages, horsParcours })
    afficherPopup(coord, contenu)
  }
  if (typeSuivant) remplir(typeSuivant)
  else afficherPopup(coord, choixType(remplir))
}

function pointSous(e) {
  const r = e.originalEvent.type.startsWith('touch') ? 12 : 3
  const { x, y } = e.point
  const [f] = carte.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: CALQUES_POINTS })
  return f && pointsVisibles().find((p) => p.cle === f.properties.cle)
}

function glisser(e) {
  if (mode !== 'points' || e.points?.length > 1) return
  const p = pointSous(e)
  if (!p || p.auto) return
  e.preventDefault() // sinon c'est la carte qui bouge
  const origine = e.point
  let coord = null
  const bouger = (ev) => {
    if (!coord && ev.point.dist(origine) < 5) return
    popup?.remove()
    coord = ev.lngLat.toArray()
    majPoints(carte, pointsVisibles().map((q) => (q === p ? { ...p, coord } : q)), zonesVisibles())
  }
  const [mouvement, fin] = e.type === 'touchstart' ? ['touchmove', 'touchend'] : ['mousemove', 'mouseup']
  const lacher = () => {
    carte.off(mouvement, bouger)
    window.removeEventListener(fin, lacher)
    window.removeEventListener('touchcancel', lacher)
    if (!coord) return
    modifier(p.jour, (d) => {
      const point = d.points[p.index]
      const ecart = Math.hypot((coord[0] - p.coord[0]) * 73300, (coord[1] - p.coord[1]) * 110574)
      point.coord = coord.map((v) => Number(v.toFixed(6)))
      // plus loin, le village et la position écrits à la main ne valent plus
      if (ecart > 100) {
        delete point.commune
        delete point.position
      }
    })
  }
  carte.on(mouvement, bouger)
  window.addEventListener(fin, lacher)
  window.addEventListener('touchcancel', lacher)
}

async function importer(e) {
  const [fichier] = e.target.files
  if (!fichier) return
  let j = jours.find((j) => j.id === Number($('import-jour').value))
  try {
    const lu = await lireFichier(fichier)
    if (lu.jour) {
      // un fichier de l'application sait de quel jour il vient
      j = jours.find((x) => x.fichier === lu.jour.fichier) ?? j
      const { partiDe } = lu.jour
      if (partiDe !== undefined && partiDe !== (j.d.modifieLe ?? null) &&
        !confirm(`Attention : vous avez modifié ${j.nom} après la version sur laquelle cette personne a travaillé. Importer son fichier remplacera vos changements par les siens. Continuer ?`)) return
    }
    const nouveauTrace = lu.trace?.length > 1
    let bilan = null
    const avant = new Set(j.points.filter((p) => !p.horsParcours).map((p) => p.nom))
    popup?.remove()
    j.visible = true
    jourTiroir = j
    modifier(j, (d) => {
      if (lu.jour) return Object.assign(d, lu.jour)
      if (nouveauTrace) Object.assign(d, { trace: lu.trace, altitudes: null, communes: null, rattachement: null })
      const parcours = preparer(d.trace)
      bilan = fusionner(d, lu.points, jours.filter((x) => x !== j).map((x) => x.d), (c) => passages(parcours, c).passages[0])
    })
    cadrer()
    if (lu.jour) message(`${j.nom} : contenu remplacé par le fichier reçu. « Annuler le dernier changement » permet de revenir en arrière.`, 0)
    if (nouveauTrace) await completer(j)
    if (bilan && lu.points.length && $('message').hidden) {
      const autres = j.points.filter((p) => p.type === 'autre').length
      message([
        `${j.nom} : ${bilan.ajoutes} points ajoutés, ${bilan.existants} déjà présents.`,
        bilan.numerotes ? `${bilan.numerotes} repères sans numéro ont reçu une référence.` : '',
        autres ? `${autres} non reconnus, à corriger.` : '',
      ].filter(Boolean).join(' '), 0)
      return
    }
    // rien n'est déplacé : on signale seulement ceux que le nouveau tracé ne dessert plus
    const quittes = j.points.filter((p) => p.horsParcours && avant.has(p.nom)).map((p) => p.nom)
    if (nouveauTrace && quittes.length && $('message').hidden) {
      const noms = quittes.slice(0, 8).join(', ') + (quittes.length > 8 ? '...' : '')
      message(`${j.nom} : les points sont restés en place. ${quittes.length} étaient sur l'ancien tracé et n'y sont plus : ${noms}`, 0)
    }
  } catch (err) {
    message(err.message)
  } finally {
    e.target.value = ''
  }
}

// --- Exports

function telecharger(nom, contenu, type) {
  const url = URL.createObjectURL(new Blob([contenu], { type }))
  el('a', { href: url, download: nom }).click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

const enNom = (s) => sansAccent(s).replace(/\W+/g, '-').replace(/^-|-$/g, '')
const nomFichier = (debut, j, ext = 'pdf') => `${debut}_${enNom(j.nom)}.${ext}`
const nomExport = () => ['parcours', ...jours.filter((j) => j.visible).map((j) => enNom(j.nom))].join('_')

async function pdf(bouton, action) {
  bouton.disabled = true
  message('Préparation du PDF...', 0)
  try {
    await action(await import('./pdf.js'))
    message('')
  } catch (e) {
    console.error(e)
    message("Le PDF n'a pas pu être créé : " + e.message)
  } finally {
    bouton.disabled = false
  }
}

const exporterCarte = (e) => pdf(e.target, (m) => {
  // la légende ne décrit que ce qui est à l'écran
  const cadre = carte.getBounds()
  const points = pointsVisibles().filter((p) => cadre.contains(p.coord))
  const visibles = jours.filter((j) => j.visible && carte.queryRenderedFeatures({ layers: ['trace-' + j.id] }).length)
  return m.exporterCarte(carte, {
    titre: [titre, visibles.map(nomJour).join(', ')].filter(Boolean).join(' - '),
    jours: visibles.map((j) => ({ nom: j.nom, couleur: j.couleur, km: nombre(j.longueur) })),
    types: types.map((t) => ({ ...t, nombre: points.filter((p) => p.type === t.id).length })).filter((t) => t.nombre),
    format: $('format').value,
    nomFichier: nomExport() + '.pdf',
  })
})

// sans adresse à proximité, on se repère au village du parcours le plus proche
function villageProche(p) {
  const [proche] = (p.jour.d.villages ?? [])
    .map((v) => ({ nom: v.nom, d: new maplibregl.LngLat(...v.coord).distanceTo(new maplibregl.LngLat(...p.coord)) }))
    .sort((a, b) => a.d - b.d)
  return proche ? `à ${distance(proche.d)} de ${proche.nom} (à vol d'oiseau)` : ''
}

function exporterFiches(points, bouton) {
  if (!points.length) return message('Aucun signaleur sur les jours cochés.')
  return pdf(bouton, async (m) => {
    const lieux = []
    // quelques demandes à la fois, pour ménager le service d'adresses
    for (let i = 0; i < points.length; i += 8) lieux.push(...(await Promise.all(points.slice(i, i + 8).map((p) => adresse(p.coord)))))
    await m.exporterFiches(points.map((p, i) => ({
      jour: p.jour,
      points: p.jour.points,
      zones: p.jour.zones,
      coord: p.coord,
      nom: nomComplet(p),
      type: typeDe(p.type),
      sousTitre: `${typeDe(p.type).nom} - ${titre} - ${nomJour(p.jour)}`,
      infos: [
        [p.horsParcours ? 'Position' : 'Passage', p.horsParcours ? p.note ?? alertesDe(p).join(', ') : detailPassages(p).map((c) => c.filter(Boolean).join(', ')).join('\n')],
        ['Effectif', personnes(p) ? effectif(p) : ''],
        ['Position', [p.endroit, p.village].filter(Boolean).join(', ')],
        ['Lieu', lieux[i] || villageProche(p)],
        ['GPS', `${p.coord[1].toFixed(6)}, ${p.coord[0].toFixed(6)}`],
        ['Consigne', p.consigne],
      ].filter(([, texte]) => texte),
    })), {
      nomFichier: points.length === 1 ? `fiche_${enNom(refCourte(points[0]) ?? points[0].nom)}_${enNom(points[0].jour.nom)}.pdf` : 'fiches_signaleurs.pdf',
      avancement: (n) => message(`Préparation de la fiche ${n} sur ${points.length}...`, 0),
    })
  })
}

// --- Fiches par village

const villagesDuJour = (j) => [...new Set([
  ...j.lieux.map((l) => l.nom),
  ...j.points.map((p) => p.village).filter(Boolean),
])]

// Cherche ce qui manque, puis remplit la liste des villages. Renvoie false si l'IGN ne répond pas.
async function preparerVillages() {
  const incomplets = jours.filter(incomplet)
  if (incomplets.length) message('Recherche des communes...', 0)
  const rates = (await Promise.allSettled(incomplets.map(situerJour))).filter((r) => r.status === 'rejected')
  if (incomplets.length) message(rates.length ? `Les communes n'ont pas pu être cherchées (${rates[0].reason.message}).` : '')
  afficherVillages()
  return !rates.length
}

function afficherVillages() {
  const avant = $('village').value
  const noms = [...new Set(jours.flatMap(villagesDuJour))].sort((a, b) => a.localeCompare(b))
  $('village').replaceChildren(el('option', { value: '' }, 'Tous les villages'), ...noms.map((n) => el('option', { value: n, selected: n === avant }, n)))
  const douteux = pointsDuJour().filter((p) => !p.rang && p.aVerifier).length
  $('a-verifier').hidden = !douteux
  $('a-verifier').firstChild.textContent = `${douteux} point${douteux > 1 ? 's' : ''} dont le village est à vérifier`
}

// Les heures du tableau pour ce village, plus le départ et l'arrivée. La course peut aussi repasser
// à l'écart du village : on ne le dit que si un de ses points s'y trouve.
function lignesVillage(j, nom) {
  const km = (m) => (m - j.zero) / 1000
  const heure = (k) => (k < 0 ? 'défilé, avant le départ réel' : fourchette(j, k) || 'à définir')
  const siens = j.points.filter((p) => p.village === nom)
  const ici = passagesVillage(j, nom).filter((p) => {
    const dans = (m) => m >= p.de - 30 && m <= p.a + 30
    return j.lieux.some((l) => l.nom === nom && dans(l.km * 1000 + j.zero)) || siens.some((s) => s.tousPassages.some(dans))
  })
  if (!ici.length) {
    // village saisi à la main, absent du tableau : les heures à ses points, un passage par tour
    let passage = 1
    let vus = new Set()
    return siens.filter((p) => !p.rang).flatMap((p) => p.tousPassages.filter((m) => m <= j.fin).map((m) => ({ p, k: km(m) }))).sort((a, b) => a.k - b.k).map(({ p, k }) => {
      if (vus.has(p)) {
        passage++
        vus = new Set()
      }
      vus.add(p)
      return { passage, nom: nomComplet(p), km: nombre(k), heure: heure(k) }
    })
  }
  return ici.flatMap((passage, i) => {
    const dedans = (k) => passage.morceaux.some((p) => k >= km(p.de) - 0.03 && k <= km(p.a) + 0.03)
    const lieux = j.lieux.filter((l) => l.nom === nom && dedans(l.km)).map((l) => ({ nom: l.nom, km: l.km }))
    for (const p of j.points.filter((p) => ['fictif', 'depart', 'arrivee'].includes(p.type))) {
      for (const k of p.km.filter(dedans)) {
        const nomLigne = p.auto && p.type === 'fictif' && !j.points.some((q) => q.type === 'depart') ? 'départ' : typeDe(p.type).nom.toLowerCase()
        // départ ou arrivée au village même : une seule ligne
        const lieu = lieux.find((l) => Math.abs(l.km - k) < 0.15)
        if (lieu) lieu.nom += ` (${nomLigne})`
        else lieux.push({ nom: nomLigne[0].toUpperCase() + nomLigne.slice(1), km: k })
      }
    }
    lieux.sort((a, b) => a.km - b.km)
    if (!lieux.length) lieux.push({ nom: 'Hors du village', km: km((passage.de + passage.a) / 2) })
    return lieux.map((l) => ({ passage: i + 1, nom: l.nom, km: nombre(l.km), heure: heure(l.km) }))
  })
}

const AUTOUR = 600 // m : points que l'on rattache à la partie habitée la plus proche

// Cartes de la fiche : tous les points du village, puis un zoom sur chaque partie habitée.
function vuesVillage(j, nom, points) {
  const passagesIci = passagesVillage(j, nom).flatMap((p) => p.morceaux)
  const trace = passagesIci.filter((p) => p.propre && p.de < j.tour).flatMap((p) => portion(j.parcours, p.de, p.a))
  const metres = (a, b) => Math.hypot((a[0] - b[0]) * 73300, (a[1] - b[1]) * 110574)
  const etendue = (coords) => {
    const [x, y] = [0, 1].map((i) => coords.map((c) => c[i]))
    return metres([Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)])
  }

  const habites = new Map()
  for (const l of j.lieux) {
    const m = l.km * 1000 + j.zero
    if (l.nom === nom && !habites.has(l.nom) && passagesIci.some((p) => m >= p.de - 30 && m <= p.a + 30)) {
      habites.set(l.nom, { nom: l.nom, coord: pointA(j.parcours, m), rue: portion(j.parcours, Math.max(0, m - 150), Math.min(j.fin, m + 150)), points: [] })
    }
  }
  const lieux = [...habites.values()]
  for (const p of points) {
    const [proche] = lieux.map((l) => ({ l, d: metres(l.coord, p.coord) })).sort((a, b) => a.d - b.d)
    if (proche?.d < AUTOUR) proche.l.points.push(p.coord)
  }
  const zooms = lieux.sort((a, b) => b.points.length - a.points.length)
    .filter((l, i) => l.points.length > 1 || (!i && l.points.length))
    .map((l) => ({ titre: `Zoom sur ${l.nom}`, coords: [...l.points, ...l.rue] }))

  if (!points.length) return [{ titre: 'Traversée du village', coords: trace.length ? trace : j.d.trace }]
  const large = { titre: 'Tous les points du village', coords: points.map((p) => p.coord) }
  // points déjà groupés : le zoom montrerait la même chose
  const utiles = zooms.filter((z) => etendue(z.coords) < etendue(large.coords) * 0.65)
  return [large, ...utiles]
}

async function exporterVillages(e) {
  const bouton = e.currentTarget
  if (!(await preparerVillages())) return
  const choisi = $('village').value
  const noms = choisi ? [choisi] : [...$('village').options].map((o) => o.value).filter(Boolean)
  if (!noms.length) return message('Importez d’abord le GPX d’un jour.')
  const fiches = noms.map((nom) => ({
    nom,
    jours: jours.filter((j) => villagesDuJour(j).includes(nom)).map((j) => {
      const points = j.points.filter((p) => p.village === nom && !p.rang)
      // seuls les signaleurs et les barrières comptent dans le total, pas les motos
      const signaleurs = points.filter((p) => p.type === 'signaleur').reduce((s, p) => s + personnes(p), 0)
      const barrieres = points.filter((p) => p.type === 'barriere').length
      return {
        jour: j,
        nom: nomJour(j),
        depart: resumeHoraires(j),
        passages: lignesVillage(j, nom),
        total: [
          signaleurs ? `${signaleurs} signaleur${signaleurs > 1 ? 's' : ''} attendu${signaleurs > 1 ? 's' : ''}` : '',
          barrieres ? `${barrieres} barrière${barrieres > 1 ? 's' : ''}` : '',
        ].filter(Boolean).join(', '),
        points: points.map((p) => ({
          cellules: [nomComplet(p), typeDe(p.type).nom, p.endroit || villageProche(p), String(personnes(p) || '')],
          consigne: p.consigne ?? '',
        })),
        vues: vuesVillage(j, nom, points),
        surCarte: j.points.filter((p) => p.village === nom || p.auto),
      }
    }),
  }))
  return pdf(bouton, (m) => m.exporterVillages(fiches, {
    titre,
    nomFichier: noms.length === 1 ? `fiche_village_${enNom(noms[0])}.pdf` : 'fiches_villages.pdf',
    avancement: (n) => message(`Préparation du village ${n} sur ${fiches.length}...`, 0),
  }))
}

function telechargerCsv(nom, lignes) {
  const champ = (v) => {
    const s = /^[=+@]|^-(?!\d)/.test(v) ? "'" + v : v // Excel prendrait ça pour une formule
    return /[;"\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  // le BOM permet à Excel de lire les accents
  telecharger(nom, '\ufeff' + lignes.map((l) => l.map(champ).join(';')).join('\r\n'), 'text/csv')
}

function exporterListe() {
  telechargerCsv(nomExport() + '.csv', [
    ['Jour', 'Type', 'Référence', 'Km', 'Passage estimé', 'Personnes', 'Consigne', 'Remarque', 'Village', 'Position', 'Latitude', 'Longitude', 'Carte'],
    ...pointsVisibles().map((p) => {
      const [lng, lat] = p.coord.map((v) => v.toFixed(6).replace('.', ','))
      return [
        p.jour.nom, typeDe(p.type).nom, p.nom,
        p.horsParcours ? '' : p.km.map((k) => nombre(k)).join(' / '),
        p.horsParcours ? '' : p.km.map((k) => fourchette(p.jour, k)).filter(Boolean).join(' / '),
        p.rang ? '' : String(personnes(p) || ''), p.consigne ?? '', [p.note, ...alertesDe(p), p.aVerifier].filter(Boolean).join(', '), p.village ?? '', p.endroit, lat, lng, refCourte(p) ? lienPoint(p) : '',
      ]
    }),
  ])
}

// --- Adresse : #j=1,2&t=moto,signaleur&c=lng,lat,zoom ou #j=1&ref=S12

function majAdresse() {
  const { lng, lat } = carte.getCenter()
  const a = ['j=' + jours.filter((j) => j.visible).map((j) => j.id).join(',')]
  if (typesVisibles.size < types.length) a.push('t=' + [...typesVisibles].join(','))
  a.push(`c=${lng.toFixed(5)},${lat.toFixed(5)},${carte.getZoom().toFixed(2)}`)
  history.replaceState(null, '', '#' + a.join('&'))
}

function lireAdresse() {
  const a = new URLSearchParams(location.hash.slice(1))
  const liste = (cle) => a.get(cle)?.split(',')
  const vue = liste('c')?.map(Number)
  for (const j of jours) j.visible = liste('j')?.includes(String(j.id)) ?? true
  typesVisibles.clear()
  for (const t of types) if (liste('t')?.includes(t.id) ?? true) typesVisibles.add(t.id)
  return { vue: vue?.length === 3 && vue.every(Number.isFinite) ? vue : null, ref: a.get('ref') }
}

function allerA({ vue, ref }) {
  if (ref) {
    const lue = lireReference(ref)
    const p = lue?.type && pointsDuJour().find((p) => p.type === lue.type && p.num === lue.num)
    if (p) return ouvrir(p, true)
    cadrer(false)
    return `Le point ${ref} n'existe pas ou a été supprimé.`
  }
  if (vue) carte.jumpTo({ center: vue.slice(0, 2), zoom: vue[2] })
  else cadrer(false)
}

// --- Démarrage

function montrerVue(vue) {
  document.body.dataset.vue = vue
  for (const b of document.querySelectorAll('button[data-vue]')) b.classList.toggle('actif', b.dataset.vue === vue)
  if (!carte) return
  afficherTiroir()
  carte.resize()
}

function brancher() {
  // appuyer de nouveau sur la vue ouverte la referme
  for (const b of document.querySelectorAll('button[data-vue]')) {
    b.onclick = () => montrerVue(document.body.dataset.vue === b.dataset.vue ? '' : b.dataset.vue)
  }
  $('types-tous').onclick = () => {
    for (const t of types) typesVisibles.add(t.id)
    rafraichir()
  }
  $('types-aucun').onclick = () => {
    typesVisibles.clear()
    popup?.remove()
    rafraichir()
  }
  $('tout-voir').onclick = () => {
    for (const j of jours) j.visible = true
    popup?.remove()
    rafraichir()
    cadrer()
  }
  for (const r of document.querySelectorAll('[name=fond]')) r.onchange = () => changerFond(carte, r.value)
  $('recherche').oninput = afficherListe
  $('recherche').onkeydown = (e) => {
    const [premier] = e.key === 'Enter' ? pointsCherches() : []
    if (premier) ouvrir(premier, true)
  }
  $('pdf').onclick = exporterCarte
  $('csv').onclick = exporterListe
  $('exporter').ontoggle = () => { if ($('exporter').open) preparerVillages() }
  $('fiche-village').onclick = exporterVillages
  $('voir-limites').onclick = () => {
    $('recherche').value = 'à vérifier'
    if (document.body.dataset.vue === 'filtres') montrerVue('points')
    afficherListe()
  }
  $('fiches').onclick = (e) => exporterFiches(pointsDuJour().filter((p) => p.type === 'signaleur'), e.target)
  $('modifier').onclick = () => expliquer(() => changerMode('points'))
  $('ajouter').onclick = () => expliquer(() => changerMode('ajout'))
  $('contact').textContent = contact
  $('contact').href = 'mailto:' + contact
  $('aide-modifier').onclick = () => {
    $('explication').onclose = null
    $('explication-annuler').hidden = true
    $('explication').showModal()
  }
  $('import-jour').append(...jours.map((j) => el('option', { value: j.id }, j.nom)))
  $('importer').onclick = () => expliquer(() => $('fichier').click())
  $('fichier').onchange = importer

  carte.on('click', (e) => {
    if (mode === 'ajout') return placer(e.lngLat.toArray())
    const p = pointSous(e)
    if (p) ouvrir(p)
  })
  carte.on('mousemove', (e) => {
    carte.getCanvas().style.cursor = mode !== 'ajout' && pointSous(e) ? 'pointer' : ''
  })
  carte.on('mousedown', glisser)
  carte.on('touchstart', glisser)
  carte.on('moveend', majAdresse)
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (popup?.isOpen()) popup.remove()
    else if (mode) changerMode('')
  })
  let attente
  window.addEventListener('resize', () => {
    clearTimeout(attente)
    attente = setTimeout(() => { if (document.body.dataset.vue === 'profil') afficherTiroir() }, 150)
  })
  window.addEventListener('hashchange', () => {
    const cible = lireAdresse()
    rafraichir()
    const alerte = allerA(cible)
    if (alerte) message(alerte)
  })
}

document.title = titre
$('titre').textContent = titre
montrerVue('')
message('Chargement...', 0)

const cible = lireAdresse()
const alertes = []
const [c, ...erreurs] = await Promise.all([creerCarte('carte', (m) => alertes.push(m)), ...jours.map(chargerJour)])
carte = c
ajouterCommandes(carte)
ajouterCalques(carte, jours)
brancher()
rafraichir()
// le navigateur peut garder « Photo » coché au rechargement
changerFond(carte, document.querySelector('[name=fond]:checked').value)
alertes.push(allerA(cible), ...erreurs)
message(alertes.filter(Boolean).join(' '), 0)
// brouillons d'une session précédente
if (EN_LOCAL) for (const j of jours) if (j.brouillon && !j.perime) ecrireFichier(j)
// en local, les communes sont enregistrées dans les fichiers : le site publié n'a plus à les chercher
if (EN_LOCAL) for (const j of jours) if (!j.perime) situerJour(j).catch((e) => console.warn(j.nom, e.message))
