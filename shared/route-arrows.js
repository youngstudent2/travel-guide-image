// The tip points east before rotation. Both the live map and the export use
// the filled shape so the direction remains visible at phone size.
export const arrowGlyph =
  'M -9 -2.6 H -1.5 V -7.7 L 10 0 L -1.5 7.7 V 2.6 H -9 Z'

function routeSampler(points) {
  const samples = []
  let length = 0
  for (const point of points) {
    const last = samples.at(-1)
    if (last) {
      const step = Math.hypot(point.x - last.x, point.y - last.y)
      if (step < 0.01) continue
      length += step
    }
    samples.push({ x: point.x, y: point.y, length })
  }

  function at(distance) {
    const target = Math.max(0, Math.min(distance, length))
    let low = 1
    let high = samples.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      if (samples[mid].length < target) low = mid + 1
      else high = mid
    }
    const start = samples[low - 1]
    const end = samples[low]
    const fraction = (target - start.length) / (end.length - start.length)
    return {
      x: start.x + (end.x - start.x) * fraction,
      y: start.y + (end.y - start.y) * fraction,
    }
  }
  return { length, at }
}

export function routeArrows(
  paths,
  { labels = [], stops = [], width = Infinity, height = Infinity } = {},
) {
  const placed = []
  const legs = paths.map((path, index) => ({ index, ...routeSampler(path) }))
  // Place short connectors first, as they have fewer clear positions.
  legs.sort((a, b) => a.length - b.length)
  for (const leg of legs) {
    if (leg.length < 5) continue
    const count = Math.min(80, Math.max(1, Math.round(leg.length / 104)))
    const span = leg.length / count
    const scale = Math.min(1, Math.max(0.54, leg.length / 27))
    const radius = 10.6 * scale
    for (let i = 0; i < count; i++) {
      let best
      let bestCost = Infinity
      for (const fraction of [0.5, 0.38, 0.62, 0.26, 0.74, 0.14, 0.86]) {
        const distance = (i + fraction) * span
        const p = leg.at(distance)
        if (p.x < radius || p.y < radius ||
            p.x > width - radius || p.y > height - radius) continue
        const coversLabel = labels.some(box =>
          p.x + radius > box.x && p.x - radius < box.x + box.w &&
          p.y + radius > box.y && p.y - radius < box.y + box.h)
        if (coversLabel) continue
        const nearArrow = placed.some(arrow =>
          Math.hypot(p.x - arrow.x, p.y - arrow.y) < radius + 10 * arrow.scale)
        if (nearArrow) continue

        const from = leg.at(distance - 5 * scale)
        const to = leg.at(distance + 5 * scale)
        const chord = Math.hypot(to.x - from.x, to.y - from.y)
        if (chord < 1) continue
        const nearStop = stops.some(stop =>
          Math.hypot(stop.x - p.x, stop.y - p.y) < radius + 3)
        // Prefer a straight stretch near the center of this interval.
        const cost = (nearStop ? 180 : 0) + Math.abs(fraction - 0.5) * 22 +
          (10 * scale - chord) * 2
        if (cost < bestCost) {
          bestCost = cost
          best = {
            ...p,
            angle: Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI,
            leg: leg.index,
            scale,
          }
        }
      }
      if (best) placed.push(best)
    }
  }
  return placed
}
