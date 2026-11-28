import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { amapNearbyUrl } from '../shared/amap.js'
import { meters } from '../shared/geo.js'
import { layoutMapLabels } from '../shared/map-labels.js'
import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { legTransports, TRANSPORT_STYLES, transportStyle, usedTransportStyles } from '../shared/transport.js'
import { normalizeTrip } from '../shared/trip-schema.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const defaultOutput = join(root, 'output')
const categories = { hotel: '酒店', sight: '景点', food: '美食', cafe: '咖啡', shop: '购物', transit: '交通', other: '其他' }
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char])
}

function project(points, width, height) {
  const meanLat = points.reduce((sum, p) => sum + p.lat, 0) / points.length
  const lonScale = Math.cos(meanLat * Math.PI / 180)
  // Unwrap each leg so a short crossing of the date line stays short on paper.
  let longitude = points[0].lon
  const coords = points.map((p, i) => {
    if (i) longitude += ((p.lon - points[i - 1].lon + 540) % 360) - 180
    return { x: longitude * lonScale, y: -p.lat }
  })
  const xs = coords.map(p => p.x), ys = coords.map(p => p.y)
  const left = Math.min(...xs), right = Math.max(...xs)
  const top = Math.min(...ys), bottom = Math.max(...ys)
  const scale = Math.min(width * 0.72 / Math.max(1e-9, right - left),
    height * 0.67 / Math.max(1e-9, bottom - top))
  return coords.map(({ x, y }) => ({
    x: width / 2 + (x - (left + right) / 2) * scale,
    y: height / 2 + (y - (top + bottom) / 2) * scale,
  }))
}

const pinText = index => index === 0 ? '起' : String(index)
const stepText = index => index === 0 ? '起点' : `站 ${index}`
const round = number => Number(number.toFixed(2))

