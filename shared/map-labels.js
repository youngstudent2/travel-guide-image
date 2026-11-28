// Index the visible strokes once, so testing a label costs the same on a long
// walking route as on a single straight segment. All units are screen pixels.
function routeOccupancy(paths, width, height) {
  if (!paths.length || width <= 0 || height <= 0) return () => 0
  const cell = 4,
    clearance = 7
  const cols = Math.ceil(width / cell),
    rows = Math.ceil(height / cell)
  const stride = cols + 1
  const grid = new Uint32Array(stride * (rows + 1))
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1],
        b = path[i]
      const dx = b.x - a.x,
        dy = b.y - a.y
      const steep = Math.abs(dy) > Math.abs(dx)
      const u = steep ? a.y : a.x,
        v = steep ? a.x : a.y
      const du = steep ? dy : dx,
        dv = steep ? dx : dy
      const across = steep ? rows : cols,
        along = steep ? cols : rows
      const start = Math.max(
        0,
        Math.floor((Math.min(u, u + du) - clearance) / cell),
      )
      const end = Math.min(
        across - 1,
        Math.floor((Math.max(u, u + du) + clearance) / cell),
      )
      for (let j = start; j <= end; j++) {
        const t = du ? Math.max(0, Math.min(1, ((j + 0.5) * cell - u) / du)) : 0
        const center = v + t * dv
        const reach = clearance * Math.SQRT2 + cell
        const lo = Math.max(0, Math.floor((center - reach) / cell))
        const hi = Math.min(along - 1, Math.floor((center + reach) / cell))
        for (let k = lo; k <= hi; k++)
          grid[(1 + (steep ? j : k)) * stride + 1 + (steep ? k : j)] = 1
      }
    }
  }
  for (let y = 1; y <= rows; y++) {
    let sum = 0
    for (let x = 1; x <= cols; x++) {
      const index = y * stride + x
      sum += grid[index]
      grid[index] = grid[index - stride] + sum
    }
  }
  return ({ x, y, w, h }) => {
    const x0 = Math.max(0, Math.floor(x / cell)),
      y0 = Math.max(0, Math.floor(y / cell))
    const x1 = Math.min(cols, Math.ceil((x + w) / cell)),
      y1 = Math.min(rows, Math.ceil((y + h) / cell))
    return (
      grid[y1 * stride + x1] -
      grid[y0 * stride + x1] -
      grid[y1 * stride + x0] +
      grid[y0 * stride + x0]
    )
  }
}

export function layoutMapLabels(points, width, height, margin = 5, paths = []) {
  const coverage = routeOccupancy(paths, width, height)
  const occupied = []
  const intersection = (a, b) =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  const anchors = points.map((p) => ({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 }))
  return points.map((p, index) => {
    const { w, h } = p
    let best,
      lowest = Infinity
    for (const gap of [10, 17, 25, 36, 50, 70, 100, 145]) {
      for (const [dx, dy] of [
        [gap, -h / 2],
        [-w - gap, -h / 2],
        [-w / 2, -h - gap],
        [-w / 2, gap],
        [gap, -h - gap],
        [-w - gap, -h - gap],
        [gap, gap],
        [-w - gap, gap],
      ]) {
        const x = Math.max(margin, Math.min(p.x + dx, width - margin - w))
        const y = Math.max(margin, Math.min(p.y + dy, height - margin - h))
        const rect = { x, y, w, h }
        const ax = Math.max(x, Math.min(p.x, x + w))
        const ay = Math.max(y, Math.min(p.y, y + h))
        const cost =
          coverage(rect) * 10000 +
          occupied.reduce((n, q) => n + intersection(rect, q) * 100, 0) +
          anchors.reduce(
            (n, q, j) => n + intersection(rect, q) * (j === index ? 45 : 30),
            0,
          ) +
          Math.hypot(ax - p.x, ay - p.y) +
          Math.abs(p.x + dx - x) +
          Math.abs(p.y + dy - y)
        if (cost < lowest) {
          lowest = cost
          best = { ...rect, ax, ay }
        }
      }
    }
    occupied.push({ x: best.x - 2, y: best.y - 2, w: w + 4, h: h + 4 })
    return best
  })
}
