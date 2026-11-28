import { setTimeout as delay } from 'node:timers/promises'
import { amapNearbyUrl } from '../shared/amap.js'
import { coordinate, meters, orderedCoords } from '../shared/geo.js'
import { normalizeMode, ROUTE_MODES, VALID_MODES } from '../shared/trip-schema.js'
import { AmapError, amapNearby, amapRoute, amapSearchPlaces, amapWeather, configuredAmapKey } from './amap.js'
import { readEnvValue } from './env.js'

export const NEARBY_CATEGORIES = Object.freeze(['美食', '咖啡', '购物', '景点', '茶馆', '酒店', '自定义'])
const amapSource = '高德地图 MCP', osmSource = 'OpenStreetMap'
const cache = new Map(), pending = new Map(), nextTime = new Map()

async function serviceJson(provider, url, ttl = 3600000) {
  const key = provider + ':' + url.href
  const cached = cache.get(key)
  if (cached?.until > Date.now()) return cached.value
  if (pending.has(key)) return pending.get(key)
  const now = Date.now(), start = Math.max(now, nextTime.get(provider) || 0)
  if (start - now > 6000) throw new Error('查询较多，请稍后再试。')
  nextTime.set(provider, start + 1100)
  const job = (async () => {
    if (start > now) await delay(start - now)
    const response = await fetch(url, {
      headers: { 'User-Agent': 'TravelGuideWorkflow/1.0 (personal itinerary map)', Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) throw new Error('地图服务暂时无法响应，请稍后重试。')
    const value = await response.json()
    if (cache.size >= 256) cache.delete(cache.keys().next().value)
    cache.set(key, { value, until: Date.now() + ttl })
    return value
  })()
  pending.set(key, job)
  try { return await job } finally { pending.delete(key) }
}

function canFallback(error) {
  return error instanceof AmapError && ['AMAP_UNAVAILABLE', 'AMAP_QUOTA_EXCEEDED'].includes(error.code)
}

export async function searchPlaces(query, { center, city, provider = 'auto' } = {}) {
  if (provider !== 'osm' && (configuredAmapKey() || provider === 'amap')) {
    try {
      const places = await amapSearchPlaces(query, { city })
      if (places.length || provider === 'amap') return { source: amapSource, places }
    } catch (error) {
      if (provider === 'amap' || !canFallback(error)) throw error
    }
  }
  const url = new URL(readEnvValue('NOMINATIM_URL') || 'https://nominatim.openstreetmap.org/search')
  url.search = new URLSearchParams({ q: [query, city].filter(Boolean).join(', '),
    format: 'jsonv2', limit: '8', 'accept-language': 'zh-CN,zh,en' })
  if (center) url.searchParams.set('viewbox',
    [center.lon - 0.35, center.lat + 0.25, center.lon + 0.35, center.lat - 0.25].join(','))
  const rows = await serviceJson('search', url)
  const places = rows.filter(row => row.lon != null && row.lat != null).map(row => ({
    id: row.place_id?.toString(), name: row.name || row.display_name?.split(',')[0],
    address: row.display_name || '', lon: Number(row.lon), lat: Number(row.lat),
  })).filter(place => place.name && coordinate(place.lon, place.lat))
  return { source: osmSource, places }
}

export async function walkRoute(coords) {
  const base = readEnvValue('WALK_ROUTE_URL') || 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/'
  const url = new URL(base.replace(/\/?$/, '/') + coords)
  url.search = new URLSearchParams({ overview: 'false', geometries: 'geojson', steps: 'true',
    radiuses: coords.split(';').map(() => '250').join(';') })
  const data = await serviceJson('walk', url)
  const route = data.routes?.[0]
  if (data.code !== 'Ok' || !route) throw new Error('这些地点之间没有可用步行路线，请检查点位或切换直线。')
  return { distance: route.distance, duration: route.duration, legs: route.legs.map(leg => ({
    distance: leg.distance, duration: leg.duration, path: leg.steps.flatMap(step => step.geometry.coordinates),
  })) }
}

export async function planMapRoute(points, { mode = 'walk' } = {}) {
  mode = normalizeMode(mode)
  if (!VALID_MODES.includes(mode)) throw Object.assign(new Error('请选择有效的路线模式。'), { status: 400 })
  if (mode === 'line') {
    const legs = points.slice(1).map((point, i) => ({
      distance: meters(points[i], point), duration: 0, path: [[points[i].lon, points[i].lat], [point.lon, point.lat]],
    }))
    return { source: '直线估算', mode, distance: legs.reduce((sum, leg) => sum + leg.distance, 0), duration: 0, legs }
  }
  return { source: 'OSRM', mode, ...await walkRoute(orderedCoords(points)) }
}

export async function planRoute(points, { mode = 'walk', city } = {}) {
  if (mode === 'road') mode = 'walk'
  if (!ROUTE_MODES.includes(mode)) throw Object.assign(new Error('请选择有效的路线模式。'), { status: 400 })
  if (mode === 'line') return planMapRoute(points, { mode })
  if (configuredAmapKey()) {
    try {
      return { source: amapSource, mode, ...await amapRoute(points, mode, { city }) }
    } catch (error) {
      if (mode !== 'walk' || !canFallback(error)) throw error
    }
  } else if (mode !== 'walk') throw new AmapError('AMAP_KEY_REQUIRED')
  return planMapRoute(points, { mode })
}

const osmTags = {
  美食: ['amenity:restaurant'], 咖啡: ['amenity:cafe'], 购物: ['shop'],
  景点: ['tourism:attraction', 'tourism:museum', 'tourism:viewpoint'],
  茶馆: ['amenity:tea_house', 'shop:tea'], 酒店: ['tourism:hotel'], 自定义: [],
}

export async function osmNearby(center, category, keyword = '', radius = 1500) {
  const url = new URL(readEnvValue('PHOTON_URL') || 'https://photon.komoot.io/reverse')
  url.search = new URLSearchParams({ ...center, radius: String(radius / 1000), limit: '12' })
  for (const tag of osmTags[category]) url.searchParams.append('osm_tag', tag)
  const data = await serviceJson('nearby', url, 900000)
  return data.features.map(({ properties: p, geometry }) => ({
    id: String(p.osm_type) + p.osm_id, name: p.name,
    address: [p.street, p.housenumber].filter(Boolean).join(' '),
    lon: geometry.coordinates[0], lat: geometry.coordinates[1], rating: null,
  })).filter(p => p.name && coordinate(p.lon, p.lat) && p.name.toLowerCase().includes(keyword.toLowerCase()))
    .map(p => ({ ...p, distance: meters(center, p) })).filter(p => p.distance <= radius)
    .sort((a, b) => a.distance - b.distance).slice(0, 10).map(p => ({ ...p, distance: Math.round(p.distance) }))
}

export async function nearbyPlaces(center, { category = '美食', keyword = '', radius = 1500 } = {}) {
  radius = Math.min(5000, Math.max(300, radius))
  const term = keyword || (category === '自定义' ? '' : category)
  const amapUrl = amapNearbyUrl(center, term || '美食')
  const key = configuredAmapKey()
  if (key) {
    try {
      const places = await amapNearby(center, term, key, { radius })
      if (places.length) return { source: amapSource, amapUrl, radius, places }
    } catch (error) {
      if (!canFallback(error)) throw error
    }
  }
  return { source: osmSource, amapUrl, radius, places: await osmNearby(center, category, keyword, radius) }
}

export async function getWeather(city) {
  if (!configuredAmapKey()) throw new AmapError('AMAP_KEY_REQUIRED')
  return { source: amapSource, ...await amapWeather(city) }
}