function dashAttribute(style, mode) {
  const dash = mode === 'line' ? style.lineDashArray : style.dashArray
  return dash ? ` stroke-dasharray="${dash}"` : ''
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

function placeLegPills(legs, styles, labels, width, height) {
  const pills = []
  const w = 34, h = 18
  legs.forEach(([a, b], index) => {
    const style = styles[index]
    const dx = b.x - a.x, dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (style.kind === 'walk' || length < 70) return

    // Offset perpendicular to the leg so the pill leaves its arrow and dashes visible.
    const nx = dy / length, ny = -dx / length
    const offset = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + 5
    const candidates = []
    for (const fraction of [0.5, 0.4, 0.6]) {
      for (const side of [1, -1]) {
        const x = Math.max(1, Math.min(width - w - 1, a.x + fraction * dx + side * offset * nx - w / 2))
        const y = Math.max(1, Math.min(height - h - 1, a.y + fraction * dy + side * offset * ny - h / 2))
        const box = { x, y, w, h, style }
        if (!labels.some(label => overlaps(box, label))) candidates.push(box)
      }
    }
    const chosen = candidates.find(box => !pills.some(pill => overlaps(box, pill))) ?? candidates[0]
    if (chosen) pills.push(chosen)
  })
  return pills
}

function drawRoute(points, mode, width, height) {
  const stops = project(points, width, height)
  const legs = stops.slice(1).map((end, index) => [stops[index], end])
  const legStyles = legTransports(points)
  const labels = points.map((p, i) => {
    const chars = Array.from(p.name)
    const limit = Math.max(1, Math.min(14, Math.floor((width - 34) / 14)))
    const text = chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : p.name
    return { ...stops[i], text, w: Array.from(text).length * 14 + 14, h: 23 }
  })
  const boxes = layoutMapLabels(labels, width, height, 7, legs)
  // A dense cluster can exhaust all placements. The keyed itinerary below
  // the map retains every full name when a label would cover another label.
  const visible = []
  const captions = boxes.map((box, i) => {
    const { x, y, w, h, ax, ay } = box
    if (visible.some(b => overlaps(box, b))) return ''
    visible.push(box)
    const stop = stops[i]
    return `<g><title>${escapeHtml(points[i].name)}</title>
      <line x1="${round(stop.x)}" y1="${round(stop.y)}" x2="${round(ax)}" y2="${round(ay)}" stroke="#827d67"/>
      <rect x="${round(x)}" y="${round(y)}" width="${w}" height="${h}" rx="3" fill="#fcfaf4" stroke="#d6cbb6"/>
      <text x="${round(x + w / 2)}" y="${round(y + h / 2 + 5)}" font-size="14">${escapeHtml(labels[i].text)}</text></g>`
  })
  const pills = placeLegPills(legs, legStyles, visible, width, height)
  const arrows = routeArrows(legs, { labels: [...visible, ...pills], stops, width, height })
  const marked = new Set(arrows.map(a => a.leg))
  // Even a sub-pin-length connector has a direction. Scale a midpoint
  // glyph to the remaining segment if the shared placement found no room.
  legs.forEach(([a, b], index) => {
    const dx = b.x - a.x, dy = b.y - a.y
    if (!marked.has(index) && (dx || dy)) {
      arrows.push({ leg: index, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
        angle: Math.atan2(dy, dx) * 180 / Math.PI, scale: Math.min(0.65, Math.hypot(dx, dy) / 20) })
    }
  })
  return `<g fill="none" stroke-linejoin="round" stroke-linecap="round">
    <path d="${stops.map((p, i) => `${i ? 'L' : 'M'}${round(p.x)} ${round(p.y)}`).join(' ')}" stroke="#fcfaf4" stroke-width="8"/>
    ${legs.map(([a, b], i) => `<polyline points="${round(a.x)},${round(a.y)} ${round(b.x)},${round(b.y)}" stroke="${legStyles[i].color}" stroke-width="${legStyles[i].weight}"${dashAttribute(legStyles[i], mode)}/>`).join('')}</g>
    <g stroke="#fcfaf4" stroke-width="1">${arrows.map(a =>
      `<path d="${arrowGlyph}" fill="${legStyles[a.leg].arrowColor}" transform="translate(${round(a.x)} ${round(a.y)}) rotate(${round(a.angle)}) scale(${round(a.scale)})"/>`).join('')}</g>
    ${pills.map(({ x, y, w, h, style }) => `<g class="leg-pill" transform="translate(${round(x)} ${round(y)})">
      <rect width="${w}" height="${h}" rx="9" fill="${style.pillBg}" stroke="${style.pillBorder}"/>
      <text x="${w / 2}" y="13" font-size="11" font-weight="bold" fill="${style.pillText}">${style.shortLabel}</text></g>`).join('')}
    ${captions.join('')}
    ${stops.map((p, i) => `<g class="pin" transform="translate(${round(p.x)} ${round(p.y)})"><title>${stepText(i)} · ${escapeHtml(points[i].name)}</title>
      <circle r="10" fill="${i ? '#10664e' : '#a84b2a'}" stroke="#fcfaf4" stroke-width="2"/>
      <text y="4" font-size="11" fill="#fff" font-weight="bold">${pinText(i)}</text></g>`).join('')}`
}

export function renderDayRouteSvg(day, { width = 640, height = 340 } = {}) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('Expected positive map dimensions')
  const grid = []
  for (let x = 16; x < width; x += 32) grid.push(`M${x} 0v${height}`)
  for (let y = 16; y < height; y += 32) grid.push(`M0 ${y}h${width}`)
  return `<svg class="route-map" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="当日行程路线示意图" text-anchor="middle" fill="#182721">
    <rect width="100%" height="100%" fill="#efece1"/><path d="${grid.join(' ')}" fill="none" stroke="#d6cbb6" stroke-opacity=".65"/>
    <g transform="translate(${width - 23} 23)" fill="#546350"><text y="-3" font-size="11">N</text><path d="M0 0l-5 16 5-4 5 4z"/></g>
    ${day.points.length ? drawRoute(day.points, day.mode, width, height) : `<text x="50%" y="50%" fill="#596b61">当日尚未安排站点</text>`}
  </svg>`
}

