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
import { legTransports, usedTransportStyles } from '../shared/transport.js'
import { normalizeTrip } from '../shared/trip-schema.js'
import { escapeHtml as esc } from './build-album.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const width = 646, height = 380, tileSize = 256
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

function editorialCards(day, tripTitle) {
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
    cards.push({ points: section, period, mode: day.mode, title: i === 0 ? day.title || tripTitle : '',
      intro: i === 0 ? day.subtitle : '', morning: i === 0 ? [day.morningTitle, day.morningNote].filter(Boolean).join('　') : '',
      sharedStart: i > 0, photos: [], notes: [] })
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
  const maxScale = Math.min((width - 108) / (right - left), (height - 92) / (bottom - top))
  let zoom = Math.max(10, Math.min(17, Math.floor(Math.log2(maxScale / tileSize))))
  if (stops.length <= 1) zoom = 15
  else if (maxScale === Infinity) zoom = 16
  // A region larger than a z10 viewport needs a schematic overview to keep every stop on paper.
  const scale = Math.min(tileSize * 2 ** zoom, maxScale)
  const x0 = (left + right) * scale / 2 - width / 2, y0 = (top + bottom) * scale / 2 - height / 2
  function project(pair) {
    const { x, y } = world(pair)
    return { x: x * scale - x0, y: y * scale - y0 }
  }
  return { zoom, x0, y0, tiled: stops.length > 0 && scale === tileSize * 2 ** zoom, project }
}

