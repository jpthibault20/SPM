import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { types } from './config.js'
import { listeNumeros } from './donnees.js'

maplibregl.setWorkerUrl(workerUrl)

const IGN = 'https://data.geopf.fr'
const STYLE = IGN + '/annexes/ressources/vectorTiles/styles/PLAN.IGN/standard.json'
const PHOTO = IGN + '/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}'
const DENSITE = 4 // les pictos sont dessinés 4 fois plus gros pour rester nets en PDF

let calquesPlan = [] // calques du plan à cacher quand on affiche la photo
let sousLesNoms // les tracés passent sous ce calque, pour que les noms de rue restent lisibles

// Chaque dalle du fond de carte est redemandée en cas de coupure passagère.
// L'IGN fait garder ses réponses 21 jours par le navigateur, même les erreurs :
// les nouveaux essais passent donc outre ce qui est gardé (cache: 'reload').
maplibregl.addProtocol('dalle', async ({ url }, { signal }) => {
  for (let essai = 1; ; essai++) {
    try {
      const r = await fetch(url.replace('dalle://', 'https://'), {
        cache: essai === 1 ? 'default' : 'reload',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      })
      const data = r.ok ? await r.arrayBuffer() : null
      if (data?.byteLength) return { data }
      throw Object.assign(new Error(`dalle ${r.status}`), { status: r.status })
    } catch (e) {
      // 404 confirmé : il n'y a vraiment pas de carte ici (hors de France)
      if (signal.aborted || essai === 4 || (e.status === 404 && essai === 3)) throw e
      await new Promise((ok) => setTimeout(ok, essai * 400))
    }
  }
})

const ZOOM_PICTOS = 12.5 // en dessous, les postes sont de simples points
export const CALQUES_POINTS = ['course', 'postes', 'postes-loin']

const dallesEnEchec = new WeakMap()

export const nombreEchecs = (carte) => dallesEnEchec.get(carte).length

// Redemande les dalles qui n'ont pas pu être chargées.
export function reprendreDalles(carte) {
  const echecs = dallesEnEchec.get(carte).splice(0)
  for (const source of new Set(echecs.map((e) => e.source))) {
    carte.refreshTiles(source, echecs.filter((e) => e.source === source).map(({ dalle: { x, y, z } }) => ({ x, y, z })))
  }
}

export async function creerCarte(conteneur, surErreur, options = {}) {
  let style
  try {
    const r = await fetch(STYLE)
    if (!r.ok) throw new Error(r.status)
    style = await r.json()
  } catch {
    surErreur('Le fond de carte IGN ne répond pas, seuls les parcours sont affichés.')
    style = { version: 8, glyphs: IGN + '/annexes/ressources/vectorTiles/fonts/{fontstack}/{range}.pbf', sources: {}, layers: [] }
  }
  calquesPlan = style.layers.filter((c) => c.type !== 'symbol' && c.layout?.visibility !== 'none').map((c) => c.id)
  sousLesNoms = style.layers[style.layers.findLastIndex((c) => c.type !== 'symbol') + 1]?.id
  // sans ce fond, un morceau de carte manquant sortirait en noir dans les PDF
  const blanc = { id: 'blanc', type: 'background', paint: { 'background-color': '#fff' } }
  style.sources.photo = { type: 'raster', tiles: [PHOTO], tileSize: 256, maxzoom: 19 }
  style.layers.unshift(blanc, { id: 'photo', type: 'raster', source: 'photo', layout: { visibility: 'none' } })

  const carte = new maplibregl.Map({
    container: conteneur,
    style,
    center: [2.5, 46.6],
    zoom: 5,
    maxZoom: 19.5,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    attributionControl: false,
    transformRequest: (url, type) => ({ url: type === 'Tile' ? url.replace('https://', 'dalle://') : url }),
    ...options,
    locale: {
      'NavigationControl.ZoomIn': 'Zoomer',
      'NavigationControl.ZoomOut': 'Dézoomer',
      'GeolocateControl.FindMyLocation': 'Ma position',
      'GeolocateControl.LocationNotAvailable': 'Position indisponible',
      'Popup.Close': 'Fermer',
      'AttributionControl.ToggleAttribution': 'Sources',
    },
  })
  // MapLibre tient une dalle en échec pour chargée : on les note pour pouvoir les redemander
  const echecs = []
  dallesEnEchec.set(carte, echecs)
  carte.on('error', (e) => {
    if (e.tile && e.sourceId) echecs.push({ source: e.sourceId, dalle: e.tile.tileID.canonical })
    else console.error(e.error)
  })
  await new Promise((ok) => carte.once('style.load', ok))
  return carte
}

