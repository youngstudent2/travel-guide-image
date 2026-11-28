import { createHash, randomUUID } from 'node:crypto'
import * as http from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { readEnvValue } from '../server/env.js'
import { walkRoute } from '../server/services.js'
import { coordinate, orderedCoords } from '../shared/geo.js'
import { layoutMapLabels } from '../shared/map-labels.js'
import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { legTransports, TRANSPORT_KINDS, TRANSPORT_STYLES, transportStyle } from '../shared/transport.js'
import { normalizeTrip } from '../shared/trip-schema.js'
import { escapeHtml as esc } from './build-album.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const width = 604, height = 356, tileSize = 256
const defaultTiles = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const digest = value => createHash('sha256').update(value).digest('hex')
const round = n => Number(n.toFixed(2))
const stopName = p => p.shortName || p.name
const coordKey = p => p.lon.toFixed(5) + ',' + p.lat.toFixed(5)
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
const slug = value => [...value.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')].slice(0, 60).join('') || '行程'

function periodLabel(points, sharedStart) {
  const visits = points.slice(sharedStart ? 1 : 0)
  const clock = visits.find(p => /\d{1,2}:\d{2}/.test(p.time))?.time.match(/(\d{1,2}):\d{2}/)
  const hour = clock ? Number(clock[1]) : null
  const period = hour === null ? '' : hour < 11 ? '上午' : hour < 14 ? '午间' : hour < 18 ? '下午' : '晚间'
  const landmark = visits.find(p => p.highlight) || visits.find(p => p.category !== 'hotel') || visits[0]
  return [period, stopName(landmark)].filter(Boolean).join(' · ')
}

function editorialCards(day) {
  if (day.cards.length) return day.cards
  const points = day.points, legs = legTransports(points)
  const count = points.length <= 6 ? 1 : Math.min(3, Math.ceil(points.length / 5))
  const cards = []
  let start = 0
  for (let i = 0; i < count; i++) {
    let end = points.length - 1
    const remaining = count - i
    if (remaining > 1) {
      const target = (end - start) / remaining
      let best = -Infinity
      for (let j = start + 2; j <= points.length - 1 - 2 * (remaining - 1); j++) {
        const stop = points[j]
        let score = -2 * Math.abs(j - start - target)
        if (stop.category === 'hotel' || /午休|午间休息/.test(stop.time)) score += 3
        if (legs[j]?.kind === 'taxi') score += 2
        if (/^(12|13):/.test(stop.time)) score += 1
        if (score > best) { best = score; end = j }
      }
    }
    const section = points.slice(start, end + 1)
    const period = count === 1 ? '全日行程' : periodLabel(section, i > 0)
    cards.push({ points: section, period, mode: day.mode, sharedStart: i > 0, photos: [], notes: [] })
    start = end
  }
  return cards
}

// Sniff the bytes, not the server's MIME header (tile servers may return HTML errors).
function rasterType(b) {
  if (b.length >= 33 && b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      b.toString('ascii', 12, 16) === 'IHDR' && b.toString('ascii', b.length - 8, b.length - 4) === 'IEND') return 'image/png'
  if (b[0] === 255 && b[1] === 216 && b[2] === 255 && b.at(-2) === 255 && b.at(-1) === 217) return 'image/jpeg'
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6))) return 'image/gif'
  return ''
}

async function cachedImage(url, file, requiredType) {
  function dataUri(bytes) {
    const type = rasterType(bytes)
    return type && (!requiredType || type === requiredType) ? 'data:' + type + ';base64,' + bytes.toString('base64') : ''
  }
  try {
    const cached = dataUri(await readFile(file))
    if (cached) return cached
  } catch { /* An absent or unreadable cache entry is a miss. */ }
  const response = await fetch(url, { signal: AbortSignal.timeout(10000),
    headers: { 'User-Agent': 'TravelGuideWorkflow/1.0 (personal itinerary atlas)', Accept: 'image/*' } })
  if (!response.ok) { await response.body?.cancel(); return '' }
  const bytes = Buffer.from(await response.arrayBuffer())
  const uri = dataUri(bytes)
  if (uri) {
    const temp = file + '.' + randomUUID()
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(temp, bytes)
      await rename(temp, file)
    } catch { await rm(temp, { force: true }).catch(() => {}) }
  }
  return uri
}

