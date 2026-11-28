import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import gcoord from 'gcoord'
import { amapCenter } from '../shared/amap.js'
import { coordinate, meters } from '../shared/geo.js'
import { readEnvValue } from './env.js'

const errors = {
  AMAP_KEY_REQUIRED: [400, '请在 .env 中设置 AMAP_MAPS_API_KEY（高德 Web 服务 Key）。'],
  AMAP_KEY_INVALID: [401, '高德 Key 无效或类型不匹配，请确认申请的是「Web 服务」类型的 Key 并检查 .env 中的 AMAP_MAPS_API_KEY。'],
  AMAP_QUOTA_EXCEEDED: [429, '高德调用频率或每日额度已达上限，请稍后重试或检查开放平台配额。'],
  AMAP_UNAVAILABLE: [502, '高德地图暂未返回可用数据，请稍后重试。'],
}

export class AmapError extends Error {
  constructor(code, message = errors[code][1]) {
    super(message)
    this.name = 'AmapError'
    this.code = code
    this.status = errors[code][0]
  }
}

function classify(error) {
  if (error instanceof AmapError) return error
  const diagnostic = [error?.message, error?.status, error?.statusCode, error?.code,
    typeof error === 'string' ? error : JSON.stringify(error)].join(' ')
  if (/INVALID_USER_KEY|USERKEY_PLAT_NOMATCH|\b(?:10001|10009|401|403)\b/i.test(diagnostic))
    return new AmapError('AMAP_KEY_INVALID')
  if (/DAILY_QUERY_OVER_LIMIT|CUQPS_HAS_EXCEEDED_THE_LIMIT|\b(?:10003|10004|429)\b/i.test(diagnostic))
    return new AmapError('AMAP_QUOTA_EXCEEDED')
  return new AmapError('AMAP_UNAVAILABLE')
}

async function call(client, name, args) {
  try {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 12000 })
    if (result.isError) throw classify(result)
    const raw = result.structuredContent ?? result.content?.find(item => item.type === 'text')?.text
    let data = raw
    if (typeof raw === 'string') {
      try { data = JSON.parse(raw) } catch { throw classify(raw) }
    }
    if (!data || data.error || String(data.status) === '0' ||
        (data.infocode && String(data.infocode) !== '10000')) throw classify(data)
    if (typeof data !== 'object') throw classify(data)
    const diagnostic = classify([data.message, data.info, data.code, data.status].join(' '))
    if (diagnostic.code !== 'AMAP_UNAVAILABLE') throw diagnostic
    return data
  } catch (error) {
    throw classify(error)
  }
}

function parsePair(value) {
  const pair = typeof value === 'string' ? value.split(',') : value
  if (!Array.isArray(pair) || pair.length !== 2 || pair.some(v =>
    typeof v !== 'number' && !(typeof v === 'string' && v.trim()))) return null
  const coords = pair.map(Number)
  return coordinate(...coords) ? coords : null
}

function toWgs(pair) {
  return gcoord.transform(pair, gcoord.GCJ02, gcoord.WGS84)
}

