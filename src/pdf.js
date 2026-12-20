import { ajouterCalques, creerCarte, dessinerPicto, majPoints, majTraces, maplibregl, nombreEchecs, reprendreDalles } from './carte.js'
import { dessinerProfil } from './profil.js'

const FORMATS = { A4: [210, 297], A3: [297, 420] }
const MARGE = 10
const DPI = 200

const attendre = (carte, evenement, delai) =>
  new Promise((ok) => {
    const fini = (aTemps) => {
      clearTimeout(minuteur)
      carte.off(evenement, arrive)
      ok(aTemps)
    }
    const arrive = () => fini(true)
    const minuteur = setTimeout(() => fini(false), delai)
    carte.on(evenement, arrive)
  })

async function lireImage(carte) {
  reprendreDalles(carte) // restes d'une coupure pendant la navigation
  const complete = await attendre(carte, 'idle', 40000)
  if (nombreEchecs(carte)) throw new Error('le fond de carte IGN ne répond pas, réessayez dans un instant')
  if (!complete) throw new Error('le fond de carte est trop long à charger, réessayez dans un instant')
  let donnees
  // le canvas n'est lisible que pendant le rendu
  carte.once('render', () => { donnees = carte.getCanvas().toDataURL('image/jpeg', 0.9) })
  const rendu = attendre(carte, 'render', 5000)
  carte.triggerRepaint()
  await rendu
  if (!donnees) throw new Error("la carte n'a pas pu être capturée")
  return donnees
}

// Redessine la carte affichée avec plus de pixels, puis revient à l'état normal.
async function capturer(carte, largeurMm) {
  const avant = carte.getPixelRatio()
  const { clientWidth: l, clientHeight: h } = carte.getContainer()
  const voulu = ((largeurMm / 25.4) * DPI) / l
  try {
    carte.setPixelRatio(Math.max(avant, Math.min(voulu, 4096 / Math.max(l, h))))
    return await lireImage(carte)
  } finally {
    carte.setPixelRatio(avant)
  }
}

function longueurEchelle(max) {
  const p = 10 ** Math.floor(Math.log10(max))
  return [5, 2, 1].find((n) => n * p <= max) * p
}

