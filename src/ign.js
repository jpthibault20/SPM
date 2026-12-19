// Services de l'IGN (gratuits, sans clé) : altitudes, villages, adresses.
import { passages, pointA, preparer } from './geo.js'

const IGN = 'https://data.geopf.fr'

async function json(url, options = {}) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), ...options })
  if (!r.ok) throw new Error(`l'IGN a répondu ${r.status}`)
  return r.json()
}

export async function altitudes(trace) {
  const parcours = preparer(trace)
  // l'IGN accepte 5000 points par demande
  const pas = Math.max(50, Math.ceil(parcours.longueur / 4000))
  const points = []
  for (let m = 0; m <= parcours.longueur; m += pas) points.push(pointA(parcours, m))
  const { elevations } = await json(IGN + '/altimetrie/1.0/calcul/alti/rest/elevation.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      lon: points.map((p) => p[0].toFixed(6)).join('|'),
      lat: points.map((p) => p[1].toFixed(6)).join('|'),
      resource: 'ign_rge_alti_wld',
      delimiter: '|',
      zonly: 'true',
    }),
  })
  // -99999 : pas de donnée à cet endroit
  const brutes = elevations.map((v) => (v > -1000 ? v : null))
  if (brutes.every((v) => v === null)) throw new Error('pas d’altitude connue à cet endroit')
  for (let i = 0; i < brutes.length; i++) brutes[i] ??= brutes[i - 1] ?? brutes.find((v) => v !== null)
  // moyenne glissante, pour gommer les ponts et les talus
  const valeurs = brutes.map((_, i) => {
    const voisins = brutes.slice(Math.max(0, i - 2), i + 3)
    return Math.round((voisins.reduce((a, b) => a + b) / voisins.length) * 10) / 10
  })
  return { pas, valeurs }
}

// Communes et hameaux traversés : [{ nom, coord }], coord étant sur le tracé.
export async function villages(trace) {
  const parcours = preparer(trace)
  const { plan } = parcours
  const lng = trace.map((c) => c[0])
  const lat = trace.map((c) => c[1])
  const marge = 0.005
  const min = (t) => t.reduce((a, b) => Math.min(a, b)) - marge
  const max = (t) => t.reduce((a, b) => Math.max(a, b)) + marge
  const filtre = `BBOX(geometrie,${min(lng)},${min(lat)},${max(lng)},${max(lat)},'EPSG:4326') AND nature='Lieu-dit habité' AND importance IN ('1','2','3')`
  const reponse = await json(IGN + '/wfs?' + new URLSearchParams({
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: 'BDTOPO_V3:zone_d_habitation',
    OUTPUTFORMAT: 'application/json', SRSNAME: 'EPSG:4326', COUNT: '5000', CQL_FILTER: filtre,
  }))

  const echantillon = []
  for (let m = 0; m <= parcours.longueur; m += 25) {
    const coord = pointA(parcours, m)
    echantillon.push({ m, coord, xy: plan(coord) })
  }

  const trouves = []
  for (const f of reponse.features) {
    const nom = f.properties.toponyme?.trim()
    if (!nom) continue
    const contours = f.geometry.coordinates.map((polygone) => polygone[0].map(plan))
    const sommets = contours.flat()
    const centre = [0, 1].map((i) => sommets.reduce((s, p) => s + p[i], 0) / sommets.length)
    const rayon = Math.max(...sommets.map((p) => Math.hypot(p[0] - centre[0], p[1] - centre[1])))
    // « fictif » : petit hameau dont l'IGN ne donne que la position, sans contour
    const tolerance = f.properties.fictif ? 200 : 40

    let passage = null
    const fini = () => {
      if (!passage) return
      const { m, coord } = passage
      const connu = trouves.some((v) => v.nom === nom && passages(parcours, v.coord).passages.some((p) => Math.abs(p - m) < 300))
      if (!connu) trouves.push({ nom, coord: coord.map((v) => Number(v.toFixed(6))) })
      passage = null
    }
    for (const e of echantillon) {
      const d = Math.hypot(e.xy[0] - centre[0], e.xy[1] - centre[1])
      if (d <= rayon + tolerance && contours.some((c) => dansOuPres(e.xy, c, tolerance))) {
        if (!passage || d < passage.d) passage = { d, m: e.m, coord: e.coord, fin: e.m }
        passage.fin = e.m
      } else if (passage && e.m - passage.fin > 500) fini()
    }
    fini()
  }
  return trouves
}

function dansOuPres([x, y], contour, tolerance) {
  let dedans = false
  for (let i = 1; i < contour.length; i++) {
    const [ax, ay] = contour[i - 1]
    const [bx, by] = contour[i]
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) dedans = !dedans
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2
    const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l2)) : 0
    if (Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y) <= tolerance) return true
  }
  return dedans
}

export async function adresse([lng, lat]) {
  try {
    const { features } = await json(`${IGN}/geocodage/reverse?lon=${lng}&lat=${lat}&limit=1`, { signal: AbortSignal.timeout(8000) })
    const p = features[0]?.properties
    if (!p) return ''
    const lieu = [p.name, p.city].filter(Boolean).join(', ')
    return p.distance > 30 ? `près de ${lieu} (${Math.round(p.distance)} m)` : lieu
  } catch {
    return '' // la fiche sort quand même, sans l'adresse
  }
}