function number(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function rating(poi) {
  const n = number(poi?.rating ?? poi?.biz_ext?.rating ?? poi?.business?.rating)
  return n !== null && n <= 5 ? n : null
}

function text(...values) {
  return values.find(value => typeof value === 'string' && value.trim()) || ''
}

async function readPlaces(client, data, limit, center, radius) {
  if (!Array.isArray(data.pois)) throw new AmapError('AMAP_UNAVAILABLE')
  const places = [], seen = new Set()
  let detailCalls = 0, detailError
  for (const row of data.pois) {
    if (places.length >= limit) break
    if (!row?.name || (center && !row.id) || (row.id && seen.has(row.id))) continue
    seen.add(row.id)
    let location = parsePair(row.location), detail
    if (row.id && (!location || (center && rating(row) === null)) && detailCalls < (center ? limit : 6)) {
      detailCalls++
      try {
        const result = await call(client, 'maps_search_detail', { id: row.id })
        detail = result.poi ?? result.pois?.[0] ?? result
        location = parsePair(detail.location) ?? location
      } catch (error) {
        if (error.code !== 'AMAP_UNAVAILABLE') throw error
        detailError = error
      }
    }
    if (!location) continue
    const [lon, lat] = toWgs(location)
    const place = { ...(row.id && { id: row.id }), name: text(detail?.name, row.name),
      address: text(detail?.address, row.address), lon, lat }
    if (center) {
      const distance = meters(center, place)
      if (distance > radius) continue
      Object.assign(place, { distance: Math.round(distance), rating: rating(detail) ?? rating(row) })
    } else {
      const city = text(detail?.city, detail?.cityname, row.city, row.cityname)
      if (city) place.city = city
    }
    places.push(place)
  }
  if (!places.length && detailError) throw detailError
  return places
}

export async function searchPlacesWithClient(client, query, { city, limit = 8 } = {}) {
  const data = await call(client, 'maps_text_search', { keywords: query, ...(city && { city }) })
  return readPlaces(client, data, limit)
}

export async function nearbyWithClient(client, center, keyword, { radius = 1500, limit = 8 } = {}) {
  const data = await call(client, 'maps_around_search', {
    location: amapCenter(center).join(','), keywords: keyword, radius: String(radius), strategy: 1,
  })
  return readPlaces(client, data, limit, center, radius)
}

function polyline(value) {
  const points = typeof value === 'string' ? value.split(';') : value
  return Array.isArray(points) ? points.map(parsePair).filter(Boolean) : []
}

function geometry(part, start, end) {
  const steps = (part?.steps ?? []).flatMap(step => polyline(step.polyline))
  if (steps.length) return steps
  const path = polyline(part?.polyline)
  return path.length ? path : [start, end].map(parsePair).filter(Boolean)
}

function transitPath(segments) {
  const path = []
  for (const segment of segments) {
    const walk = segment.walking
    if (walk) path.push(...geometry(walk, walk.origin, walk.destination))
    const bus = (segment.bus?.buslines ?? segment.buslines)?.[0]
    if (bus) path.push(...geometry(bus, bus.departure_stop?.location, bus.arrival_stop?.location))
    const rail = segment.railway
    if (rail) path.push(...geometry(rail, rail.departure_stop?.location, rail.arrival_stop?.location))
    if (!walk && !bus && !rail) path.push(...geometry(segment, segment.origin, segment.destination))
  }
  return path
}

const directionTools = {
  walk: 'maps_direction_walking', drive: 'maps_direction_driving', transit: 'maps_direction_transit_integrated',
}

export async function routeWithClient(client, points, mode, { city } = {}) {
  const legs = [], locations = points.map(point => amapCenter(point).join(','))
  if (!Object.hasOwn(directionTools, mode) || locations.length < 2)
    throw new AmapError('AMAP_UNAVAILABLE', '请提供有效的路线模式和点位。')
  if (mode === 'transit' && !city) {
    const data = await call(client, 'maps_regeocode', { location: locations[0] })
    const address = data.regeocode?.addressComponent ?? data.addressComponent ?? data
    city = text(address.city, address.province)
    if (!city) throw new AmapError('AMAP_UNAVAILABLE', '未能识别起点城市，请指定公交路线城市。')
  }
  for (let i = 1; i < locations.length; i++) {
    const origin = locations[i - 1], destination = locations[i]
    const transit = mode === 'transit'
    const data = await call(client, directionTools[mode], {
      origin, destination, ...(transit && { city, cityd: city }),
    })
    const route = data.route ?? data
    const leg = transit ? route.transits?.[0] : route.paths?.[0]
    if (!leg) throw new AmapError('AMAP_UNAVAILABLE', '高德未找到这些地点之间的路线。')
    const distance = number(leg.distance ?? route.distance)
    const duration = number(leg.duration ?? leg.cost?.duration)
    if (distance === null || duration === null) throw new AmapError('AMAP_UNAVAILABLE')
    const exactPath = transit ? transitPath(leg.segments ?? []) : geometry(leg)
    const approximateGeometry = exactPath.length < 2
    let path = exactPath.length >= 2 ? exactPath : [parsePair(origin), parsePair(destination)].filter(Boolean)
    if (transit && !approximateGeometry) path = [parsePair(origin), ...path, parsePair(destination)].filter(Boolean)
    if (path.length < 2) throw new AmapError('AMAP_UNAVAILABLE', '高德未返回可绘制的路线。')
    const coords = path.filter(([x, y], j) => !j || path[j - 1][0] !== x || path[j - 1][1] !== y).map(toWgs)
    if (coords.length === 1) coords.push([...coords[0]])
    const summary = text(leg.summary, leg.strategy, leg.steps?.[0]?.instruction,
      transit && leg.segments?.map(s => s.bus?.buslines?.[0]?.name || s.railway?.name).filter(Boolean).join(' → '))
    legs.push({ distance, duration, path: coords, summary, ...(approximateGeometry && { approximateGeometry: true }) })
  }
  return { distance: legs.reduce((sum, leg) => sum + leg.distance, 0),
    duration: legs.reduce((sum, leg) => sum + leg.duration, 0), legs }
}

export async function weatherWithClient(client, city) {
  const data = await call(client, 'maps_weather', { city })
  if (!Array.isArray(data.forecasts)) throw new AmapError('AMAP_UNAVAILABLE')
  return { city: text(data.city, data.forecasts[0]?.city, city), forecasts: data.forecasts }
}

const cache = new Map()
let cacheKey, nextCallAt = 0

function selectKey(key) {
  if (cacheKey !== key) cache.clear()
  cacheKey = key
  return key
}

export function configuredAmapKey(options) {
  return selectKey(readEnvValue('AMAP_MAPS_API_KEY', options))
}

async function withClient(key, operation) {
  if (!key) throw new AmapError('AMAP_KEY_REQUIRED')
  const url = new URL('https://mcp.amap.com/mcp')
  url.searchParams.set('key', key)
  const client = new Client({ name: 'travel-guide-workflow', version: '1.0.0' })
  try {
    await client.connect(new StreamableHTTPClientTransport(url), { timeout: 12000 })
    return await operation({
      async callTool(...args) {
        const now = Date.now(), start = Math.max(now, nextCallAt)
        nextCallAt = start + 500
        if (start > now) await delay(start - now)
        return client.callTool(...args)
      },
    })
  } catch (error) {
    throw classify(error)
  } finally {
    await client.close().catch(() => {})
  }
}

async function cached(key, args, operation) {
  selectKey(key)
  const id = JSON.stringify(args), hit = cache.get(id)
  cache.delete(id)
  if (hit?.expires > Date.now()) {
    cache.set(id, hit)
    return hit.promise
  }
  const promise = withClient(key, operation)
  cache.set(id, { promise, expires: Date.now() + 300000 })
  if (cache.size > 128) cache.delete(cache.keys().next().value)
  try { return await promise } catch (error) {
    if (cache.get(id)?.promise === promise) cache.delete(id)
    throw error
  }
}

export async function verifyAmapKey(key) {
  try {
    await withClient(key?.trim(), client => weatherWithClient(client, '北京'))
    return { ok: true }
  } catch (error) {
    const { code, message } = classify(error)
    return { ok: false, code, message }
  }
}

export function amapSearchPlaces(query, options = {}) {
  return cached(configuredAmapKey(), ['search', query, options], client => searchPlacesWithClient(client, query, options))
}

export function amapNearby(center, keyword, key = configuredAmapKey(), options = {}) {
  return cached(key, ['nearby', center, keyword, options], client => nearbyWithClient(client, center, keyword, options))
}

export function amapRoute(points, mode, options = {}) {
  return cached(configuredAmapKey(), ['route', points, mode, options], client => routeWithClient(client, points, mode, options))
}

export function amapWeather(city) {
  return cached(configuredAmapKey(), ['weather', city], client => weatherWithClient(client, city))
}