export function ajouterCommandes(carte) {
  carte.touchZoomRotate.disableRotation()
  carte.keyboard.disableRotation()
  carte.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
  carte.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true, positionOptions: { enableHighAccuracy: true } }), 'top-right')
  carte.addControl(new maplibregl.ScaleControl({ maxWidth: 120 }), 'bottom-left')
  carte.addControl(new maplibregl.AttributionControl({ compact: false, customAttribution: '© IGN' }), 'bottom-right')
}

export function changerFond(carte, fond) {
  const photo = fond === 'photo'
  carte.setLayoutProperty('photo', 'visibility', photo ? 'visible' : 'none')
  for (const id of calquesPlan) carte.setLayoutProperty(id, 'visibility', photo ? 'none' : 'visible')
}

export function dessinerPicto(type) {
  const t = 26
  const c = document.createElement('canvas')
  c.width = c.height = t * DENSITE
  const x = c.getContext('2d')
  x.scale(DENSITE, DENSITE)
  x.beginPath()
  if (type.forme === 'carre') x.rect(3, 3, t - 6, t - 6)
  else if (type.forme === 'triangle') {
    x.moveTo(t / 2, 2)
    x.lineTo(t - 1.5, t - 3)
    x.lineTo(1.5, t - 3)
    x.closePath()
  }
  else x.arc(t / 2, t / 2, t / 2 - 2, 0, Math.PI * 2)
  x.fillStyle = type.fond
  x.fill()
  x.lineJoin = 'round'
  x.lineWidth = type.forme === 'triangle' ? 2.5 : 1.5
  x.strokeStyle = type.texte
  x.stroke()
  x.fillStyle = type.texte
  x.font = `bold ${[14, 11, 9][type.sigle.length - 1]}px Arial, Helvetica, sans-serif`
  x.textAlign = 'center'
  x.textBaseline = 'middle'
  x.fillText(type.sigle, t / 2, t / 2 + (type.forme === 'triangle' ? 3 : 0.5))
  return c
}

// Sens de la course : flèche blanche cerclée de la couleur du jour.
function dessinerFleche(couleur) {
  const c = document.createElement('canvas')
  c.width = c.height = 22 * DENSITE
  const x = c.getContext('2d')
  x.scale(DENSITE, DENSITE)
  x.beginPath()
  x.moveTo(4, 3)
  x.lineTo(19, 11)
  x.lineTo(4, 19)
  x.lineTo(8, 11)
  x.closePath()
  x.lineJoin = 'round'
  x.strokeStyle = couleur
  x.lineWidth = 4
  x.stroke()
  x.fillStyle = '#fff'
  x.fill()
  return c
}

const image = (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height)
const vide = { type: 'FeatureCollection', features: [] }