async function tileLayer(view, opts) {
  if (!opts.fetchTiles || !view.tiled) return []
  const { zoom, x0, y0 } = view, n = 2 ** zoom, jobs = []
  const dir = opts.tileUrl === defaultTiles ? 'tiles' : join('tiles', digest(opts.tileUrl).slice(0, 16))
  for (let ty = Math.max(0, Math.floor(y0 / 256)); ty < Math.min(n, Math.ceil((y0 + height) / 256)); ty++) {
    for (let tx = Math.floor(x0 / 256); tx < Math.ceil((x0 + width) / 256); tx++) {
      jobs.push({ x: (tx % n + n) % n, y: ty, px: tx * 256 - x0, py: ty * 256 - y0 })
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
        if (uri) images[i] = `<image href="${uri}" x="${round(px)}" y="${round(py)}" width="256" height="256"/>`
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

function legPills(paths, styles, occupied) {
  const pills = []
  paths.forEach((path, i) => {
    const style = styles[i]
    if (style.kind === 'walk') return
    const lengths = path.slice(1).map((p, j) => Math.hypot(p.x - path[j].x, p.y - path[j].y))
    const total = lengths.reduce((a, b) => a + b, 0)
    if (total < 70) return
    for (const fraction of [.5, .4, .6, .3, .7]) {
      let d = total * fraction, k = 0
      while (k < lengths.length - 1 && d >= lengths[k]) d -= lengths[k++]
      const a = path[k], b = path[k + 1], t = d / lengths[k]
      for (const dy of [-22, 5]) {
        const box = { x: a.x + (b.x - a.x) * t - 16, y: a.y + (b.y - a.y) * t + dy, w: 32, h: 17, style }
        if (box.x < 2 || box.y < 2 || box.x + box.w > width - 2 || box.y + box.h > height - 2) continue
        if ([...occupied, ...pills].some(r => overlaps(box, r))) continue
        pills.push(box)
        return
      }
    }
  })
  return pills
}

function routeLayer(mode, paths, styles, stops, boxes, routed) {
  const pills = legPills(paths, styles, [...boxes, ...stops.map(p => ({ x: p.x - 9, y: p.y - 9, w: 18, h: 18 }))])
  const arrows = routeArrows(paths, { labels: [...boxes, ...pills], stops, width, height })
  const lines = paths.map((path, i) => {
    const style = styles[i], real = mode === 'real' && routed[i]
    const dash = mode === 'real' ? style.dashArray : style.lineDashArray
    const pts = path.map(p => round(p.x) + ',' + round(p.y)).join(' ')
    return `<g data-geometry="${real ? 'osrm' : 'line'}"><polyline points="${pts}" stroke="rgba(255,253,248,0.92)" stroke-width="6.8"/><polyline points="${pts}" stroke="${style.color}" stroke-width="3.6"${dash ? ` stroke-dasharray="${dash}"` : ''}/></g>`
  })
  return `<g class="${mode}"><g fill="none" stroke-linecap="round" stroke-linejoin="round">${lines.join('')}</g>
    ${arrows.map(a => `<path d="${arrowGlyph}" transform="translate(${round(a.x)} ${round(a.y)}) rotate(${round(a.angle)}) scale(${round(a.scale)})" fill="${styles[a.leg].arrowColor}" stroke="#fffdf8" stroke-width="1.8" paint-order="stroke"/>`).join('')}
    ${pills.map(({ x, y, style }) => `<g transform="translate(${round(x)} ${round(y)})"><rect width="32" height="17" rx="6" fill="${style.pillBg}" stroke="${style.pillBorder}"/><text x="16" y="12.5" text-anchor="middle" font-size="11" font-weight="700" fill="${style.pillText}">${style.shortLabel}</text></g>`).join('')}</g>`
}

async function buildCardMapSvg(card, opts, id) {
  const { points } = card, styles = legTransports(points)
  const coords = points.map(p => [p.lon, p.lat])
  const direct = coords.slice(1).map((p, i) => [coords[i], p])
  let legs = []
  if (opts.fetchRoutes && points.length >= 2 && card.mode !== 'line') {
    try { legs = (await walkRoute(orderedCoords(points))).legs } catch { /* Offline straight-line geometry. */ }
  }
  const routed = direct.map((_, i) => legs[i]?.path?.length >= 2 &&
    legs[i].path.every(p => Array.isArray(p) && coordinate(p[0], p[1])))
  const roads = direct.map((line, i) => routed[i] ? legs[i].path : line)
  const view = viewport(points, roads), tiles = await tileLayer(view, opts)
  const stops = coords.map(view.project)
  const realPaths = roads.map(path => path.map(view.project)), directPaths = direct.map(path => path.map(view.project))
  const labels = stopLabels(points, stops, [...realPaths, ...directPaths]), boxes = labels.map(l => l.box).filter(Boolean)
  const leaders = [], names = [], pins = []
  for (const { x, y, index, name, text, box } of labels) {
    if (box) {
      const ax = Math.max(box.x, Math.min(x, box.x + box.w)), ay = Math.max(box.y, Math.min(y, box.y + box.h))
      leaders.push(`<line x1="${round(x)}" y1="${round(y)}" x2="${round(ax)}" y2="${round(ay)}" stroke="#766e59" stroke-width=".9"/>`)
      names.push(`<text x="${round(box.x + box.w / 2)}" y="${round(box.y + 15)}"><title>${esc(name)}</title>${esc(text)}</text>`)
    }
    pins.push(`<g class="pin" transform="translate(${round(x)} ${round(y)})"><title>${esc(name)}</title><circle r="8.5" fill="${index ? styles[index - 1].color : '#93462d'}" stroke="#fffdf8" stroke-width="2"/><text y="3.6" text-anchor="middle" fill="white" font-size="10" font-weight="700">${index || '起'}</text></g>`)
  }
  const grid = 'grid-' + id
  return { tiled: !!tiles.length, routed: routed.some(Boolean), fallback: routed.some(r => !r),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 646 380" width="646" height="380" data-zoom="${view.zoom}" role="img" aria-label="${esc(card.period || card.title || '站点')}路线图">
    <defs><pattern id="${grid}" width="32" height="32" patternUnits="userSpaceOnUse"><rect width="32" height="32" fill="#efece1"/><path d="M32 0H0V32" fill="none" stroke="#d6cbb6" stroke-width=".8"/></pattern></defs>
    <rect width="100%" height="100%" fill="url(#${grid})"/><g class="tiles">${tiles.join('')}</g>
    ${routeLayer('real', realPaths, styles, stops, boxes, routed)}
    ${routeLayer('direct', directPaths, styles, stops, boxes, routed)}
    ${leaders.join('')}${pins.join('')}<g fill="#23382e" stroke="#fffdf8" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke" text-anchor="middle" font-size="14" font-weight="700">${names.join('')}</g></svg>` }
}

const css = `
* { box-sizing:border-box }
:root { --paper:#fcf8ed; --rule:#d6cbb6; --day1:#93462d; --day2:#226464; --day3:#626036; --day4:#9d4d29; --day5:#69485b }
html,body { margin:0; background:#e8e3d6; color:#1e342f; font-family:"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif; font-variant-numeric:tabular-nums }
body { padding:16px 12px 40px }
nav,.day-sheet { width:100%; max-width:680px; margin:0 auto }
nav { position:sticky; top:8px; z-index:1; padding:10px 12px; background:var(--paper); border:1px solid var(--rule); border-radius:6px; margin-bottom:14px; box-shadow:0 4px 14px #18272112 }
.nav-row,.controls { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
.controls { margin-top:7px }
select,button { font-family:inherit; font-weight:600; line-height:1.4; font-size:14px; padding:6px 10px; border:1px solid #c9c0ac; border-radius:5px; color:#213c32; background:#fffdf8; cursor:pointer }
select { flex:1; min-width:5em }
button:disabled { opacity:.45; cursor:default }
button[aria-pressed=true] { background:#10664e; color:white; border-color:#10664e }
:focus-visible { outline:3px solid #c98232; outline-offset:2px }
.day-sheet { background:var(--paper); box-shadow:0 8px 24px #18272116; overflow-wrap:anywhere }
.card { width:100%; background:var(--paper); overflow:hidden }
.card + .card { border-top:1px solid var(--rule) }
.issue { padding:11px 26px; display:flex; align-items:center; justify-content:space-between; gap:10px; font-size:15px; line-height:24px; letter-spacing:.025em; border-top:5px solid var(--accent) }
.issue span:first-child { font-weight:650; color:#34463b }
.issue .page-no { font-weight:750; font-size:15px; white-space:nowrap; color:#62432b }
.hero { display:flex; height:220px; gap:4px; background:#fff9ea }
.hero.duo { height:210px }
.photo { flex:1; min-width:0; margin:0; position:relative }
.duo .photo:first-child { flex:1.6 }
.photo img { width:100%; height:100%; display:block; object-fit:cover }
.photo figcaption { position:absolute; right:8px; bottom:6px; max-width:90%; font-size:12px; line-height:1.5; color:#fff; background:rgba(23,34,27,.74); padding:2px 7px; border-radius:2px }
.intro { padding:13px 23px 14px }
.intro h1 { font:750 35px/1.35 "Noto Serif SC","Songti SC","SimSun",Georgia,serif; color:#23382e; letter-spacing:-.035em; margin:0 }
.intro h1 + p { margin-top:6px }
.intro p { font-size:17px; line-height:1.55; margin:0; color:#3b493e }
.mapblock { margin:0 17px }
.maphead { border-top:2px solid var(--accent); padding:8px 3px 5px; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:6px }
.maphead strong { font-size:17px; line-height:1.35; color:var(--accent) }
.keys,.key { display:inline-flex; align-items:center; gap:10px }
.key { gap:3px; font-size:14px; color:#34463c }
.key svg { width:21px; height:15px }
.order { display:flex; flex-wrap:wrap; align-items:center; gap:2px 6px; margin:1px 3px 7px; color:#2f443b; font-size:16px; font-weight:650 }
.order i { font:normal 18px Arial; color:#9e7658 }
.panel { overflow:hidden; outline:1px solid #b8b9a7; outline-offset:-1px; border-radius:4px; background:#efece1 }
.panel>svg { width:100%; height:auto; display:block }
.tiles { filter:saturate(.76) contrast(.96) brightness(1.02) sepia(.06) }
.direct,.straight .real { display:none }
.straight .direct { display:inline }
.map-caption { margin:8px 4px 0; color:#34463b; font-size:15px; line-height:1.55 }
.notes { margin:12px 20px 8px; padding:9px 3px 0; border-top:1px solid var(--rule); display:grid; gap:7px }
.notes p { margin:0; font-size:16px; line-height:1.6 }
.notes b { color:#263e34 }
.credit { margin:9px 23px 0; padding-bottom:12px; font-size:11px; line-height:1.5; color:#59675c }
.render-capture { padding:0 }
.render-capture nav { display:none }
.render-capture .day-sheet { width:680px; margin:0; box-shadow:none }
@media screen and (max-width:680px) {
  body { padding:6px 0 20px } nav { top:0; margin-bottom:6px }
  .issue { padding:8px 13px; font-size:13px } .issue .page-no { font-size:13px }
  .intro { padding:12px 14px } .intro h1 { font-size:28px }
  .mapblock { margin:0 9px } .order,.key,.map-caption { font-size:13px }
  .notes { margin:10px 13px 7px } .hero,.hero.duo { height:170px }
}
@media print {
  @page { margin:8mm }
  html,body { background:white; padding:0; print-color-adjust:exact; -webkit-print-color-adjust:exact }
  nav { display:none } .day-sheet,.day-sheet[hidden] { display:block; box-shadow:none }
  .card { break-after:page } .day-sheet:last-child .card:last-child { break-after:auto }
  .panel,.hero,.notes p { break-inside:avoid }
}
`

function fieldNotes(card) {
  if (card.notes.length) return card.notes.map(n => `<p>${esc(n)}</p>`).join('')
  const notes = card.morning ? [`<p>${esc(card.morning)}</p>`] : []
  for (const p of card.points.slice(card.sharedStart ? 1 : 0)) {
    const lead = [p.time, p.name].filter(Boolean).join('　')
    const detail = [p.rating != null ? '评分 ' + p.rating + '/5' : '', p.budget, p.transport].filter(Boolean).join(' · ')
    notes.push(`<p><b>${esc(lead)}</b>${detail ? '　' + esc(detail) : ''}${p.note ? '　' + esc(p.note) : ''}</p>`)
  }
  return notes.join('')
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

async function cardHtml(card, day, di, ci, count, opts) {
  const [map, allPhotos] = await Promise.all([buildCardMapSvg(card, opts, di + '-' + ci),
    opts.fetchPhotos ? Promise.all(card.photos.map(p => loadPhoto(p, opts))) : []])
  const photos = allPhotos.filter(Boolean), points = card.points
  const hero = photos.map((p, i) => `<figure class="photo" data-photo="${i}"><img alt="${esc(p.caption)}" src="${p.src}" style="object-position:${p.position}">${p.caption ? '<figcaption>' + esc(p.caption) + '</figcaption>' : ''}</figure>`).join('')
  const styles = points.length > 1 ? usedTransportStyles(points) : [], legs = legTransports(points)
  const summary = card.mapSummary || styles.map(s => s.shortLabel + ' ' + legs.filter(l => l.kind === s.kind).length + ' 段').join(' · ') || '站点位置'
  const keys = styles.map(s => `<span class="key" data-kind="${s.kind}"><svg viewBox="0 0 21 15" aria-hidden="true"><path d="M0 7.5h16" stroke="${s.color}" stroke-width="3"${s.dashArray ? ` stroke-dasharray="${s.dashArray}"` : ''}/><path d="M12 2l8 5.5-8 5.5z" fill="${s.arrowColor}"/></svg>${s.shortLabel}</span>`).join('')
  const title = card.title || (ci === 0 ? day.title : '')
  const issue = ['第' + (di + 1) + '天', dateLabel(day.date)].filter(Boolean).join('　')
  const pacing = card.mapCaption || pacingLine(points)
  const notes = fieldNotes(card)
  const credits = [map.tiled ? opts.attribution : '底图：示意网格',
    map.routed ? '道路几何：OSRM 步行路网' : '', map.fallback ? '直线示意' : '',
    points.some(p => /高德/.test(p.note + p.transport)) ? '交通实查：高德' : ''].filter(Boolean)
  const photoCredits = photos.map((p, i) => p.credit ? `<span data-credit="${i}">　/　${esc(p.credit)}</span>` : '').join('')
  return `<article class="card${card.mode === 'line' || !map.routed ? ' straight' : ''}">
    <header class="issue"><span>${esc(issue)}　·　${esc(card.period || card.title || day.title || '行程')}</span><span class="page-no">第 ${ci + 1}/${count} 张</span></header>
    ${hero ? `<div class="hero${photos.length === 2 ? ' duo' : ''}">${hero}</div>` : ''}
    ${title || card.intro ? `<div class="intro">${title ? '<h1>' + esc(title) + '</h1>' : ''}${card.intro ? '<p>' + esc(card.intro) + '</p>' : ''}</div>` : ''}
    <div class="mapblock"><div class="maphead"><strong>${esc(summary)}</strong><span class="keys">${keys}</span></div>
    <div class="order">${points.map(p => '<span>' + esc(stopName(p)) + '</span>').join('<i aria-hidden="true">→</i>')}</div>
    <div class="panel">${map.svg}</div>${pacing ? '<p class="map-caption">' + esc(pacing) + '</p>' : ''}</div>
    ${notes ? '<div class="notes">' + notes + '</div>' : ''}<footer class="credit">${credits.map(esc).join('　/　')}${photoCredits}</footer></article>`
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
    const cards = [...sheets[index].querySelectorAll('.card')]
    for (const button of toggles) {
      button.setAttribute('aria-pressed', cards.every(c => c.classList.contains('straight') === (button.dataset.mode === 'line')))
    }
  }
  select.onchange = () => { showDay(select.selectedIndex); window.scrollTo(0, 0) }
  prev.onclick = () => { showDay(select.selectedIndex - 1); window.scrollTo(0, 0) }
  next.onclick = () => { showDay(select.selectedIndex + 1); window.scrollTo(0, 0) }
  for (const button of toggles) button.onclick = () => {
    sheets[select.selectedIndex].querySelectorAll('.card').forEach(card => card.classList.toggle('straight', button.dataset.mode === 'line'))
    showDay(select.selectedIndex)
  }
  showDay(select.selectedIndex)
}

async function buildHtml(trip, days, opts) {
  const sheets = [], choices = []
  for (const [di, day] of trip.days.entries()) {
    const cards = []
    for (const [ci, card] of days[di].entries()) cards.push(await cardHtml(card, day, di, ci, days[di].length, opts))
    sheets.push(`<section class="day-sheet" data-day="${di + 1}" style="--accent:var(--day${di % 5 + 1})"${di ? ' hidden' : ''}>${cards.join('\n')}</section>`)
    choices.push(`<option value="${di + 1}">第${di + 1}天　${esc(day.title || dateLabel(day.date))}</option>`)
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(trip.title)}</title><style>${css}</style></head>
    <body><nav aria-label="行程导航"><div class="nav-row"><select aria-label="选择行程日期">${choices.join('')}</select><button id="prev">上一天</button><button id="next">下一天</button></div>
    <div class="controls" role="group" aria-label="路线显示"><button data-mode="real">真实道路</button><button data-mode="line">直线箭头</button></div></nav>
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
  const days = trip.days.map(day => editorialCards(day, trip.title))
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
