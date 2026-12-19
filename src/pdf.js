import { ajouterCalques, creerCarte, dessinerPicto, majPoints, majTraces, nombreEchecs, reprendreDalles } from './carte.js'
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

// fiches : [{ jour, points, zones, coord, nom, type, sousTitre, infos: [[libellé, texte]] }]
export async function exporterFiches(fiches, { nomFichier, avancement }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ format: 'a4' })
  // une carte à part, hors de l'écran : la fiche ne dépend pas de la taille de la fenêtre
  const boite = document.createElement('div')
  boite.style.cssText = `position:fixed;left:-5000px;top:0;width:${DETAIL.l * PX}px;height:${DETAIL.h * PX}px`
  document.body.append(boite)
  let carte
  try {
    let erreurFond = ''
    carte = await creerCarte(boite, (m) => { erreurFond = m }, { pixelRatio: 2, interactive: false, fadeDuration: 0 })
    if (erreurFond) throw new Error(erreurFond)
    const jours = [...new Set(fiches.map((f) => f.jour))]
    ajouterCalques(carte, jours)

    const vue = async ({ l, h, zoom }, coord) => {
      boite.style.height = h * PX + 'px'
      carte.resize()
      carte.jumpTo({ center: coord, zoom })
      return { img: await lireImage(carte), metresParMm: metresParPixel(carte) * PX, l, h }
    }
    const poser = ({ img, metresParMm, l, h }, y) => {
      doc.addImage(img, 'JPEG', MARGE, y, l, h)
      doc.setDrawColor(0).setLineWidth(0.2).rect(MARGE, y, l, h)
      echelle(doc, MARGE, y + h + 4, metresParMm)
      doc.text('Les flèches indiquent le sens de la course', MARGE + l / 2, y + h + 5, { align: 'center' })
      doc.text('Fond de carte © IGN', MARGE + l, y + h + 5, { align: 'right' })
    }

    for (const [i, f] of fiches.entries()) {
      avancement(i + 1)
      if (i) doc.addPage()
      majTraces(carte, jours.map((j) => ({ ...j, visible: j === f.jour })))
      majPoints(carte, f.points, f.zones)
      const detail = await vue(DETAIL, f.coord)
      const approche = await vue(APPROCHE, f.coord)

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
      poser(detail, y)
      poser(approche, y + DETAIL.h + 9)
    }
  } finally {
    carte?.remove()
    boite.remove()
  }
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
