// The tip points east before rotation. Clean tapered arrowhead placed once
// right before each leg's arrival stop so multi-stop maps stay calm and legible.
export const arrowGlyph =
  'M -8 -5.8 L 8 0 L -8 5.8 L -4.2 0 Z'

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
    const span = end.length - start.length
    const fraction = span > 0 ? (target - start.length) / span : 0
    return {
      x: start.x + (end.x - start.x) * fraction,
      y: start.y + (end.y - start.y) * fraction,
    }
  }
  return { length, at }
}

export function routeArrows(
  paths,
  { labels = [], stops = [], width = Infinity, height = Infinity, tipOffset = 20 } = {},
) {
  const placed = []
  for (let index = 0; index < paths.length; index++) {
    const leg = routeSampler(paths[index])
    if (leg.length < 14) continue
    const scale = Math.min(1, Math.max(0.62, leg.length / 34))
    const radius = 8.5 * scale
    const ideal = Math.max(leg.length * 0.52, leg.length - tipOffset)
    const candidates = [0, -10, -20, 6, -32]
    let best = null
    let bestCost = Infinity
    for (const delta of candidates) {
      const distance = ideal + delta
      if (distance < 6 || distance > leg.length - 8) continue
      const p = leg.at(distance)
      if (p.x < radius || p.y < radius || p.x > width - radius || p.y > height - radius)
        continue
      const from = leg.at(Math.max(0, distance - 8 * scale))
      const to = leg.at(Math.min(leg.length, distance + 4 * scale))
      const chord = Math.hypot(to.x - from.x, to.y - from.y)
      if (chord < 1) continue
      const coversLabel = labels.some((box) =>
        p.x + radius > box.x && p.x - radius < box.x + box.w &&
        p.y + radius > box.y && p.y - radius < box.y + box.h,
      )
      const nearArrow = placed.some((arrow) =>
        Math.hypot(p.x - arrow.x, p.y - arrow.y) < radius + 8 * arrow.scale,
      )
      const nearStop = stops.some((stop) =>
        Math.hypot(stop.x - p.x, stop.y - p.y) < 11,
      )
      const cost =
        (coversLabel ? 500 : 0) +
        (nearStop ? 260 : 0) +
        (nearArrow ? 180 : 0) +
        Math.abs(delta)
      if (cost < bestCost) {
        bestCost = cost
        best = {
          ...p,
          angle: (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI,
          leg: index,
          scale,
        }
      }
    }
    if (best) placed.push(best)
  }
  return placed
}