export function ajouterCalques(carte, jours) {
  for (const t of types) carte.addImage('type-' + t.id, image(dessinerPicto(t)), { pixelRatio: DENSITE })

  const largeur = (n) => ['interpolate', ['linear'], ['zoom'], 8, 2 + n, 14, 4 + n, 18, 7 + n]
  const forme = { 'line-join': 'round', 'line-cap': 'round' }
  // zones de ravitaillement et poubelle, en bande large sous le tracé
  carte.addSource('zones', { type: 'geojson', data: vide })
  carte.addLayer({
    id: 'zones',
    type: 'line',
    source: 'zones',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'couleur'], 'line-opacity': 0.75, 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 8, 14, 16, 18, 26] },
  }, sousLesNoms)
  for (const j of jours) {
    const source = 'trace-' + j.id
    carte.addSource(source, { type: 'geojson', data: vide })
    carte.addLayer({ id: source + '-bord', type: 'line', source, layout: forme, paint: { 'line-color': '#fff', 'line-width': largeur(3) } }, sousLesNoms)
    carte.addLayer({ id: source, type: 'line', source, layout: forme, paint: { 'line-color': j.couleur, 'line-width': largeur(0) } }, sousLesNoms)
    carte.addImage('fleche-' + j.id, image(dessinerFleche(j.couleur)), { pixelRatio: DENSITE })
    carte.addLayer({
      id: source + '-sens',
      type: 'symbol',
      source,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 100,
        'icon-image': 'fleche-' + j.id,
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 0.9, 17, 1.1],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    }, sousLesNoms)
  }

  carte.addSource('points', { type: 'geojson', data: vide })
  // vue d'ensemble : un point de couleur par poste, les lettres seraient illisibles
  const deLoin = ['in', ['get', 'type'], ['literal', types.filter((t) => t.loin).map((t) => t.id)]]
  carte.addLayer({
    id: 'postes-loin',
    type: 'circle',
    source: 'points',
    maxzoom: ZOOM_PICTOS,
    filter: ['!', deLoin],
    layout: { 'circle-sort-key': ['get', 'ordre'] },
    paint: {
      'circle-color': ['get', 'couleur'],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 2.5, 12.5, 5.5],
      'circle-stroke-color': '#1a1a1a',
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 12.5, 1],
    },
  })
  const pictos = { 'icon-image': ['concat', 'type-', ['get', 'type']], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['get', 'ordre'] }
  carte.addLayer({
    id: 'postes',
    type: 'symbol',
    source: 'points',
    minzoom: ZOOM_PICTOS,
    filter: ['!', deLoin],
    layout: { ...pictos, 'icon-size': ['interpolate', ['linear'], ['zoom'], 12.5, 0.75, 14, 1] },
  })
  carte.addLayer({
    id: 'course',
    type: 'symbol',
    source: 'points',
    filter: deLoin,
    layout: { ...pictos, 'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.75, 14, 1] },
  })
  carte.addLayer({
    id: 'points-noms',
    type: 'symbol',
    source: 'points',
    minzoom: ZOOM_PICTOS,
    layout: {
      'text-field': ['get', 'etiquette'],
      'text-font': ['Source Sans Pro Bold'],
      'text-size': 13,
      // le nom se met du côté où il y a de la place
      'text-variable-anchor': ['left', 'right', 'top', 'bottom', 'top-left', 'bottom-left', 'top-right', 'bottom-right'],
      'text-radial-offset': 1.1,
      'text-max-width': 14,
      'text-justify': 'auto',
      'text-padding': 1,
    },
    paint: { 'text-color': '#000', 'text-halo-color': '#fff', 'text-halo-width': 2 },
  })
}

export function majTraces(carte, jours) {
  const visibles = jours.filter((j) => j.visible)
  for (const j of jours) {
    const source = 'trace-' + j.id
    carte.getSource(source).setData(j.d.trace.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: j.d.trace } } : vide)
    // routes communes à plusieurs jours : on décale pour voir chaque couleur
    const decalage = j.visible ? (visibles.indexOf(j) - (visibles.length - 1) / 2) * 4 : 0
    for (const s of ['', '-bord', '-sens']) carte.setLayoutProperty(source + s, 'visibility', j.visible ? 'visible' : 'none')
    carte.setPaintProperty(source, 'line-offset', decalage)
    carte.setPaintProperty(source + '-bord', 'line-offset', decalage)
    carte.setLayoutProperty(source + '-sens', 'icon-offset', [0, decalage])
  }
}

// un GPM sur une boucle a plusieurs numéros mais un seul repère
const numeros = (p) => (p.kms ? listeNumeros(p.nums) : p.num ? listeNumeros([p.num]) : p.nom)

// vigilance est rouge sur fond blanc : de loin, c'est le rouge qui compte
const couleurPoint = (id) => {
  const t = types.find((t) => t.id === id)
  return t.fond === '#ffffff' ? t.texte : t.fond
}

export const pointsGeojson = (points) => ({
  type: 'FeatureCollection',
  features: points.filter((p) => !p.rang).map((p) => ({
    type: 'Feature',
    // les points de course (début de la liste des types) passent au-dessus, sauf le départ fictif
    properties: { cle: p.cle, etiquette: numeros(p) + (p.personnes > 1 ? ' x' + p.personnes : ''), type: p.type, couleur: couleurPoint(p.type), ordre: p.type === 'fictif' ? -types.length : -types.findIndex((t) => t.id === p.type) },
    geometry: { type: 'Point', coordinates: p.coord },
  })),
})

export function majPoints(carte, points, zones) {
  carte.getSource('points').setData(pointsGeojson(points))
  carte.getSource('zones').setData({
    type: 'FeatureCollection',
    features: zones.map((z) => ({ type: 'Feature', properties: { couleur: z.couleur }, geometry: { type: 'LineString', coordinates: z.coords } })),
  })
}

export { maplibregl }