const metresParPixel = (carte) => (40075016.686 * Math.cos((carte.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** carte.getZoom())

function echelle(doc, x, y, metresParMm, max = 50) {
  const metres = longueurEchelle(max * metresParMm)
  const fin = x + metres / metresParMm
  doc.setDrawColor(0).setLineWidth(0.4)
  doc.line(x, y, fin, y).line(x, y - 1, x, y + 1).line(fin, y - 1, fin, y + 1)
  doc.setFont('helvetica', 'normal').setFontSize(8).text(metres >= 1000 ? `${metres / 1000} km` : `${metres} m`, fin + 2, y + 1)
}

function enTete(doc, titre, largeur) {
  doc.setTextColor(0).setFont('helvetica', 'bold').setFontSize(13).text(titre, MARGE, MARGE + 4)
  doc.setFont('helvetica', 'normal').setFontSize(9)
  doc.text('Édité le ' + new Date().toLocaleDateString('fr-FR'), largeur - MARGE, MARGE + 4, { align: 'right' })
}

// --- Carte affichée à l'écran

export async function exporterCarte(carte, { titre, jours, types, format, nomFichier }) {
  const { jsPDF } = await import('jspdf')
  const { clientWidth, clientHeight } = carte.getContainer()
  const paysage = clientWidth >= clientHeight
  const doc = new jsPDF({ orientation: paysage ? 'landscape' : 'portrait', format: format.toLowerCase() })
  const [court, long] = FORMATS[format]
  const [L, H] = paysage ? [long, court] : [court, long]
  const utile = L - 2 * MARGE

  // on place d'abord la légende pour connaître sa hauteur
  doc.setFont('helvetica', 'normal').setFontSize(9)
  const elements = [
    ...jours.map((j) => ({ texte: `${j.nom} (${j.km} km)`, couleur: j.couleur, l: 9 })),
    ...types.map((t) => ({ texte: `${t.nom} (${t.nombre})`, type: t, l: 6 })),
  ]
  let x = 0
  let ligne = 0
  for (const e of elements) {
    const l = e.l + doc.getTextWidth(e.texte) + 5
    if (x && x + l > utile) {
      x = 0
      ligne++
    }
    e.x = MARGE + x
    e.ligne = ligne
    x += l
  }

  const haut = MARGE + 8
  const place = H - haut - (ligne + 1) * 6 - 6 - MARGE
  const k = Math.min(utile / clientWidth, place / clientHeight)
  const l = clientWidth * k
  const h = clientHeight * k
  const gauche = MARGE + (utile - l) / 2

  // relevé avant la capture, au cas où la carte bouge pendant ce temps
  const metresParMm = metresParPixel(carte) / k
  const img = await capturer(carte, l)

  enTete(doc, titre, L)
  doc.addImage(img, 'JPEG', gauche, haut, l, h)
  doc.setDrawColor(0).setLineWidth(0.2).rect(gauche, haut, l, h)

  const bas = haut + h + 5
  for (const e of elements) {
    const y = bas + e.ligne * 6
    if (e.type) doc.addImage(dessinerPicto(e.type).toDataURL(), 'PNG', e.x, y - 2.5, 5, 5)
    else doc.setDrawColor(e.couleur).setLineWidth(1.2).line(e.x, y, e.x + 7, y)
    doc.text(e.texte, e.x + e.l, y + 1.1)
  }
  const y = bas + (ligne + 1) * 6 + 1
  echelle(doc, MARGE, y, metresParMm)
  doc.text('Les flèches indiquent le sens de la course', L / 2, y + 1, { align: 'center' })
  doc.text('Fond de carte © IGN', L - MARGE, y + 1, { align: 'right' })
  doc.save(nomFichier)
}

// --- Fiches de poste : une page par point

const DETAIL = { l: 190, h: 115, zoom: 17.2 }
const APPROCHE = { l: 190, h: 62, zoom: 13.8 }
const PX = 4 // pixels d'écran par millimètre de papier

// Une carte à part, hors de l'écran : la fiche ne dépend pas de la taille de la fenêtre.
// dessiner reçoit vue(taille, cadrage), qui renvoie l'image à passer à poser().
async function avecCarte(jours, dessiner) {
  const boite = document.createElement('div')
  boite.style.cssText = `position:fixed;left:-5000px;top:0;width:${DETAIL.l * PX}px;height:${DETAIL.h * PX}px`
  document.body.append(boite)
  let carte
  try {
    let erreurFond = ''
    carte = await creerCarte(boite, (m) => { erreurFond = m }, { pixelRatio: 2, interactive: false, fadeDuration: 0 })
    if (erreurFond) throw new Error(erreurFond)
    ajouterCalques(carte, jours)
    // sur une fiche, chaque point garde son picto et son numéro, même vu de loin
    carte.setLayoutProperty('postes-loin', 'visibility', 'none')
    for (const calque of ['postes', 'points-noms']) carte.setLayerZoomRange(calque, 0, 24)
    const vue = async ({ l, h }, { center, zoom, coords }) => {
      boite.style.height = h * PX + 'px'
      carte.resize()
      if (coords) {
        const bords = new maplibregl.LngLatBounds()
        for (const c of coords) bords.extend(c)
        // plus de place à droite, où s'écrivent les numéros
        carte.fitBounds(bords, { padding: { top: 30, bottom: 30, left: 35, right: 60 }, maxZoom: 17.2, animate: false })
      } else carte.jumpTo({ center, zoom })
      return { img: await lireImage(carte), metresParMm: metresParPixel(carte) * PX, l, h }
    }
    const contenu = (jour, points, zones) => {
      majTraces(carte, jours.map((j) => ({ ...j, visible: j === jour })))
      majPoints(carte, points, zones)
    }
    await dessiner(vue, contenu)
  } finally {
    carte?.remove()
    boite.remove()
  }
}

function poser(doc, { img, metresParMm, l, h }, y) {
  doc.addImage(img, 'JPEG', MARGE, y, l, h)
  doc.setDrawColor(0).setLineWidth(0.2).rect(MARGE, y, l, h)
  echelle(doc, MARGE, y + h + 4, metresParMm)
  doc.text('Les flèches indiquent le sens de la course', MARGE + l / 2, y + h + 5, { align: 'center' })
  doc.text('Fond de carte © IGN', MARGE + l, y + h + 5, { align: 'right' })
}

// fiches : [{ jour, points, zones, coord, nom, type, sousTitre, infos: [[libellé, texte]] }]
export async function exporterFiches(fiches, { nomFichier, avancement }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ format: 'a4' })
  await avecCarte([...new Set(fiches.map((f) => f.jour))], async (vue, contenu) => {
    for (const [i, f] of fiches.entries()) {
      avancement(i + 1)
      if (i) doc.addPage()
      contenu(f.jour, f.points, f.zones)
      const detail = await vue(DETAIL, { center: f.coord, zoom: DETAIL.zoom })
      const approche = await vue(APPROCHE, { center: f.coord, zoom: APPROCHE.zoom })

      doc.setTextColor(0).setFont('helvetica', 'bold').setFontSize(22).text(f.nom, MARGE, 20)
      doc.addImage(dessinerPicto(f.type).toDataURL(), 'PNG', 188, 11, 12, 12)
      doc.setFont('helvetica', 'normal').setFontSize(11).text(f.sousTitre, MARGE, 27)
      let y = 37
      for (const [libelle, texte] of f.infos) {
        const lignes = doc.setFont('helvetica', 'normal').setFontSize(11).splitTextToSize(texte, 155)
        doc.setFont('helvetica', 'bold').text(libelle, MARGE, y)
        doc.setFont('helvetica', 'normal').text(lignes, 45, y)
        y += lignes.length * 5 + 2
      }
      y += 1
      // consigne très longue : les cartes passent sur une deuxième page
      if (y + DETAIL.h + APPROCHE.h + 18 > 297) {
        doc.addPage()
        y = MARGE
      }
      poser(doc, detail, y)
      poser(doc, approche, y + DETAIL.h + 9)
    }
  })
  doc.save(nomFichier)
}