function dateLabel(value) {
  if (!value) return '日期待定'
  const date = new Date(value + 'T00:00:00Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return value
  return value + ' 周' + '日一二三四五六'[date.getUTCDay()]
}

const distance = length => length < 1000 ? `${Math.round(length)} m` : `${(length / 1000).toFixed(1)} km`

function renderStop(point, index, legDistance) {
  const style = transportStyle(point.transport)
  return `<li class="stop${point.highlight ? ' highlight' : ''}">
    <div class="stop-meta"><span>${stepText(index)}</span>${point.time ? `<b>${escapeHtml(point.time)}</b>` : ''}
      <span class="category">${categories[point.category]}</span></div>
    <h4>${escapeHtml(point.name)}</h4>
    ${point.transport.trim() ? `<span class="stop-transport" data-transport="${style.kind}">${escapeHtml(point.transport)}</span>` : ''}
    ${point.address ? `<p class="address">${escapeHtml(point.address)}</p>` : ''}
    ${point.note ? `<p class="note">${escapeHtml(point.note)}</p>` : ''}
    ${point.budget ? `<span class="budget">${escapeHtml(point.budget)}</span>` : ''}
    <div class="stop-foot">${index ? `<span>距上一站 · 直线 ${distance(legDistance)}</span>` : ''}
      <a href="${escapeHtml(amapNearbyUrl(point, point.name))}" target="_blank" rel="noopener noreferrer">在高德地图查看<span aria-hidden="true"> ↗</span></a></div>
  </li>`
}

function renderDay(day, index) {
  const n = index + 1
  const legs = day.points.map((p, i) => i ? meters(day.points[i - 1], p) : 0)
  const total = distance(legs.reduce((sum, leg) => sum + leg, 0))
  const headline = day.title || day.points[0]?.name || `第 ${n} 天行程`
  const styles = usedTransportStyles(day.points)
  const legStyles = legTransports(day.points)
  const breakdown = styles.length > 1 ? styles.map(style =>
    `${style.shortLabel} ${legStyles.filter(leg => leg.kind === style.kind).length} 段`).join(' · ') : ''
  const modeLabel = day.mode === 'line' ? '直线串联' : breakdown || `${styles[0].shortLabel}路线`
  return `<article class="day-card" data-day="${n}" data-accent="${index % 5 + 1}" aria-labelledby="headline-${n}">
    <header class="day-head"><div class="issue"><strong>第 ${n} 天</strong><span>${escapeHtml(dateLabel(day.date))}</span>
      <span class="mode">${modeLabel}</span>${day.mode === 'line' && breakdown ? `<span>${breakdown}</span>` : ''}<span>${day.points.length} 站</span><span>直线 ${total}</span></div>
      <h2 id="headline-${n}">${escapeHtml(headline)}</h2>${day.subtitle ? `<p>${escapeHtml(day.subtitle)}</p>` : ''}</header>
    <div class="day-body"><div class="map-column">
      <figure><figcaption><h3>路线图</h3><span>站间直线示意</span></figcaption>
        ${renderDayRouteSvg(day, { width: 420, height: 280 })}
        ${legStyles.length ? `<ul class="map-legend" aria-label="交通方式图例">${styles.map(style =>
          `<li><svg width="42" height="12" viewBox="0 0 42 12" aria-hidden="true"><path d="M3 6h36" fill="none" stroke="${style.color}" stroke-width="${style.weight}" stroke-linecap="round"${dashAttribute(style, day.mode)}/></svg>${style.label}</li>`).join('')}</ul>` : ''}
        ${day.points.length ? `<ol class="crumbs" aria-label="经停顺序">${day.points.map((p, i) =>
          `<li><b>${stepText(i)}</b> ${escapeHtml(p.name)}</li>`).join('')}</ol>` : ''}
      </figure>
      ${day.morningTitle || day.morningNote ? `<aside class="morning"><h3>${escapeHtml(day.morningTitle || '晨间提示')}</h3>
        ${day.morningNote ? `<p>${escapeHtml(day.morningNote)}</p>` : ''}</aside>` : ''}
    </div><section class="timeline"><h3>行程手记</h3>${day.points.length ?
      `<ol class="stops">${day.points.map((p, i) => renderStop(p, i, legs[i])).join('')}</ol>` : '<p>当天行程待安排。</p>'}
    </section></div></article>`
}

const styles = `
:root {
  color-scheme: light;
  --paper: #fcf8ed; --surface: #fcfaf4; --desk: #e8e3d6; --ink: #182721;
  --green: #10664e; --terracotta: #a84b2a; --ochre: #945222; --muted: #596b61;
  --rule: #d6cbb6; --serif: 'Noto Serif SC','Songti SC','STSong','SimSun',Georgia,serif;
  font-family: 'Noto Sans SC','PingFang SC','Hiragino Sans GB','Microsoft YaHei UI',system-ui,sans-serif;
  font-variant-numeric: tabular-nums; color: var(--ink); background: var(--desk);
}
* { box-sizing: border-box }
body { margin: 0; overflow-wrap: anywhere; line-height: 1.6 }
h1,h2,h3,h4,p,figure,ol { margin: 0 }
h1,h2,h3,h4 { font-family: var(--serif); text-wrap: pretty }
a { color: var(--green); text-underline-offset: .24em }
::selection { background: #d9ebe3; color: #133429 }
:focus-visible { outline: 3px solid #c98232; outline-offset: 2px }
.topbar { position: sticky; z-index: 2; top: 0; background: var(--surface); border-bottom: 1px solid var(--rule) }
.nav-inner,main { max-width: 1220px; margin: auto; padding-inline: clamp(14px,4vw,54px) }
.nav-inner,.identity,.controls,.issue,.stop-meta,.stop-foot,figcaption { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px }
.nav-inner { min-height: 64px; padding-block: 10px; justify-content: space-between }
.identity { flex: 1 1 240px; min-width: 0; gap: 4px 10px }
.identity h1 { font-size: 1.12rem; line-height: 1.35 }
.chip,.budget,.category,.mode { border-radius: 3px; padding: 2px 8px; font-size: .76rem }
.chip { color: var(--green); background: #e5ebe1 }
.controls { gap: 6px }
button,select,.map-link { font: inherit; font-size: .85rem; border: 1px solid #c5bda9; background: var(--surface); color: var(--ink);
  padding: 7px 10px; border-radius: 4px; max-width: 100%; cursor: pointer }
button:hover, select:hover, .map-link:hover { background: #f3efe4 }
button:disabled { color: #73766f; background: #f5f2e9; border-color: #ddd8cb; cursor: default }
.map-link { color: var(--green); text-decoration: none }
button.print { border-color: var(--green); color: var(--surface); background: var(--green) }
button.print:hover { background: #0a4f3b }
main { padding-block: clamp(16px,3vw,40px) }
.summary { color: #35483f; max-width: 72ch; margin-bottom: 18px; font-family: var(--serif); font-size: 1.05rem }
.print-title { display: none }
.day-card,.directory { background: var(--paper); border: 1px solid #c5bda9; box-shadow: 0 4px 14px #18272112 }
.day-card { --accent: #93462d; margin-bottom: 24px; border-top: 5px solid var(--accent) }
.day-card[data-accent="2"] { --accent: #626036 }
.day-card[data-accent="3"] { --accent: #9d4d29 }
.day-card[data-accent="4"] { --accent: #226464 }
.day-card[data-accent="5"] { --accent: #69485b }
.day-head,.day-body { padding: clamp(18px,3.5vw,44px) }
.day-head { padding-bottom: 0 }
.issue { font-size: .83rem; color: var(--muted); border-bottom: 1px solid var(--rule); padding-bottom: 10px }
.issue strong { background: var(--accent); color: white; padding: 2px 10px; letter-spacing: .08em }
.mode { padding: 0 7px; border: 1px solid #c5bda9 }
.day-head h2,.directory h1 { font-size: clamp(2rem,4.7vw,4rem); line-height: 1.2; margin: .36em 0 .16em; letter-spacing: -.025em }
.day-head p { font-family: var(--serif); color: #405348; font-size: clamp(1rem,1.8vw,1.25rem) }
.day-body { display: grid; grid-template-columns: minmax(0,1.15fr) minmax(0,1fr); gap: clamp(18px,3vw,38px); padding-top: 24px }
.map-column,.timeline,.stops,.stop { min-width: 0 }
h3 { font-size: 1.16rem }
figcaption,.timeline > h3 { border-top: 2px solid var(--ink); padding: 9px 0 }
figcaption { justify-content: space-between }
figcaption span,.stop-meta,.stop-foot { font-size: .8rem; color: var(--muted) }
.route-map { display: block; width: 100%; height: auto; border: 1px solid #c5bda9 }
.map-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; padding: 7px 0; list-style: none;
  border-bottom: 1px solid var(--rule); font-size: .8rem }
.map-legend li { display: flex; align-items: center; gap: 5px }
.crumbs,.stops { padding: 0; list-style: none }
.crumbs { display: flex; flex-wrap: wrap; gap: 3px 6px; padding: 11px 0; border-bottom: 1px solid var(--rule); font-size: .8rem }
.crumbs li:not(:last-child)::after { content: ' →'; color: var(--muted) }
.crumbs b { color: var(--green) }
.morning { margin-top: 20px; border-left: 3px solid var(--ochre); padding: 10px 16px; background: #f1e8d5 }
.morning h3 { color: #74411f }
.morning p,.note { margin-top: .35rem; white-space: pre-line }
.stops { display: grid; gap: 10px }
.stop { border: 1px solid var(--rule); border-left: 3px solid var(--accent); padding: 14px 18px; background: var(--surface) }
.stop-meta { gap: 4px 10px }
.stop-meta b { color: inherit; font-size: .9rem }
.category { margin-left: auto; background: #ede9db; color: #435549 }
.stop h4 { font-size: 1.5rem; line-height: 1.36; margin: 5px 0 }
.address { color: var(--muted); font-size: .88rem }
${Object.values(TRANSPORT_STYLES).map(style => `.stop-transport[data-transport="${style.kind}"] {
  --pill-bg: ${style.pillBg}; --pill-text: ${style.pillText}; --pill-border: ${style.pillBorder} }`).join('\n')}
.stop-transport { display: inline-block; max-width: 100%; margin: 2px 0 6px; padding: 3px 10px; border-radius: 1em;
  background: var(--pill-bg); color: var(--pill-text); border: 1px solid var(--pill-border); font-size: .85rem; font-weight: 600 }
.budget { display: inline-block; max-width: 100%; margin-top: 8px; border: 1px solid currentColor; color: var(--ochre) }
.stop-foot { justify-content: space-between; margin-top: 10px; border-top: 1px solid var(--rule); padding-top: 7px; gap: 2px 10px }
.stop-foot a { margin-left: auto }
.highlight { background: #143d32; color: #fcfaf4; border-color: #143d32; border-left-color: #df9e59 }
.highlight .category { background: #284e41; color: #fcfaf4 }
.highlight .stop-transport { background: #fff; border-inline-start: 4px solid var(--pill-border) }
.highlight .stop-meta,.highlight .address,.highlight .stop-foot { color: #d3dfd4 }
.highlight a,.highlight .budget { color: #df9e59 }
.highlight .stop-foot { border-color: #547367 }
footer { text-align: right; color: var(--muted); font-size: .8rem }
.directory { padding: clamp(20px,5vw,60px); border-top: 5px solid var(--green) }
.directory ol { margin-top: 24px; padding-left: 2em }
.directory li { padding: 14px 0; border-top: 1px solid var(--rule) }
.directory a { font-family: var(--serif); font-size: 1.35rem; font-weight: 700 }
.directory small { display: block; color: var(--muted) }
@media (max-width: 760px) {
  .day-body { grid-template-columns: minmax(0,1fr) }
  .nav-inner { gap: 6px }
  .identity { flex-basis: 100% }
  .identity .map-link { margin-left: auto }
  .identity h1,.chip { max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
  .controls { gap: 4px; width: 100% }
  button,select,.map-link { padding: 6px; font-size: .79rem; min-height: 36px }
  .map-link { display: inline-flex; align-items: center }
  .map-link[hidden] { display: none }
  .issue { gap: 5px 9px }
  .stop { padding: 12px 14px }
}
@page { margin: 13mm }
@media print {
  :root,body { background: white; color: #182721; font-size: 10pt }
  .topbar,footer,.stop-foot a { display: none }
  .print-title { display: block; font-size: 14pt }
  main { max-width: none; padding: 0 }
  .summary { margin-bottom: 8pt }
  .day-card,.day-card[hidden] { display: block !important; box-shadow: none; margin: 0; border-width: 2pt 0 0; break-after: page }
  .day-card:last-of-type { break-after: auto }
  .day-head,.day-body { padding: 8pt 0 }
  .day-head h2 { font-size: 25pt }
  .day-body { display: block }
  .stops { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); align-items: start; gap: 4pt 8pt }
  .map-column:has(.morning) { display: grid; grid-template-columns: minmax(0,3fr) minmax(0,2fr); align-items: start; gap: 12pt }
  .route-map { width: 100%; max-height: 55mm }
  .morning,.stop { margin: 5pt 0; break-inside: avoid }
  .stop { padding: 5pt 9pt }
  .timeline { margin-top: 9pt }
  h2,h3,figcaption { break-after: avoid }
  * { print-color-adjust: exact; -webkit-print-color-adjust: exact }
}
`

// This function is embedded verbatim. Keep it independent of build-time data.
function navigateAlbum() {
  const select = document.querySelector('select')
  const cards = Array.from(document.querySelectorAll('.day-card'))
  const previous = document.getElementById('previous')
  const next = document.getElementById('next')
  function showDay() {
    const hash = location.hash.slice(1)
    const value = Array.from(select.options).some(option => option.value === hash) ? hash : select.dataset.initial
    select.value = value
    cards.forEach(card => { card.hidden = value !== 'all' && value !== 'day-' + card.dataset.day })
    previous.disabled = select.selectedIndex <= 1
    next.disabled = select.selectedIndex === cards.length
  }
  function go(value) {
    location.hash = value
    showDay()
    window.scrollTo(0, 0)
  }
  select.addEventListener('change', () => go(select.value))
  previous.addEventListener('click', () => go(select.options[select.selectedIndex - 1].value))
  next.addEventListener('click', () => go(select.options[select.selectedIndex + 1].value))
  window.addEventListener('hashchange', showDay)
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        event.target.isContentEditable || event.target.closest?.('input, textarea, select, button')) return
    const button = event.key === 'ArrowLeft' ? previous : event.key === 'ArrowRight' ? next : null
    if (button && !button.disabled) {
      event.preventDefault()
      button.click()
    }
  })
  document.querySelector('.print').addEventListener('click', () => window.print())
  document.querySelector('.map-link').hidden = !['http:', 'https:'].includes(location.protocol)
  showDay()
}

