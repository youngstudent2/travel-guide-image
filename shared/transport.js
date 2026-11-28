// Single source of truth for leg transport semantics across the live map,
// sidebar timeline, 3400px PNG posters, offline albums, and daily long images.
// All route strokes are solid continuous lines (no dashed lines) differentiated
// cleanly by color, terminal arrowhead tint, and concise on-line pills.

export const TRANSPORT_KINDS = Object.freeze(['walk', 'taxi', 'transit'])

export const TRANSPORT_STYLES = Object.freeze({
  walk: Object.freeze({
    kind: 'walk',
    label: '步行',
    shortLabel: '步行',
    color: '#10664e',
    arrowColor: '#0b5842',
    pillBg: '#e7f2ed',
    pillBorder: '#bdd8cc',
    pillText: '#0d4f3c',
    dashArray: null,
    canvasDash: [],
    lineDashArray: null,
    lineCanvasDash: [],
    weight: 4.2,
  }),
  taxi: Object.freeze({
    kind: 'taxi',
    label: '打车 / 驾车',
    shortLabel: '打车',
    color: '#c05621',
    arrowColor: '#9c4215',
    pillBg: '#fbefe7',
    pillBorder: '#e5bfa6',
    pillText: '#8f3a11',
    dashArray: null,
    canvasDash: [],
    lineDashArray: null,
    lineCanvasDash: [],
    weight: 4.2,
  }),
  transit: Object.freeze({
    kind: 'transit',
    label: '公交 / 轨道',
    shortLabel: '公交',
    color: '#24568a',
    arrowColor: '#1b436d',
    pillBg: '#eaf1f9',
    pillBorder: '#b8cee6',
    pillText: '#1a426b',
    dashArray: null,
    canvasDash: [],
    lineDashArray: null,
    lineCanvasDash: [],
    weight: 4.2,
  }),
})

const TAXI_RE = /打车|网约车|出租|驾车|自驾|开车|包车|接机|送机|拼车|taxi|drive|car/i
const TRANSIT_RE = /公交|地铁|轻轨|电车|巴士|专线|大巴|高铁|动车|火车|轮渡|渡轮|水上|缆车|索道|轨交|metro|subway|bus|train|ferry/i
const WALK_PRIMARY_RE = /^\s*(?:建议)?(?:园内|沿堤|过江)?步行/

export function classifyTransport(transport = '') {
  const text = String(transport || '').trim()
  if (!text) return 'walk'
  // If the primary recommendation explicitly starts with walking (e.g.
  // "建议步行过江 · 1.76 公里（也可打车）"), keep the primary mode as walk.
  if (WALK_PRIMARY_RE.test(text)) return 'walk'
  if (TRANSIT_RE.test(text)) return 'transit'
  if (TAXI_RE.test(text)) return 'taxi'
  return 'walk'
}

export function transportStyle(transport = '') {
  const kind = Object.hasOwn(TRANSPORT_STYLES, transport)
    ? transport
    : classifyTransport(transport)
  return TRANSPORT_STYLES[kind]
}

export function legTransports(points = []) {
  return points.slice(1).map((point) => transportStyle(point?.transport))
}

export function usedTransportStyles(points = []) {
  const seen = new Set()
  const styles = []
  for (const style of legTransports(points)) {
    if (seen.has(style.kind)) continue
    seen.add(style.kind)
    styles.push(style)
  }
  return styles.length ? styles : [TRANSPORT_STYLES.walk]
}
