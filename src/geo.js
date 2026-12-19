// Distances le long du parcours, en mètres depuis le début du GPX.

const SEUIL = 40 // m : au-delà, le point n'est pas considéré sur le parcours
const ECART = 150 // m : deux passages plus proches que ça n'en font qu'un

// Découpe le tracé en segments sur un plan local en mètres.
export function preparer(trace) {
  const lat0 = trace[0]?.[1] ?? 46
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180)
  const plan = ([lng, lat]) => [lng * kx, lat * 110574]
  const segments = []
  let cumul = 0
  for (let i = 1; i < trace.length; i++) {
    const a = plan(trace[i - 1])
    const b = plan(trace[i])
    const l = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!l) continue
    segments.push({ a, b, l, debut: cumul, de: trace[i - 1], vers: trace[i] })
    cumul += l
  }
  return { plan, segments, longueur: cumul }
}

// Tous les passages de la course devant un point.
export function passages(parcours, coord) {
  const [x, y] = parcours.plan(coord)
  const trouves = []
  let proche = { d: Infinity, m: 0 }
  for (const { a, b, l, debut } of parcours.segments) {
    const ux = (b[0] - a[0]) / l
    const uy = (b[1] - a[1]) / l
    const t = Math.max(0, Math.min(l, (x - a[0]) * ux + (y - a[1]) * uy))
    const d = Math.hypot(a[0] + ux * t - x, a[1] + uy * t - y)
    const m = debut + t
    if (d < proche.d) proche = { d, m }
    if (d > SEUIL) continue
    const dernier = trouves.at(-1)
    if (dernier && m - dernier.fin < ECART) {
      dernier.fin = m
      if (d < dernier.d) Object.assign(dernier, { d, m })
    } else {
      trouves.push({ d, m, fin: m })
    }
  }
  return {
    passages: trouves.length ? trouves.map((p) => p.m) : [proche.m],
    ecart: proche.d,
    horsParcours: proche.d > SEUIL,
  }
}

// Coordonnées du tracé à une distance donnée.
export function pointA(parcours, m) {
  const { segments } = parcours
  let bas = 0
  let haut = segments.length - 1
  while (bas < haut) {
    const milieu = (bas + haut + 1) >> 1
    if (segments[milieu].debut <= m) bas = milieu
    else haut = milieu - 1
  }
  const s = segments[bas]
  const t = Math.max(0, Math.min(1, (m - s.debut) / s.l))
  return [s.de[0] + (s.vers[0] - s.de[0]) * t, s.de[1] + (s.vers[1] - s.de[1]) * t]
}

export function portion(parcours, de, a) {
  const milieu = parcours.segments.filter((s) => s.debut > de && s.debut < a).map((s) => s.de)
  return [pointA(parcours, de), ...milieu, pointA(parcours, a)]
}

// Dénivelé positif : les variations de moins de 5 m sont ignorées,
// sinon le bruit du relevé gonfle le total.
export function denivele(valeurs) {
  let total = 0
  let bas = valeurs[0]
  let haut = valeurs[0]
  for (const v of valeurs) {
    if (v > haut) haut = v
    else if (haut - v >= 5) {
      if (haut - bas >= 5) total += haut - bas
      bas = haut = v
    }
    if (v < bas) bas = haut = v
  }
  return Math.round(total + (haut - bas >= 5 ? haut - bas : 0))
}
