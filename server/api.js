import { coordinate } from '../shared/geo.js'
import { VALID_MODES, normalizeMode } from '../shared/trip-schema.js'
import { AmapError, configuredAmapKey } from './amap.js'
import { loadEnv, readEnvValue } from './env.js'
import { searchPlaces, nearbyPlaces, planRoute, getWeather, NEARBY_CATEGORIES } from './services.js'
import { listTrips, getTrip, saveTrip, deleteTrip } from './trips.js'

// Keep startup reads isolated so readEnvValue can pick up edits on disk.
loadEnv({ targetEnv: {} })

function invalid(message, details) {
  throw Object.assign(new Error(message), { status: 400, details })
}

function point(pair) {
  if (pair.length !== 2 || pair.some(v => !v?.trim()) || !coordinate(...pair.map(Number)))
    invalid('请提供有效的经纬度。')
  return { lon: Number(pair[0]), lat: Number(pair[1]) }
}

function cityParam(p, required = false) {
  const city = p.get('city')?.trim()
  if ((required && !city) || city?.length > 80) invalid('请输入城市名称（最多 80 字）。')
  return city
}

async function readJson(req) {
  const limit = 1024 * 1024
  function tooLarge() {
    req.resume()
    throw Object.assign(new Error('行程 JSON 超过 1 MB。'), { status: 413 })
  }
  if (Number(req.headers['content-length']) > limit) tooLarge()
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) tooLarge()
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
    invalid('请求内容不是有效的 JSON。', ['请检查 JSON 格式。'])
  }
}

export async function mapApi(req, res, next, options = {}) {
  if (!req.url?.startsWith('/api/')) return next?.()
  function respond(status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    res.end(JSON.stringify(body))
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return respond(403, { error: '请从本机行程页面打开。' })
  try {
    const url = new URL(req.url, 'http://localhost')
    const p = url.searchParams
    const match = /^\/api\/trips\/([^/]+)$/.exec(url.pathname)
    if (match) {
      let id
      try { id = decodeURIComponent(match[1]) } catch { invalid('行程 ID 格式无效。') }
      if (req.method === 'GET') {
        const trip = await getTrip(id, options)
        return trip ? respond(200, { trip }) : respond(404, { error: '行程不存在。' })
      }
      if (req.method === 'PUT') {
        const { trip, filePath } = await saveTrip(await readJson(req), { ...options, tripId: id })
        return respond(200, { trip, path: filePath })
      }
      if (req.method === 'DELETE') return respond(200, await deleteTrip(id, options))
    }
    if (req.method !== 'GET') return respond(405, { error: '请求方式不受支持。' })
    switch (url.pathname) {
      case '/api/config':
        return respond(200, {
          amapConfigured: Boolean(configuredAmapKey()),
          tileUrl: readEnvValue('TILE_URL') || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
          tileAttribution: readEnvValue('TILE_ATTRIBUTION') || '© OpenStreetMap contributors',
        })
      case '/api/search': {
        const q = p.get('q')?.trim(), provider = p.get('provider') ?? 'auto'
        if (!q || q.length > 160) invalid('请输入地点名或地址（最多 160 字）。')
        if (!['auto', 'amap', 'osm'].includes(provider)) invalid('请选择有效的地点来源。')
        const center = p.has('lon') || p.has('lat') ? point([p.get('lon'), p.get('lat')]) : undefined
        return respond(200, await searchPlaces(q, { center, city: cityParam(p), provider }))
      }
      case '/api/route': {
        const parts = (p.get('coords') || '').split(';')
        if (parts.length < 2 || parts.length > 80) invalid('路线支持 2 至 80 个有效点位。')
        const points = parts.map(pair => point(pair.split(',')))
        const mode = normalizeMode(p.get('mode') ?? undefined)
        if (!VALID_MODES.includes(mode)) invalid('请选择有效的路线模式。')
        return respond(200, await planRoute(points, { mode, city: cityParam(p) }))
      }
      case '/api/nearby': {
        const center = point([p.get('lon'), p.get('lat')])
        const category = p.get('category') ?? '美食', keyword = (p.get('keyword') || '').trim()
        if (!NEARBY_CATEGORIES.includes(category) || keyword.length > 60) invalid('请检查周边类型或关键词（最多 60 字）。')
        const raw = p.get('radius') ?? '1500', radius = Number(raw)
        if (!raw.trim() || !Number.isFinite(radius)) invalid('请输入有效的周边半径。')
        return respond(200, await nearbyPlaces(center, { category, keyword, radius }))
      }
      case '/api/weather':
        return respond(200, await getWeather(cityParam(p, true)))
      case '/api/trips':
        return respond(200, { trips: await listTrips(options) })
      default:
        return respond(404, { error: '接口不存在。' })
    }
  } catch (error) {
    if (error instanceof AmapError) return respond(error.status, { error: error.message, code: error.code })
    if (error.status) return respond(error.status, { error: error.message, details: error.details })
    return respond(502, { error: '无法读取行程或地图服务暂时无法响应。' })
  }
}
