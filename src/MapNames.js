import L from 'leaflet'
import { layoutMapLabels } from '../shared/map-labels.js'

export function distinctMapPoints(entries) {
  // A return to the same hotel keeps a single label at its map position.
  const unique = new Map()
  for (const entry of entries) {
    const { point } = entry
    const name = point.name
    const key = [point.lon.toFixed(5), point.lat.toFixed(5)].join('|')
    if (!unique.has(key) || entry.selected) unique.set(key, { ...entry, name })
  }
  return [...unique.values()]
}

export function mixedLegCounts(styles) {
  if (styles.every(style => style.kind === 'walk')) return ''
  const counts = new Map()
  for (const style of styles) counts.set(style, (counts.get(style) || 0) + 1)
  return [...counts].map(([style, count]) => `${style.shortLabel} ${count} 段`).join(' · ')
}

// Reserve the numbered badges in the same occupancy grid as the route strokes.
export function stopLabelBoxes(stops, width, height, paths, controls = []) {
  const badges = stops.map(({ x, y }) => [{ x: x - 6, y }, { x: x + 6, y }])
  // Fill the footprint of floating controls in the label solver's stroke grid.
  const obstacles = [...paths, ...badges]
  for (const { x, y, w, h } of controls) {
    for (let row = y; row < y + h; row += 8)
      obstacles.push([{ x, y: row }, { x: x + w, y: row }])
  }
  return layoutMapLabels(stops, width, height, 5, obstacles)
}

export function transportPills(paths, styles, labels, stops, width, height, minLength) {
  const occupied = [...labels, ...stops.map(p => ({ x: p.x - 15, y: p.y - 15, w: 30, h: 30 }))]
  const pills = []
  for (const [i, path] of paths.entries()) {
    const style = styles[i]
    if (!style || style.kind === 'walk') continue
    const lengths = path.slice(1).map((p, j) => Math.hypot(p.x - path[j].x, p.y - path[j].y))
    const length = lengths.reduce((sum, n) => sum + n, 0)
    if (length < minLength) continue
    let remaining = length / 2
    for (const [j, step] of lengths.entries()) {
      if (remaining > step) {
        remaining -= step
        continue
      }
      const t = remaining / step
      const x = path[j].x + (path[j + 1].x - path[j].x) * t - 19
      const y = path[j].y + (path[j + 1].y - path[j].y) * t - 10
      const w = 38, h = 20
      if (x >= 0 && y >= 0 && x + w <= width && y + h <= height &&
          !occupied.some(b => x < b.x + b.w + 2 && x + w + 2 > b.x &&
                              y < b.y + b.h + 2 && y + h + 2 > b.y)) {
        const pill = { x, y, w, h, style }
        pills.push(pill)
        occupied.push(pill)
      }
      break
    }
  }
  return pills
}

export function drawMapNames(map, group, entries, legs) {
  group.clearLayers()
  const size = map.getSize()
  const canvas = document.createElement('canvas').getContext('2d')
  canvas.font = '600 12px "Microsoft YaHei", sans-serif'
  const visible = distinctMapPoints(entries)
    .map((entry) => {
      const p = map.latLngToContainerPoint([entry.point.lat, entry.point.lon])
      const textWidth = canvas.measureText(entry.name).width
      const width = Math.min(
        Math.max(64, size.x * 0.4),
        216,
        Math.ceil(textWidth) + 8,
      )
      const height =
        4 + 16 * Math.max(1, Math.ceil(textWidth / Math.max(1, width - 8)))
      return { ...entry, x: p.x, y: p.y, w: width, h: height }
    })
    .filter((p) => p.x >= 0 && p.y >= 0 && p.x <= size.x && p.y <= size.y)
  const paths = legs.map((leg) =>
    leg.path.map(([lon, lat]) => map.latLngToContainerPoint([lat, lon])),
  )
  const container = map.getContainer()
  const origin = container.getBoundingClientRect()
  const controls = [...container.parentElement.querySelectorAll('.floating')].map(el => {
    const rect = el.getBoundingClientRect()
    return { x: rect.left - origin.left, y: rect.top - origin.top, w: rect.width, h: rect.height }
  })
  const positions = stopLabelBoxes(visible, size.x, size.y, paths, controls)
  for (const [i, p] of visible.entries()) {
    const b = positions[i]
    const at = (x, y) => map.containerPointToLatLng([x, y])
    L.polyline([at(p.x, p.y), at(b.ax, b.ay)], {
      weight: 0.9,
      opacity: 0.7,
      color: p.color,
      interactive: false,
    })
      .addTo(group)
      .bringToBack()
    const label = document.createElement('span')
    label.textContent = p.name
    label.style.color = p.color
    L.marker(at(b.x, b.y), {
      icon: L.divIcon({
        className: 'map-name',
        html: label,
        iconAnchor: [0, 0],
        iconSize: [p.w, p.h],
      }),
      title: p.name,
      keyboard: false,
      zIndexOffset: 1550,
    })
      .on('click', p.click)
      .addTo(group)
  }
  return { paths, labels: [...positions, ...controls], stops: visible }
}
