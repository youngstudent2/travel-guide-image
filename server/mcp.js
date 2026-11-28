import { fileURLToPath, pathToFileURL } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import tripSchema from '../schemas/trip.schema.json' with { type: 'json' }
import { ROUTE_MODES } from '../shared/trip-schema.js'
import { AmapError, configuredAmapKey } from './amap.js'
import { loadEnv, readEnvValue } from './env.js'
import { PhotoSearchError, searchPhotos } from './photos.js'
import { getWeather, nearbyPlaces, NEARBY_CATEGORIES, planRoute, searchPlaces } from './services.js'
import { getTrip, listTrips, saveTrip } from './trips.js'

loadEnv({ targetEnv: {} })
const lon = z.number().min(-180).max(180)
const lat = z.number().min(-85.05112878).max(85.05112878)
const city = z.string().trim().min(1).max(80)

function mapUrl(params) {
  const host = readEnvValue('HOST')
  const localHost = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const url = new URL('http://' + (localHost.includes(':') ? '[' + localHost + ']' : localHost))
  url.port = readEnvValue('PORT') || '4178'
  url.search = new URLSearchParams(params)
  return url.href
}

function result(data, isError = false) {
  const key = configuredAmapKey()
  const json = JSON.stringify(data)
  const text = key ? json.replaceAll(JSON.stringify(key).slice(1, -1), '[redacted]') : json
  return { content: [{ type: 'text', text }], ...(isError && { isError }) }
}

async function renderGuide(file, options) {
  const moduleUrl = new URL('../scripts/render-guide.js', import.meta.url)
  let renderer
  try {
    renderer = await import(moduleUrl)
  } catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === moduleUrl.href) {
      throw Object.assign(new Error('缺少 scripts/render-guide.js，无法生成攻略长图。'), { status: 404 })
    }
    throw error
  }
  return renderer.renderGuideFromFile(file, options)
}

export function createMcpServer(deps = {}) {
  const services = { searchPlaces, nearbyPlaces, planRoute, getWeather, listTrips, getTrip, saveTrip, searchPhotos, renderGuide, ...deps }
  const server = new McpServer({ name: 'travel-guide-workflow', version: '1.0.0' })
  function tool(name, description, inputSchema, run) {
    server.registerTool(name, { description, inputSchema }, async args => {
      try { return result(await run(args)) } catch (error) {
        if (error instanceof AmapError) return result({ error: error.message, code: error.code }, true)
        if (error instanceof PhotoSearchError) return result({ error: error.message }, true)
        if (error.status === 400 || error.status === 404)
          return result({ error: error.message, details: error.details }, true)
        return result({ error: '查询或读写行程失败，请稍后重试。' }, true)
      }
    })
  }
  tool('search_places', '按地名、地址和城市检索地点，返回来源与可在地图上核对的 WGS84 坐标。', {
    query: z.string().trim().min(1).max(160), city: city.optional(),
    provider: z.enum(['auto', 'amap', 'osm']).optional(),
  }, ({ query, ...options }) => services.searchPlaces(query, options))
  tool('nearby_shops', '以 WGS84 坐标查周边地点，返回距离、可用评分与高德地图链接。半径单位为米。', {
    lon, lat, category: z.enum(NEARBY_CATEGORIES).default('美食'), keyword: z.string().trim().max(60).optional(),
    radius: z.number().int().min(300).max(5000).default(1500),
    sort: z.enum(['default', 'rating', 'distance']).default('default'),
  }, async ({ lon, lat, sort, ...options }) => {
    const data = await services.nearbyPlaces({ lon, lat }, options)
    let places = data.places
    if (sort === 'rating') places = places.toSorted((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.distance - b.distance)
    if (sort === 'distance') places = places.toSorted((a, b) => a.distance - b.distance)
    return { ...data, places, mapUrl: mapUrl({ lon, lat, sort, ...options }) }
  })
  tool('plan_route', '用于核验步行、驾车/打车或公交的距离与耗时，便于将推荐交通方式写入每站的 transport 字段。按访问顺序传入 WGS84 点位，距离单位为米，耗时单位为秒。', {
    points: z.array(z.object({ lon, lat })).min(2).max(80), mode: z.enum([...ROUTE_MODES, 'road']).optional(),
    city: city.optional(),
  }, ({ points, ...options }) => services.planRoute(points, options))
  tool('get_weather', '按城市名或行政区划代码查询高德天气预报。', { city }, ({ city }) => services.getWeather(city))
  tool('list_trips', '列出本地已保存的行程，最近修改的排在前面。', {}, async () => ({ trips: await services.listTrips() }))
  tool('get_trip', '按行程 ID 读取完整日程、地点与坐标。', {
    tripId: z.string().regex(new RegExp(tripSchema.properties.id.pattern)),
  }, async ({ tripId }) => {
    const trip = await services.getTrip(tripId)
    if (!trip) throw Object.assign(new Error('行程不存在。'), { status: 404 })
    return { trip }
  })
  tool('save_trip', '创建或覆盖同 ID 的本地行程，返回文件路径、地图预览地址和图册生成命令。', {
    trip: z.fromJSONSchema(tripSchema),
  }, async ({ trip }) => {
    const saved = await services.saveTrip(trip)
    const id = saved.trip.id
    const file = 'trips/' + id + '/trip.json'
    return { ...saved, previewUrl: mapUrl({ trip: id }), albumCommand: 'npm run album -- ' + file,
      renderCommand: 'npm run render -- ' + file }
  })
  tool('search_photos', '从 Wikimedia Commons 检索景点、街区或美食的免密钥实景配图（含署名与授权信息），供每日攻略长图卡片使用。', {
    query: z.string().trim().min(1).max(120), limit: z.number().int().min(1).max(8).default(4),
  }, ({ query, limit }) => services.searchPhotos(query, { limit }))
  tool('render_guide', '将已保存的行程（trips/<id>/trip.json）渲染为高分辨率每日攻略长图（JPG/PNG）、分段单图与离线 HTML 图册，返回生成的文件路径。', {
    tripId: z.string().regex(new RegExp(tripSchema.properties.id.pattern)),
    scale: z.number().min(1).max(3).default(2), format: z.enum(['jpg', 'png']).default('jpg'),
  }, async ({ tripId, scale, format }) => {
    const file = fileURLToPath(new URL(`../trips/${tripId}/trip.json`, import.meta.url))
    const { dayImages, cardImages, htmlPath } = await services.renderGuide(file, { scale, format })
    return { tripId, dayImages, cardImages, htmlPath }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await createMcpServer().connect(new StdioServerTransport())
}
