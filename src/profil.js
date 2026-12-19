// Dessin du profil altimétrique, pour l'écran et pour le PDF.

const ecrire = (v) => String(Number(v.toFixed(3))).replace('.', ',')
const MARGE = { gauche: 46, droite: 14, bas: 22 }

function graduations(min, max, nombre) {
  const brut = (max - min) / nombre
  const p = 10 ** Math.floor(Math.log10(brut))
  const pas = [1, 2, 5, 10].find((n) => n * p >= brut) * p
  const liste = []
  for (let v = Math.ceil(min / pas) * pas; v <= max + 1e-9; v += pas) liste.push(v)
  return liste
}

// points  : [{ km, alt }]
// reperes : [{ km, texte, important }], les importants sont placés en premier
export function dessinerProfil(x, { l, h, points, reperes, zones, couleur }) {
  const haut = Math.min(96, h * 0.42)
  const k0 = points[0].km
  const k1 = points.at(-1).km
  const alts = points.map((p) => p.alt)
  const bas = Math.floor((Math.min(...alts) - 10) / 10) * 10
  // au moins 100 m d'amplitude, pour qu'un parcours plat ait l'air plat
  const sommet = Math.max(Math.max(...alts), bas + 100)
  const base = h - MARGE.bas
  const X = (km) => MARGE.gauche + ((km - k0) / (k1 - k0)) * (l - MARGE.gauche - MARGE.droite)
  const Y = (alt) => base - ((alt - bas) / (sommet - bas)) * (base - haut)
  const altA = (km) => {
    const i = Math.max(0, Math.min(points.length - 1, Math.round(((km - k0) / (k1 - k0)) * (points.length - 1))))
    return points[i].alt
  }

  x.fillStyle = '#fff'
  x.fillRect(0, 0, l, h)
  x.font = '11px Arial, Helvetica, sans-serif'
  x.lineWidth = 1

  x.strokeStyle = '#ddd'
  x.fillStyle = '#444'
  x.textAlign = 'right'
  x.textBaseline = 'middle'
  for (const a of graduations(bas, sommet, Math.max(2, Math.floor((base - haut) / 35)))) {
    x.beginPath()
    x.moveTo(MARGE.gauche, Y(a))
    x.lineTo(l - MARGE.droite, Y(a))
    x.stroke()
    x.fillText(`${a} m`, MARGE.gauche - 5, Y(a))
  }

  x.beginPath()
  x.moveTo(X(k0), base)
  for (const p of points) x.lineTo(X(p.km), Y(p.alt))
  x.lineTo(X(k1), base)
  x.closePath()
  x.globalAlpha = 0.15
  x.fillStyle = couleur
  x.fill()
  x.globalAlpha = 1
  x.beginPath()
  for (const p of points) x.lineTo(X(p.km), Y(p.alt))
  x.strokeStyle = couleur
  x.lineWidth = 2
  x.lineJoin = 'round'
  x.stroke()

  // zones de ravitaillement et poubelle, en bande au pied du profil
  for (const z of zones) {
    x.fillStyle = z.couleur
    x.fillRect(X(z.de), base - 7, Math.max(3, X(z.a) - X(z.de)), 7)
  }

  x.lineWidth = 1
  x.strokeStyle = '#444'
  x.fillStyle = '#444'
  x.beginPath()
  x.moveTo(MARGE.gauche, base + 0.5)
  x.lineTo(l - MARGE.droite, base + 0.5)
  x.stroke()
  x.textAlign = 'center'
  x.textBaseline = 'top'
  const ticks = graduations(k0, k1, Math.max(2, Math.floor(l / 80)))
  ticks.forEach((k, i) => x.fillText(i === ticks.length - 1 ? `${ecrire(k)} km` : ecrire(k), Math.min(X(k), l - 20), base + 5))

  // noms écrits à la verticale ; ceux qui se toucheraient sont laissés de côté
  const places = []
  for (const r of [...reperes].sort((a, b) => b.important - a.important)) {
    const px = X(r.km)
    if (places.some((p) => Math.abs(p - px) < 13)) continue
    places.push(px)
    x.strokeStyle = r.important ? '#000' : '#aaa'
    x.beginPath()
    x.moveTo(px, haut - 4)
    x.lineTo(px, Y(altA(r.km)))
    x.stroke()
    x.save()
    x.translate(px, haut - 8)
    x.rotate(-Math.PI / 2)
    x.textAlign = 'left'
    x.textBaseline = 'middle'
    x.fillStyle = r.important ? '#000' : '#444'
    x.font = `${r.important ? 'bold ' : ''}11px Arial, Helvetica, sans-serif`
    x.fillText(r.texte, 0, 0, haut - 12)
    x.restore()
  }

  return {
    haut,
    base,
    X,
    Y,
    // position sous la souris
    lire(px) {
      const part = (px - MARGE.gauche) / (l - MARGE.gauche - MARGE.droite)
      const i = Math.max(0, Math.min(points.length - 1, Math.round(part * (points.length - 1))))
      // pente sur environ 200 m
      const a = points[Math.max(0, i - 2)]
      const b = points[Math.min(points.length - 1, i + 2)]
      return { ...points[i], pente: ((b.alt - a.alt) / ((b.km - a.km) * 1000)) * 100 }
    },
  }
}