function documentHtml(title, body) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${styles}</style></head><body>${body}</body></html>`
}

function renderAlbum(trip, generatedAt) {
  const initial = trip.days.findIndex(day => day.id === trip.active) + 1
  const title = escapeHtml(trip.title)
  const stamp = generatedAt instanceof Date ? generatedAt.toISOString() : generatedAt
  return documentHtml(trip.title, `<nav class="topbar" aria-label="图册导航"><div class="nav-inner">
    <div class="identity"><h1>${title}</h1>${trip.destination ? `<span class="chip">${escapeHtml(trip.destination)}</span>` : ''}
      <a class="map-link" href="/?trip=${escapeHtml(encodeURIComponent(trip.id))}" hidden>返回互动地图</a></div>
    <div class="controls"><select aria-label="选择行程日期" data-initial="day-${initial}"><option value="all">全部天数</option>
      ${trip.days.map((_, i) => `<option value="day-${i + 1}">第 ${i + 1} 天</option>`).join('')}</select>
      <button id="previous">← 上一天</button><button id="next">下一天 →</button><button class="print">打印 / 存为 PDF</button></div></div></nav>
    <main><h1 class="print-title">${title}</h1>${trip.summary ? `<p class="summary">${escapeHtml(trip.summary)}</p>` : ''}
      ${trip.days.map(renderDay).join('\n')}
      ${stamp ? `<footer>制册日期 · ${escapeHtml(stamp)}</footer>` : ''}</main>
    <script>${navigateAlbum.toString()}\nnavigateAlbum()</script>`)
}

export function buildAlbumHtml(trip, { generatedAt } = {}) {
  return renderAlbum(normalizeTrip(trip), generatedAt)
}

function readTrip(path) {
  return normalizeTrip(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')))
}

function writeHtml(path, html) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, html, 'utf8')
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function writeAlbum(trip, directory) {
  const outputPath = resolve(directory, trip.id, 'index.html')
  writeHtml(outputPath, renderAlbum(trip))
  return { tripId: trip.id, outputPath }
}

export function buildAlbumFromFile(inputPath, outDir = defaultOutput) {
  return writeAlbum(readTrip(inputPath), outDir)
}

export function buildAllAlbums({ tripsDir = join(root, 'trips'), outputDir = defaultOutput } = {}) {
  let entries = []
  try {
    entries = readdirSync(tripsDir, { withFileTypes: true })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const albums = [], listings = [], ids = new Set()
  for (const name of entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
    const path = join(tripsDir, name, 'trip.json')
    let trip
    try {
      trip = readTrip(path)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      if (error.code) throw error
      console.warn(`Skipping ${path}: ${error.message}`)
      continue
    }
    if (ids.has(trip.id)) {
      console.warn(`Skipping ${path}: duplicate trip ID "${trip.id}"`)
      continue
    }
    albums.push(writeAlbum(trip, outputDir))
    ids.add(trip.id)
    listings.push(`<li><a href="./${escapeHtml(trip.id)}/index.html">${escapeHtml(trip.title)}</a>
      <small>${trip.destination ? escapeHtml(trip.destination) + ' · ' : ''}${trip.days.length} 天</small></li>`)
  }
  const indexPath = resolve(outputDir, 'index.html')
  writeHtml(indexPath, documentHtml('行旅图册目录', `<main><section class="directory"><h1>行旅图册</h1>
    ${listings.length ? `<ol>${listings.join('')}</ol>` : '<p>暂无行程图册。</p>'}</section></main>`))
  return { albums, indexPath }
}

const usage = 'Usage: node scripts/build-album.js [<trip.json> | --all] [--out <outputDir>]\nAlbums are written to <outputDir>/<trip.id>/index.html. With no input, build all trips and their directory.'

function cli(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return console.log(usage)
  let input, outputDir
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--out' && outputDir === undefined && args[i + 1] && !args[i + 1].startsWith('-')) outputDir = args[++i]
    else if (input === undefined && (arg === '--all' || !arg.startsWith('-'))) input = arg
    else throw new Error(usage)
  }
  if (input && input !== '--all') {
    console.log(buildAlbumFromFile(input, outputDir).outputPath)
  } else {
    const { albums, indexPath } = buildAllAlbums({ outputDir })
    console.log(albums.length ? `Built ${albums.length} album(s). ${indexPath}` : `No valid trips found in trips/*/trip.json. ${indexPath}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    cli(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