// --- Fiches par village : pour chaque jour, les heures de passage, une carte et les points

// la hauteur suit la forme du terrain, pour ne pas imprimer de vide sur les côtés
function tailleVillage(coords) {
  const [x, y] = [0, 1].map((i) => coords.map((c) => c[i]))
  const large = (Math.max(...x) - Math.min(...x)) * Math.cos((y[0] * Math.PI) / 180)
  const haut = Math.max(...y) - Math.min(...y)
  const h = large || haut ? (190 - 24) * (haut / (large || 1e-9)) + 15 : 80
  return { l: 190, h: Math.round(Math.max(75, Math.min(125, h))) }
}

// fiches : [{ nom, jours: [{ jour, nom, depart, passages, points, surCarte, total, vues: [{ titre, coords }] }] }]
export async function exporterVillages(fiches, { titre, nomFichier, avancement }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ format: 'a4' })
  let y
  let village

  const page = (suite) => {
    doc.addPage()
    doc.setTextColor(0).setFont('helvetica', 'bold').setFontSize(suite ? 11 : 22).text(village + (suite ? ' (suite)' : ''), MARGE, suite ? 15 : 20)
    doc.setFont('helvetica', 'normal').setFontSize(9).text('Édité le ' + new Date().toLocaleDateString('fr-FR'), 200, 15, { align: 'right' })
    y = suite ? 24 : 27
  }
  const place = (h) => { if (y + h > 285) page(true) }

  // colonnes : [{ titre, x, l, droite }]
  const tableau = (colonnes, lignes) => {
    const rangee = (cellules, gras, petit) => {
      doc.setFont('helvetica', gras ? 'bold' : 'normal').setFontSize(10)
      const textes = cellules.map((c, i) => doc.splitTextToSize(String(c), colonnes[i].l))
      doc.setFontSize(9)
      const notes = petit ? doc.splitTextToSize(petit, 150) : []
      const haut = Math.max(...textes.map((t) => t.length)) * 4.4
      const h = haut + notes.length * 4 + 2.4
      return { h, dessiner: () => {
        doc.setFont('helvetica', gras ? 'bold' : 'normal').setFontSize(10)
        textes.forEach((t, i) => doc.text(t, colonnes[i].droite ? colonnes[i].x + colonnes[i].l : colonnes[i].x, y, { align: colonnes[i].droite ? 'right' : 'left' }))
        if (notes.length) doc.setFontSize(9).setTextColor(80).text(notes, colonnes[0].x + 4, y + haut).setTextColor(0)
        doc.setDrawColor(gras ? 90 : 200).setLineWidth(0.1).line(MARGE, y + h - 4.6, 200, y + h - 4.6)
        y += h
      } }
    }
    const entete = rangee(colonnes.map((c) => c.titre), true)
    place(entete.h + 8)
    entete.dessiner()
    for (const { cellules, note } of lignes) {
      const r = rangee(cellules, false, note)
      if (y + r.h > 285) {
        page(true)
        entete.dessiner()
      }
      r.dessiner()
    }
  }

  await avecCarte([...new Set(fiches.flatMap((f) => f.jours.map((x) => x.jour)))], async (vue, contenu) => {
    for (const [i, f] of fiches.entries()) {
      avancement(i + 1)
      village = f.nom
      page(false)
      doc.setFontSize(11).text(titre, MARGE, y)
      y += 11
      for (const x of f.jours) {
        place(60)
        doc.setFont('helvetica', 'bold').setFontSize(14).text(x.nom, MARGE, y)
        doc.setFont('helvetica', 'normal').setFontSize(9).text(doc.splitTextToSize(x.depart, 190), MARGE, y + 5)
        y += 13
        if (x.passages.length) {
          tableau([{ titre: 'Passage', x: 11, l: 18 }, { titre: 'Lieu', x: 32, l: 85 }, { titre: 'Km', x: 118, l: 18, droite: true }, { titre: 'Heure de passage estimée', x: 146, l: 54 }],
            x.passages.map((p) => ({ cellules: [p.passage, p.nom, p.km, p.heure] })))
          y += 3
        }
        contenu(x.jour, x.surCarte, x.jour.zones)
        for (const v of x.vues) {
          const taille = tailleVillage(v.coords)
          // un zoom suit : la vue large lui laisse de la place sur la même page
          if (x.vues.length > 1 && v === x.vues[0]) taille.h = Math.min(taille.h, 88)
          // un peu moins haute plutôt qu'un grand blanc en bas de page
          const reste = Math.floor(285 - y - 12)
          if (reste >= 75) taille.h = Math.min(taille.h, reste)
          const carte = await vue(taille, { coords: v.coords })
          place(taille.h + 12)
          doc.setFont('helvetica', 'bold').setFontSize(10).text(v.titre, MARGE, y)
          poser(doc, carte, y + 2.5)
          y += taille.h + 16
        }
        if (x.points.length) {
          tableau([{ titre: 'Point', x: 11, l: 34 }, { titre: 'Type', x: 47, l: 34 }, { titre: 'Position', x: 83, l: 94 }, { titre: 'Personnes', x: 179, l: 20, droite: true }],
            x.points.map((p) => ({ cellules: p.cellules, note: p.consigne })))
          doc.setFont('helvetica', 'bold').setFontSize(10).text([`${x.points.length} point${x.points.length > 1 ? 's' : ''}`, x.total].filter(Boolean).join(', '), 11, y + 1)
        } else doc.setFont('helvetica', 'normal').setFontSize(10).text('Aucun point dans cette commune.', 11, y)
        y += 14
      }
    }
  })
  doc.deletePage(1) // page blanche créée par jsPDF
  doc.save(nomFichier)
}

