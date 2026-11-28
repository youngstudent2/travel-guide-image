import L from 'leaflet'
import { layoutMapLabels } from '../shared/map-labels.js'

export function distinctMapPoints(entries) {
  // A return to the same hotel keeps a single label at its map position.
  const unique = new Map()
  for (const entry of entries) {
    const { point } = entry
    const name = point.name.replace(/ · (返回酒店|13:30 送机集合)$/, '')
    const key = [name, point.lon, point.lat].join('|')
    if (!unique.has(key)) unique.set(key, { ...entry, name })
  }
  return [...unique.values()]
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
  const positions = layoutMapLabels(visible, size.x, size.y, 5, paths)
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
  return { paths, labels: positions, stops: visible }
}