async function loadPhoto(photo, opts) {
  try {
    let src
    if (/^https?:\/\//i.test(photo.url)) {
      src = await cachedImage(photo.url, join(opts.cacheDir, 'photos', digest(photo.url)))
    } else {
      const [folder] = photo.url.split('/')
      const base = resolve(root, folder)
      const path = await realpath(resolve(root, decodeURIComponent(photo.url)))
      if (!['assets', 'trips'].includes(folder) || !path.startsWith(base + sep)) return null
      const bytes = await readFile(path), type = rasterType(bytes)
      if (type) src = 'data:' + type + ';base64,' + bytes.toString('base64')
    }
    // object-position is the only author-supplied CSS value.
    const position = /^(?:left|right|top|bottom|center|-?\d+(?:\.\d+)?%)(?:\s+(?:left|right|top|bottom|center|-?\d+(?:\.\d+)?%))?$/.test(photo.position)
      ? photo.position : '50% 50%'
    return src ? { ...photo, src, position } : null
  } catch { return null }
}

function viewport(stops, roads) {
  const origin = stops[0]?.lon ?? 0
  function world([lon, lat]) {
    // Center longitude on the first stop to preserve local date-line crossings.
    return { x: (origin + ((lon - origin + 540) % 360) - 180 + 180) / 360,
      y: (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 }
  }
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  function include(pair) {
    const { x, y } = world(pair)
    left = Math.min(left, x); right = Math.max(right, x)
    top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  for (const p of stops) include([p.lon, p.lat])
  for (const path of roads) for (const pair of path) include(pair)
  if (!stops.length) include([0, 0])
  const maxScale = Math.min((width - 64) / (right - left), (height - 52) / (bottom - top))
  let zoom = Math.max(10, Math.min(17, Math.round(Math.log2(maxScale / tileSize))))
  if (stops.length <= 1) zoom = 15
  else if (maxScale === Infinity) zoom = 16
  // A region larger than a z10 viewport needs a schematic overview to keep every stop on paper.
  // Fit continuously between native tile zooms so short legs use the full plate.
  const scale = Number.isFinite(maxScale) ? Math.min(tileSize * 2 ** 17, maxScale) : tileSize * 2 ** zoom
  const x0 = (left + right) * scale / 2 - width / 2, y0 = (top + bottom) * scale / 2 - height / 2
  function project(pair) {
    const { x, y } = world(pair)
    return { x: x * scale - x0, y: y * scale - y0 }
  }
  return { zoom, x0, y0, tileSpan:scale / 2 ** zoom, tiled:stops.length > 0 && scale >= tileSize * 2 ** 10, project }
}

async function tileLayer(view, opts) {
  if (!opts.fetchTiles || !view.tiled) return []
  const { zoom, x0, y0, tileSpan } = view, n = 2 ** zoom, jobs = []
  const dir = opts.tileUrl === defaultTiles ? 'tiles' : join('tiles', digest(opts.tileUrl).slice(0, 16))
  for (let ty = Math.max(0, Math.floor(y0 / tileSpan)); ty < Math.min(n, Math.ceil((y0 + height) / tileSpan)); ty++) {
    for (let tx = Math.floor(x0 / tileSpan); tx < Math.ceil((x0 + width) / tileSpan); tx++) {
      jobs.push({ x: (tx % n + n) % n, y: ty, px: tx * tileSpan - x0, py: ty * tileSpan - y0 })
    }
  }
  const images = new Array(jobs.length)
  let next = 0
  async function worker() {
    while (next < jobs.length) {
      const i = next++, { x, y, px, py } = jobs[i]
      const url = opts.tileUrl.replaceAll('{z}', zoom).replaceAll('{x}', x).replaceAll('{y}', y)
      try {
        const uri = await cachedImage(url, join(opts.cacheDir, dir, String(zoom), x + '_' + y + '.png'), 'image/png')
        if (uri) images[i] = `<image href="${uri}" x="${px}" y="${py}" width="${tileSpan}" height="${tileSpan}"/>`
      } catch { /* The grid remains visible under each missing tile. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker))
  return images.filter(Boolean)
}

function stopLabels(points, stops, paths) {
  const seen = new Set(), labels = []
  points.forEach((p, i) => {
    const key = coordKey(p)
    if (seen.has(key)) return
    seen.add(key)
    const chars = [...stopName(p)]
    const text = chars.length <= 14 ? chars.join('') : chars.slice(0, 13).join('') + '…'
    labels.push({ ...stops[i], index: i, name: p.name, text, w: [...text].length * 14 + 8, h: 21 })
  })
  const boxes = layoutMapLabels(labels, width, height, 5, paths)
  const placed = []
  labels.forEach((label, i) => {
    let box = boxes[i]
    if (placed.some(b => overlaps(box, b))) {
      // Dense clusters can exhaust the shared layout's radial candidates. Search free rows.
      let best, distance = Infinity
      for (let y = 5; y + box.h <= height - 5; y += 7) {
        for (let x = 5; x + box.w <= width - 5; x += 12) {
          const candidate = { x, y, w: box.w, h: box.h }
          const d = Math.hypot(x + box.w / 2 - label.x, y + box.h / 2 - label.y)
          if (d < distance && !placed.some(b => overlaps(candidate, b)) &&
              !labels.some(p => overlaps(candidate, { x: p.x - 8, y: p.y - 8, w: 16, h: 16 }))) {
            distance = d; best = candidate
          }
        }
      }
      box = best
    }
    if (box) { label.box = box; placed.push(box) }
  })
  return labels
}

function legPills(stops, styles, occupied) {
  const pills = []
  styles.forEach((style, i) => {
    if (style.kind === 'walk') return
    const a = stops[i], b = stops[i + 1]
    if (Math.hypot(b.x - a.x, b.y - a.y) < 78) return
    for (const dy of [-8.5, -22, 5]) {
      const box = { x:(a.x + b.x) / 2 - 16, y:(a.y + b.y) / 2 + dy, w:32, h:17, style }
      if (box.x < 2 || box.y < 2 || box.x + box.w > width - 2 || box.y + box.h > height - 2) continue
      if (occupied.some(r => overlaps(box, r)) || pills.some(r => overlaps(box, r))) continue
      pills.push(box)
      break
    }
  })
  return pills
}

function routeLayer(mode, paths, styles, stops, boxes, routed) {
  const arrows = routeArrows(paths, { labels: boxes, stops, width, height })
  const pills = legPills(stops, styles, [...boxes,
    ...stops.map(p => ({ x:p.x - 10, y:p.y - 10, w:20, h:20 })),
    ...arrows.map(p => ({ x:p.x - 11, y:p.y - 11, w:22, h:22 }))])
  const lines = paths.map((path, i) => {
    const style = styles[i], real = mode === 'real' && routed[i]
    const pts = path.map(p => round(p.x) + ',' + round(p.y)).join(' ')
    return `<g data-geometry="${real ? 'osrm' : 'line'}"><polyline points="${pts}" stroke="rgba(255,253,248,0.92)" stroke-width="6.8"/><polyline points="${pts}" stroke="${style.color}" stroke-width="3.6"/></g>`
  })
  return `<g class="${mode}"><g fill="none" stroke-linecap="round" stroke-linejoin="round">${lines.join('')}</g>
    ${arrows.map(a => `<path d="${arrowGlyph}" transform="translate(${round(a.x)} ${round(a.y)}) rotate(${round(a.angle)}) scale(${round(a.scale)})" fill="${styles[a.leg].arrowColor}" stroke="#fffdf8" stroke-width="1.8" paint-order="stroke"/>`).join('')}
    ${pills.map(({ x, y, style }) => `<g transform="translate(${round(x)} ${round(y)})"><rect width="32" height="17" rx="6" fill="${style.pillBg}" stroke="${style.pillBorder}"/><text x="16" y="12.5" text-anchor="middle" font-size="11" font-weight="700" fill="${style.pillText}">${style.shortLabel}</text></g>`).join('')}</g>`
}

// OSRM supplies walking geometry. A taxi or transit transfer stays straight in both views.
async function walkingPaths(points, styles) {
  const paths = []
  for (let i = 0; i < styles.length;) {
    if (styles[i].kind !== 'walk') { i++; continue }
    const start = i
    while (styles[i]?.kind === 'walk') i++
    try {
      const { legs } = await walkRoute(orderedCoords(points.slice(start, i + 1)))
      for (let j = start; j < i; j++) {
        const path = legs[j - start]?.path
        if (path?.length >= 2 && path.every(p => Array.isArray(p) && coordinate(p[0], p[1]))) paths[j] = path
      }
    } catch { /* This walking stretch retains its straight-line fallback. */ }
  }
  return paths
}

async function buildCardMapSvg(card, styles, opts, id) {
  const { points } = card
  const coords = points.map(p => [p.lon, p.lat])
  const direct = coords.slice(1).map((p, i) => [coords[i], p])
  const paths = opts.fetchRoutes && card.mode !== 'line' ? await walkingPaths(points, styles) : []
  const roads = direct.map((line, i) => paths[i] ? [line[0], ...paths[i], line[1]] : line)
  const view = viewport(points, roads), tiles = await tileLayer(view, opts)
  const stops = coords.map(view.project)
  const realPaths = roads.map(path => path.map(view.project)), directPaths = direct.map(path => path.map(view.project))
  const labels = stopLabels(points, stops, [...realPaths, ...directPaths]), boxes = labels.map(l => l.box).filter(Boolean)
  const leaders = [], names = [], pins = []
  const pinByCoord = new Map()
  for (const { x, y, index, name, text, box } of labels) {
    const pin = { number:pinByCoord.size || '起', color:index ? styles[index - 1].color : '#93462d' }
    pinByCoord.set(coordKey(points[index]), pin)
    // Leave the arrow tip exposed between close neighbours at the atlas scale.
    const crowded = labels.some(p => p.index !== index && Math.hypot(p.x - x, p.y - y) < 32)
    if (box) {
      const ax = Math.max(box.x, Math.min(x, box.x + box.w)), ay = Math.max(box.y, Math.min(y, box.y + box.h))
      leaders.push(`<line x1="${round(x)}" y1="${round(y)}" x2="${round(ax)}" y2="${round(ay)}" stroke="#766e59" stroke-width=".9"/>`)
      names.push(`<text x="${round(box.x + box.w / 2)}" y="${round(box.y + 15)}"><title>${esc(name)}</title>${esc(text)}</text>`)
    }
    pins.push(`<g class="pin" transform="translate(${round(x)} ${round(y)})"><title>${esc(name)}</title><circle r="${crowded ? 6.5 : 8.5}" fill="${pin.color}" stroke="#fffdf8" stroke-width="2"/><text y="${crowded ? 3 : 3.6}" text-anchor="middle" fill="white" font-size="${crowded ? 9 : 10}" font-weight="700">${pin.number}</text></g>`)
  }
  const grid = 'grid-' + id
  const routed = paths.some(Boolean)
  return { tiled: !!tiles.length, routed, pinByCoord,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-zoom="${view.zoom}" role="img" aria-label="${esc(card.period || card.title || '站点')}路线图">
    <defs><pattern id="${grid}" width="32" height="32" patternUnits="userSpaceOnUse"><rect width="32" height="32" fill="#efece1"/><path d="M32 0H0V32" fill="none" stroke="#d6cbb6" stroke-width=".8"/></pattern></defs>
    <rect width="100%" height="100%" fill="url(#${grid})"/><g class="tiles">${tiles.join('')}</g>
    ${routed ? routeLayer('real', realPaths, styles, stops, boxes, paths) : ''}
    ${routeLayer('direct', directPaths, styles, stops, boxes, paths)}
    ${leaders.join('')}${pins.join('')}<g fill="#23382e" stroke="#fffdf8" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke" text-anchor="middle" font-size="14" font-weight="700">${names.join('')}</g></svg>` }
}

const css = `
* { box-sizing:border-box }
:root {
  --paper:#fcf8ed; --rule:#d6cbb6; --ink:#182721; --secondary:#35483f; --muted:#596b61;
  --day1:#93462d; --day2:#226464; --day3:#626036; --day4:#9d4d29; --day5:#69485b;
  --serif:"Noto Serif SC","Songti SC","STSong","SimSun",Georgia,serif;
  scrollbar-color:#c5bda9 transparent
}
html,body { margin:0; background:#ece7db; color:var(--ink); font-family:"Noto Sans SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei UI",system-ui,sans-serif; font-variant-numeric:tabular-nums }
::selection { background:#d9ebe3; color:#133429 }
body { padding:16px 12px 40px }
nav,.day-sheet { width:100%; max-width:680px; margin:0 auto }
nav { position:sticky; top:8px; z-index:1; padding:10px 14px; background:var(--paper); border:1px solid var(--rule); border-radius:6px; margin-bottom:14px }
.nav-row,.controls { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
.controls { margin-top:8px }
select,button { font-family:inherit; font-size:14px; font-weight:600; line-height:1.4; padding:7px 12px; border:1px solid #c5bda9; border-radius:5px; color:var(--secondary); background:#fffdf8; cursor:pointer }
select { flex:1; min-width:5em }
button:enabled:hover,select:hover { background:#f3efe4 }
button:disabled { color:#68776e; background:#f3efe4; cursor:default }
button[aria-pressed=true],button[aria-pressed=true]:hover { background:#10664e; color:white; border-color:#10664e }
:focus-visible { outline:3px solid #c98232; outline-offset:2px }

.day-sheet { --gutter:32px; background:var(--paper); box-shadow:0 8px 24px #18272116; overflow-wrap:anywhere }
.masthead { padding:28px var(--gutter) 22px; border-top:5px solid var(--accent); border-bottom:1px solid #dfd7c7 }
.day-meta,.period-row,.maphead { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:6px 14px }
.day-meta,.period-row { color:var(--muted); font-size:13px; line-height:1.5 }
.day-meta b,.period-row strong,.maphead strong { color:var(--accent) }
h1,h2 { margin:0; font-family:var(--serif); font-weight:700; text-wrap:balance }
h1 { margin-top:12px; font-size:30px; line-height:1.3; letter-spacing:-.02em }
.subtitle,.intro,.morning,.map-caption,.notes { text-wrap:pretty }
.subtitle { max-width:38em; margin:7px 0 0; font-size:15px; line-height:1.6; color:var(--secondary) }
.glance { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 18px; margin-top:16px; padding:10px 14px; background:#f3ede0; border-radius:6px; font-size:14px; line-height:1.5; color:var(--secondary) }
.morning { margin:10px 0 0; font-size:14px; line-height:1.6; color:var(--secondary) }
.morning strong { color:var(--muted); margin-right:.65em }

.card { padding-top:26px; background:#fcfaf4 }
.card + .card { margin-top:8px; border-top:1px solid var(--rule) }
.card-head { padding:0 var(--gutter) }
.period-row strong { font-size:14px }
h2 { margin-top:6px; font-size:23px; line-height:1.35 }
.intro { margin:6px 0 0; font-size:15.5px; line-height:1.65; color:var(--secondary) }
.hero { display:grid; height:230px; margin:16px var(--gutter) 0; border:1px solid var(--rule); border-radius:8px; overflow:hidden }
.hero.duo { height:200px; grid-template-columns:1.55fr 1fr; gap:6px }
.photo { min-width:0; min-height:0; margin:0; position:relative }
.photo img { display:block; width:100%; height:100%; object-fit:cover }
.photo figcaption { position:absolute; inset:auto 0 0; padding:34px 12px 9px; background:linear-gradient(transparent, rgba(20,32,26,.72)); font-size:13px; line-height:1.5; color:white; text-shadow:0 1px 2px #14201a }

.mapblock { margin:20px var(--gutter) 0 }
.maphead strong { font-size:14.5px; line-height:1.5 }
.keys,.key { display:inline-flex; align-items:center; gap:10px }
.key { gap:4px; font-size:13px; color:var(--secondary); white-space:nowrap }
.key svg { width:21px; height:15px }
.order { display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 6px; margin:5px 0 9px; color:var(--secondary); font-size:14px; line-height:1.5 }
.order i { font-style:normal; color:var(--muted) }
.map-frame { padding:6px; background:#f3ede0; border:1px solid #d2c8b4; border-radius:8px }
.map-frame>svg { width:100%; height:auto; display:block }
.tiles { filter:saturate(.72) contrast(.94) brightness(1.02) }
.real,.road-view .direct { display:none }
.road-view .real { display:inline }
.map-caption { margin:8px 0 0; color:#4a5c53; font-size:13.5px; line-height:1.6 }

.stop-list { margin:18px var(--gutter) 0; padding:0; list-style:none; border-bottom:1px solid #e6decb }
.stop-list li { display:grid; grid-template-columns:54px minmax(0,1fr); align-items:baseline; padding:9px 0; border-top:1px solid #e6decb }
.stop-time { font-size:14px; font-weight:600; color:var(--muted) }
.stop-main { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 6px }
.stop-name { display:inline-flex; align-items:baseline; gap:6px; font-size:15px; line-height:1.55 }
.badge { align-self:baseline; flex:none; min-width:18px; height:18px; line-height:18px; border-radius:50%; color:white; background:var(--pin); text-align:center; font-size:11px; font-weight:700 }
.pill { display:inline-block; max-width:100%; padding:2px 7px; border-radius:5px; font-size:12px; line-height:1.5; color:#504c40; background:#eee9dc }
.rating { color:#7a4710; background:#f6ead7 }
.arrival { color:var(--pill-text); background:var(--pill-bg); box-shadow:inset 0 0 0 1px var(--pill-border) }
.notes { margin:16px var(--gutter) 0; font-size:15px; line-height:1.72; color:#2b3d35 }
.notes p { margin:0 }
.notes p + p { margin-top:10px }
.credit { padding:14px var(--gutter) 24px; font-size:11px; line-height:1.5; color:#68776e }
.render-capture { padding:0 }
.render-capture nav { display:none }
.render-capture .day-sheet { width:680px; margin:0; box-shadow:none }
@media screen and (max-width:600px) {
  body { padding:0 0 20px } nav { top:0; margin-bottom:6px }
  .day-sheet { --gutter:16px }
  h1 { font-size:28px }
  .hero { height:190px } .hero.duo { height:165px }
  .stop-list li { grid-template-columns:48px minmax(0,1fr) }
}
@media print {
  @page { margin:8mm }
  html,body { background:white; padding:0; print-color-adjust:exact; -webkit-print-color-adjust:exact }
  nav { display:none } .day-sheet,.day-sheet[hidden] { display:block; box-shadow:none }
  .card { break-after:page } .day-sheet:last-child .card:last-child { break-after:auto }
  .masthead { break-after:avoid } .map-frame,.hero,.notes p,.stop-list li { break-inside:avoid }
}
`

function fieldNotes(card) {
  if (card.notes.length) return card.notes.map(n => `<p>${esc(n)}</p>`).join('')
  return card.points.slice(card.sharedStart ? 1 : 0).filter(p => p.note)
    .map(p => `<p><b>${esc(stopName(p))}</b>　${esc(p.note)}</p>`).join('')
}

function stopList(points, pinByCoord) {
  if (!points.length) return ''
  const rows = points.map(p => {
    const pin = pinByCoord.get(coordKey(p))
    const style = transportStyle(p.transport)
    const rating = p.rating == null ? '' : `<span class="pill rating">${esc(p.rating)} 分</span>`
    const budget = p.budget ? `<span class="pill">${esc(p.budget)}</span>` : ''
    const arrival = p.transport ? `<span class="pill arrival" style="--pill-text:${style.pillText};--pill-bg:${style.pillBg};--pill-border:${style.pillBorder}">${esc(p.transport)}</span>` : ''
    return `<li><span class="stop-time">${esc(p.time)}</span><div class="stop-main"><strong class="stop-name"><span class="badge" style="--pin:${pin.color}">${pin.number}</span>${esc(p.name)}</strong>${rating}${budget}${arrival}</div></li>`
  })
  return `<ol class="stop-list" aria-label="各站时间与交通">${rows.join('')}</ol>`
}

function breakdown(legs) {
  return TRANSPORT_KINDS.map(kind => {
    const count = legs.filter(s => s.kind === kind).length
    return count ? TRANSPORT_STYLES[kind].shortLabel + ' ' + count + ' 段' : ''
  }).filter(Boolean).join(' · ')
}

function masthead(trip, day, cards, di) {
  const dayLabel = ['第 ' + (di + 1) + ' 天', dateLabel(day.date)].filter(Boolean).join(' · ')
  const summary = breakdown(cards.flatMap(c => legTransports(c.points)))
  const morning = [day.morningTitle, day.morningNote].filter(Boolean).join('　')
  return `<header class="masthead"><div class="day-meta"><span>${esc(trip.title)}</span><b>${esc(dayLabel)}</b></div>
    <h1>${esc(day.title || trip.destination || trip.title)}</h1>${day.subtitle ? '<p class="subtitle">' + esc(day.subtitle) + '</p>' : ''}
    <div class="glance"><strong>${cards.length} 个时段</strong>${summary ? '<span>' + esc(summary) + '</span>' : ''}</div>
    ${morning ? '<p class="morning"><strong>出发提醒</strong>' + esc(morning) + '</p>' : ''}</header>`
}

function dateLabel(date) {
  if (!date) return ''
  const dt = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(dt.getTime())) return date
  return new Intl.DateTimeFormat('zh-CN', { month:'long', day:'numeric', weekday:'long', timeZone:'UTC' }).format(dt)
}

function pacingLine(points) {
  const timed = points.filter(p => p.time)
  const landmarks = timed.length <= 4 ? timed : [timed[0], timed[Math.floor(timed.length / 2)], timed.at(-1)]
  return landmarks.map(p => (p.time.match(/\d{1,2}:\d{2}/)?.[0] || p.time) + ' ' + stopName(p)).join(' → ')
}

async function cardHtml(card, di, ci, count, opts) {
  const points = card.points, legs = legTransports(points)
  const [map, allPhotos] = await Promise.all([buildCardMapSvg(card, legs, opts, di + '-' + ci),
    opts.fetchPhotos ? Promise.all(card.photos.map(p => loadPhoto(p, opts))) : []])
  const photos = allPhotos.filter(Boolean)
  const hero = photos.map((p, i) => `<figure class="photo" data-photo="${i}"><img alt="${esc(p.caption)}" src="${p.src}" style="object-position:${esc(p.position)}">${p.caption ? '<figcaption>' + esc(p.caption) + '</figcaption>' : ''}</figure>`).join('')
  const summary = card.mapSummary || breakdown(legs) || '站点位置'
  const keys = [...new Set(legs)].map(s => `<span class="key" data-kind="${s.kind}"><svg viewBox="0 0 21 15" aria-hidden="true"><path d="M0 7.5h16" stroke="${s.color}" stroke-width="3"/><path d="M12 2l8 5.5-8 5.5z" fill="${s.arrowColor}"/></svg>${s.shortLabel}</span>`).join('')
  const title = card.title || (points.length > 1 ? stopName(points[0]) + '至' + stopName(points.at(-1)) : points[0]?.name)
  const pacing = card.mapCaption || pacingLine(points)
  const notes = fieldNotes(card)
  const hasAmap = [...card.notes, ...points.flatMap(p => [p.note, p.transport])].some(text => /高德/.test(text))
  const credits = [map.tiled ? opts.attribution : '底图：示意网格', map.routed ? '步行路网：OSRM' : '', hasAmap ? '实查来源：高德' : ''].filter(Boolean)
  const photoCredits = photos.map((p, i) => p.credit ? `<span data-credit="${i}">　/　${esc(p.credit)}</span>` : '').join('')
  return `<article class="card"${map.routed ? ' data-routed' : ''}>
    <header class="card-head"><div class="period-row"><strong>${String(ci + 1).padStart(2, '0')} · ${esc(card.period || '行程')}</strong><span>${ci + 1} / ${count}</span></div>
    ${title ? '<h2>' + esc(title) + '</h2>' : ''}${card.intro ? '<p class="intro">' + esc(card.intro) + '</p>' : ''}</header>
    ${hero ? `<div class="hero${photos.length === 2 ? ' duo' : ''}">${hero}</div>` : ''}
    ${points.length ? `<div class="mapblock"><div class="maphead"><strong>${esc(summary)}</strong><span class="keys">${keys}</span></div>
    <div class="order">${points.map(p => '<span>' + esc(stopName(p)) + '</span>').join('<i aria-hidden="true">→</i>')}</div>
    <div class="map-frame">${map.svg}</div>${pacing ? '<p class="map-caption">' + esc(pacing) + '</p>' : ''}</div>` : '<p class="notes">本时段暂无站点。</p>'}
    ${stopList(points, map.pinByCoord)}${notes ? '<div class="notes">' + notes + '</div>' : ''}
    <footer class="credit">${points.length ? credits.map(esc).join('　/　') : ''}${photoCredits}</footer></article>`
}

// Kept entirely local: navigating, switching layers and printing work from file://.
function atlasControls() {
  // A damaged raster can have a valid signature but fail a browser decode.
  window.photosReady = Promise.all(Array.from(document.images, async img => {
    try { await img.decode() }
    catch {
      const figure = img.closest('figure'), hero = figure.parentNode
      hero.closest('.card').querySelector('[data-credit="' + figure.dataset.photo + '"]')?.remove()
      figure.remove()
      hero.classList.remove('duo')
      if (!hero.children.length) hero.remove()
    }
  }))
  const sheets = [...document.querySelectorAll('.day-sheet')]
  const select = document.querySelector('select')
  const prev = document.querySelector('#prev'), next = document.querySelector('#next')
  const toggles = [...document.querySelectorAll('[data-mode]')]
  function showDay(index) {
    select.selectedIndex = index
    sheets.forEach((sheet, i) => { sheet.hidden = i !== index })
    prev.disabled = index === 0
    next.disabled = index === sheets.length - 1
    const routedCards = sheets[index].querySelectorAll('[data-routed]')
    const roadView = !!sheets[index].querySelector('.road-view')
    for (const button of toggles) {
      button.disabled = button.dataset.mode === 'real' && !routedCards.length
      button.setAttribute('aria-pressed', roadView === (button.dataset.mode === 'real'))
    }
  }
  select.onchange = () => { showDay(select.selectedIndex); window.scrollTo(0, 0) }
  prev.onclick = () => { showDay(select.selectedIndex - 1); window.scrollTo(0, 0) }
  next.onclick = () => { showDay(select.selectedIndex + 1); window.scrollTo(0, 0) }
  for (const button of toggles) button.onclick = () => {
    sheets[select.selectedIndex].querySelectorAll('[data-routed]').forEach(card => card.classList.toggle('road-view', button.dataset.mode === 'real'))
    showDay(select.selectedIndex)
  }
  showDay(select.selectedIndex)
}

async function buildHtml(trip, days, opts) {
  const sheets = [], choices = []
  for (const [di, day] of trip.days.entries()) {
    const cards = []
    for (const [ci, card] of days[di].entries()) cards.push(await cardHtml(card, di, ci, days[di].length, opts))
    sheets.push(`<section class="day-sheet" data-day="${di + 1}" style="--accent:var(--day${di % 5 + 1})"${di ? ' hidden' : ''}>${masthead(trip, day, days[di], di)}${cards.join('\n')}</section>`)
    choices.push(`<option value="${di + 1}">第${di + 1}天　${esc(day.title || dateLabel(day.date))}</option>`)
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(trip.title)}</title><style>${css}</style></head>
    <body><nav aria-label="行程导航"><div class="nav-row"><select aria-label="选择行程日期">${choices.join('')}</select><button id="prev">上一天</button><button id="next">下一天</button></div>
    <div class="controls" role="group" aria-label="路线显示"><button data-mode="line" aria-pressed="true">直线实线</button><button data-mode="real" aria-pressed="false">步行路网</button></div></nav>
    <main>${sheets.join('\n')}</main><script>(${atlasControls.toString()})()</script></body></html>`
}

async function capture(html, trip, days, stage, opts) {
  const { chromium } = await import('@playwright/test')
  let browser
  const errors = []
  for (const channel of ['chrome', 'msedge', undefined]) {
    try { browser = await chromium.launch({ channel, headless:true }); break }
    catch (error) { errors.push(error.message.split('\n')[0]) }
  }
  if (!browser) throw new Error('Cannot launch Chrome, Edge or bundled Chromium. ' + errors.join(' / '))
  const dayImages = [], cardImages = []
  try {
    const page = await browser.newPage({ viewport:{ width:720, height:1000 }, deviceScaleFactor:opts.scale })
    await page.setContent(html, { waitUntil:'load' })
    await page.evaluate(async () => {
      document.body.classList.add('render-capture')
      await document.fonts.ready
      await window.photosReady
    })
    const shot = { type:opts.format === 'jpg' ? 'jpeg' : 'png', animations:'disabled' }
    if (shot.type === 'jpeg') shot.quality = opts.quality
    await mkdir(join(stage, 'cards'))
    for (const [di, cards] of days.entries()) {
      await page.locator('select').selectOption(String(di + 1), { force:true })
      const sheet = page.locator('.day-sheet').nth(di)
      const prefix = '第' + (di + 1) + '天-'
      const dayPath = prefix + slug(trip.days[di].title || trip.title) + '.' + opts.format
      await sheet.screenshot({ ...shot, path:join(stage, dayPath) })
      dayImages.push(dayPath)
      for (const [ci, card] of cards.entries()) {
        const name = prefix + String(ci + 1).padStart(2, '0') + '-' + slug(card.period || card.title || '行程') + '.' + opts.format
        const cardPath = join('cards', name)
        await sheet.locator('.card').nth(ci).screenshot({ ...shot, path:join(stage, cardPath) })
        cardImages.push(cardPath)
      }
    }
    return { dayImages, cardImages }
  } finally { await browser.close() }
}

export async function renderGuide(input, options = {}) {
  const trip = normalizeTrip(input)
  const opts = { scale:2, format:'jpg', quality:92, skipImages:false, fetchTiles:true, fetchRoutes:true, fetchPhotos:true,
    cacheDir:join(root, '.cache'), ...options }
  const outputDir = resolve(options.outputDir ?? join(root, 'output', trip.id))
  if (!['jpg', 'png'].includes(opts.format)) throw new Error('format must be jpg or png')
  if (!Number.isFinite(opts.scale) || opts.scale <= 0) throw new Error('scale must be a positive number')
  if (!Number.isInteger(opts.quality) || opts.quality < 0 || opts.quality > 100) throw new Error('quality must be an integer from 0 to 100')
  opts.tileUrl = opts.fetchTiles && readEnvValue('TILE_URL') || defaultTiles
  opts.attribution = opts.fetchTiles && readEnvValue('TILE_ATTRIBUTION') || '地图数据 © OpenStreetMap contributors'
  const days = trip.days.map(editorialCards)
  const html = await buildHtml(trip, days, opts)
  await mkdir(outputDir, { recursive:true })
  const stage = await mkdtemp(join(outputDir, '.render-'))
  try {
    const files = opts.skipImages ? { dayImages:[], cardImages:[] } : await capture(html, trip, days, stage, opts)
    await writeFile(join(stage, 'index.html'), html)
    if (files.cardImages.length) await mkdir(join(outputDir, 'cards'), { recursive:true })
    for (const path of [...files.dayImages, ...files.cardImages, 'index.html']) await rename(join(stage, path), join(outputDir, path))
    return { tripId:trip.id, outputDir, htmlPath:join(outputDir, 'index.html'),
      dayImages:files.dayImages.map(p => join(outputDir, p)), cardImages:files.cardImages.map(p => join(outputDir, p)) }
  } finally { await rm(stage, { recursive:true, force:true }) }
}

export async function renderGuideFromFile(inputPath, options = {}) {
  return renderGuide(JSON.parse((await readFile(inputPath, 'utf8')).replace(/^\uFEFF/, '')), options)
}

async function main(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals:true, options:{
    all:{ type:'boolean' }, out:{ type:'string' }, scale:{ type:'string' }, format:{ type:'string' }, 'html-only':{ type:'boolean' },
  } })
  if (positionals.length !== (values.all ? 0 : 1)) throw new Error('Usage: node scripts/render-guide.js <trip.json> | --all [--out <dir>] [--scale 2] [--format jpg|png] [--html-only]')
  // Standalone CLI follows the operator's existing HTTP(S)_PROXY / NO_PROXY on supported Node versions.
  http.setGlobalProxyFromEnv?.()
  const opts = { scale:Number(values.scale ?? 2), format:values.format ?? 'jpg', skipImages:!!values['html-only'] }
  const inputs = positionals.slice()
  if (values.all) {
    const tripsDir = join(root, 'trips')
    for (const entry of (await readdir(tripsDir, { withFileTypes:true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) inputs.push(join(tripsDir, entry.name, 'trip.json'))
    }
  }
  for (const path of inputs) {
    const input = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''))
    const outputDir = values.out && (values.all ? join(values.out, normalizeTrip(input).id) : values.out)
    const result = await renderGuide(input, { ...opts, outputDir })
    console.log(`${result.dayImages.length} day image(s), ${result.cardImages.length} card image(s) · ${result.htmlPath}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
}