// --- Profil et horaires

export async function exporterProfil({ titre, resume, donnees, nomFichier }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ orientation: 'landscape', format: 'a4' })
  const c = document.createElement('canvas')
  const [l, h] = [1050, 540]
  c.width = l * 2.5
  c.height = h * 2.5
  const x = c.getContext('2d')
  x.scale(2.5, 2.5)
  dessinerProfil(x, { ...donnees, l, h })
  enTete(doc, titre, 297)
  doc.text(resume, MARGE, MARGE + 10)
  doc.addImage(c.toDataURL('image/png'), 'PNG', MARGE, MARGE + 16, 277, (277 * h) / l, undefined, 'FAST')
  doc.text('Altitudes © IGN', 297 - MARGE, 200, { align: 'right' })
  doc.save(nomFichier)
}

// lignes : [{ cellules: [...], gras }], la première colonne est le lieu
export async function exporterHoraires({ titre, resume, colonnes, lignes, nomFichier }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ format: 'a4' })
  const droites = [128, 152, 176, 200]
  let y
  const rangee = (cellules, gras) => {
    doc.setFont('helvetica', gras ? 'bold' : 'normal').setFontSize(10)
    doc.text(doc.splitTextToSize(cellules[0], 92)[0], MARGE + 1, y)
    cellules.slice(1).forEach((c, i) => doc.text(c, droites[i] - 1, y, { align: 'right' }))
    doc.setDrawColor(190).setLineWidth(0.1).line(MARGE, y + 1.8, 200, y + 1.8)
    y += 6
  }
  const debutPage = () => {
    enTete(doc, titre, 210)
    doc.text(resume, MARGE, MARGE + 10)
    y = MARGE + 20
    rangee(colonnes, true)
  }
  debutPage()
  for (const r of lignes) {
    if (y > 285) {
      doc.addPage()
      debutPage()
    }
    rangee(r.cellules, r.gras)
  }
  doc.save(nomFichier)
}
