import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createMcpServer } from '../server/mcp.js'
import { searchPhotos } from '../server/photos.js'
import { createHttpServer } from '../server/start.js'
import { getTrip, listTrips, saveTrip } from '../server/trips.js'

const names = ['search_places', 'nearby_shops', 'plan_route', 'get_weather', 'list_trips', 'get_trip', 'save_trip',
  'search_photos', 'render_guide'].sort()
const first = { lon: 120.1, lat: 30.2 }, last = { lon: 120.2, lat: 30.3 }

test('all nine tools work over MCP, and an MCP save is immediately visible over HTTP', async t => {
  const tripsDir = await mkdtemp(path.join(tmpdir(), 'trip-mcp-'))
  t.after(() => rm(tripsDir, { recursive: true, force: true }))
  const secret = 'fixture-private-key'
  const original = process.env.AMAP_MAPS_API_KEY
  process.env.AMAP_MAPS_API_KEY = secret
  t.after(() => {
    if (original === undefined) delete process.env.AMAP_MAPS_API_KEY
    else process.env.AMAP_MAPS_API_KEY = original
  })
  const poi = { id: 'a', name: '湖边', address: '湖滨路', ...first }
  const places = [{ ...poi, distance: 8, rating: null }, { ...poi, id: 'b', distance: 20, rating: 4.5 }]
  const source = 'Wikimedia Commons'
  const photo = { url: 'https://upload.wikimedia.org/lake.jpg', thumburl: 'https://upload.wikimedia.org/thumb.jpg',
    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Lake.jpg', mime: 'image/jpeg', width: 1600, height: 900,
    extmetadata: { Artist: { value: '<a href="/wiki/User:A">A &amp; B</a>' },
      LicenseShortName: { value: '<b>CC BY-SA 4.0</b>' } } }
  async function fetchPhotos(url, { headers, signal }) {
    assert.equal(url.origin + url.pathname, 'https://commons.wikimedia.org/w/api.php')
    const query = url.searchParams.get('gsrsearch')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: query,
      gsrlimit: query === 'eight' ? '12' : '8', prop: 'imageinfo', iiprop: 'url|extmetadata|mime|size',
      iiurlwidth: '1200', format: 'json', origin: '*',
    })
    assert.equal(headers['User-Agent'], 'TravelGuideWorkflow/1.0 (https://github.com/travel-guide-workflow)')
    assert.ok(signal instanceof AbortSignal)
    if (query === 'failure') throw new Error(secret)
    assert.ok(['西湖', 'eight'].includes(query))
    const rows = [['Lake.svg', { mime: 'image/svg+xml' }], ['Small.jpg', { width: 399 }],
      ['Shallow.jpg', { height: 249 }], ['West_Lake_locator_map.png', { mime: 'image/png' }],
      ['Lake_logo.png', { mime: 'image/png' }], ['Lake.jpg', {}]]
    return Response.json({ query: { pages: Object.fromEntries(rows.map(([title, overrides], index) =>
      [index, { title: 'File:' + title, index, imageinfo: [{ ...photo, ...overrides }] }])) } })
  }
  const renderCalls = []
  const output = { dayImages: ['day.jpg'], cardImages: ['card.jpg'], htmlPath: 'index.html' }
  const deps = {
    searchPhotos: (query, options) => searchPhotos(query, { ...options, fetchImpl: fetchPhotos }),
    async renderGuide(file, options) {
      renderCalls.push({ file, options })
      return output
    },
    async searchPlaces(q, options) {
      assert.equal(q, '湖边')
      assert.deepEqual(options, { city: '杭州', provider: 'osm' })
      return { source: 'OpenStreetMap', places: [poi] }
    },
    async nearbyPlaces(center, opts) {
      assert.deepEqual(center, first)
      assert.deepEqual(opts, { category: '茶馆', keyword: '茶', radius: 800 })
      return { source: '高德地图 MCP', radius: opts.radius, amapUrl: 'https://www.amap.com/', places }
    },
    async planRoute(points, options) {
      assert.deepEqual(points, [first, last])
      assert.deepEqual(options, { mode: 'drive', city: '杭州' })
      return { source: '高德地图 MCP', mode: 'drive', distance: 900, duration: 80,
        legs: [{ distance: 900, duration: 80, path: [[120.1, 30.2], [120.2, 30.3]] }] }
    },
    async getWeather(city) {
      if (city === 'error') throw new Error('upstream URL contained ' + secret)
      return { city, forecasts: [{ date: '2026-11-28' }], source: '高德地图 MCP' }
    },
    saveTrip: trip => saveTrip(trip, { tripsDir }),
    listTrips: () => listTrips({ tripsDir }),
    getTrip: id => getTrip(id, { tripsDir }),
  }
  const server = createMcpServer(deps)
  const client = new Client({ name: 'wave-2a-tests', version: '1' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  await server.connect(remote)
  await client.connect(local)
  t.after(async () => { await client.close(); await server.close() })
  const tools = (await client.listTools()).tools
  assert.deepEqual(tools.map(tool => tool.name).sort(), names)
  assert.ok(tools.find(t => t.name === 'save_trip').inputSchema.properties.trip.properties.days)
  const routeTool = tools.find(t => t.name === 'plan_route')
  assert.deepEqual(routeTool.inputSchema.properties.mode.enum, ['walk', 'drive', 'transit', 'line', 'road'])
  assert.match(routeTool.description, /transport/)
  async function call(name, args = {}) {
    const reply = await client.callTool({ name, arguments: args })
    assert.ok(!reply.isError, reply.content[0].text)
    assert.ok(!reply.content[0].text.includes(secret))
    return JSON.parse(reply.content[0].text)
  }
  assert.deepEqual(await call('search_places', { query: '湖边', city: '杭州', provider: 'osm' }),
    { source: 'OpenStreetMap', places: [poi] })
  const near = { ...first, category: '茶馆', keyword: '茶', radius: 800 }
  assert.deepEqual((await call('nearby_shops', { ...near, sort: 'rating' })).places, [places[1], places[0]])
  assert.deepEqual((await call('nearby_shops', { ...near, sort: 'distance' })).places, places)
  assert.equal((await call('plan_route', { points: [first, last], mode: 'drive', city: '杭州' })).legs[0].distance, 900)
  assert.equal((await call('get_weather', { city: '杭州' })).city, '杭州')
  const found = await call('search_photos', { query: ' 西湖 ' })
  assert.deepEqual(found, { source, photos: [{ title: 'Lake.jpg', url: photo.url, thumbUrl: photo.thumburl,
    width: 1600, height: 900, credit: source + ' · A & B · CC BY-SA 4.0', pageUrl: photo.descriptionurl }] })
  assert.deepEqual(await call('search_photos', { query: 'eight', limit: 8 }), found)
  assert.deepEqual(await call('list_trips'), { trips: [] })
  const transport = '建议打车 · 约 13 分钟'
  const input = { id: 'mcp-lake', title: '西湖', days: [{ mode: 'drive', points: [poi, { name: '码头', ...last, transport }] }] }
  const saved = await call('save_trip', { trip: input })
  assert.equal(saved.trip.days[0].mode, 'walk')
  assert.equal(saved.trip.days[0].points[1].transport, transport)
  assert.deepEqual(JSON.parse(await readFile(saved.filePath, 'utf8')), saved.trip)
  assert.equal(new URL(saved.previewUrl).searchParams.get('trip'), input.id)
  assert.equal(saved.albumCommand, 'npm run album -- trips/mcp-lake/trip.json')
  assert.equal(saved.renderCommand, 'npm run render -- trips/mcp-lake/trip.json')
  const file = fileURLToPath(new URL('../trips/mcp-lake/trip.json', import.meta.url))
  for (const options of [{}, { scale: 1.5, format: 'png' }]) {
    assert.deepEqual(await call('render_guide', { tripId: input.id, ...options }), { tripId: input.id, ...output })
    assert.deepEqual(renderCalls.at(-1), { file, options: { scale: 2, format: 'jpg', ...options } })
  }
  assert.deepEqual(await call('list_trips'), { trips: [saved.trip] })
  assert.deepEqual(await call('get_trip', { tripId: input.id }), { trip: saved.trip })
  const web = createHttpServer({ tripsDir })
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => web.close(resolve)))
  const response = await fetch('http://127.0.0.1:' + web.address().port + '/api/trips/' + input.id)
  assert.deepEqual(await response.json(), { trip: saved.trip })
  const section = { title: '湖上', mode: 'transit', photos: [{ url: photo.url }], points: [{ ...poi, rating: 4.8 }] }
  const cardTrip = { ...input, days: [{ cards: [section] }] }
  const cardSave = await call('save_trip', { trip: cardTrip })
  const [cardDay] = cardSave.trip.days
  assert.equal(cardDay.cards[0].mode, 'walk')
  assert.equal(cardDay.cards[0].photos[0].url, photo.url)
  assert.equal(cardDay.points[0].rating, 4.8)
  assert.deepEqual(cardDay.points, cardDay.cards[0].points)
  assert.deepEqual(await call('get_trip', { tripId: input.id }), { trip: cardSave.trip })
  for (const [name, args] of [
    ['get_weather', { city: 'error' }], ['save_trip', { trip: { id: 'bad' } }],
    ['plan_route', { points: [first] }], ['get_trip', { tripId: 'missing' }],
    ['save_trip', { trip: { ...input, days: [{}] } }],
    ['search_photos', { query: '   ' }], ['search_photos', { query: '西湖', limit: 9 }],
    ['search_photos', { query: 'failure' }], ['render_guide', { tripId: '../lake' }],
    ['render_guide', { tripId: input.id, scale: 4 }], ['render_guide', { tripId: input.id, format: 'gif' }],
  ]) {
    const reply = await client.callTool({ name, arguments: args })
    assert.equal(reply.isError, true)
    assert.ok(!reply.content[0].text.includes(secret))
  }
  assert.equal(renderCalls.length, 2)
})

test('Commons handles empty search results and reports upstream failures in Chinese', async () => {
  const empty = await searchPhotos('lake', { fetchImpl: async url => {
    assert.equal(url.searchParams.get('gsrlimit'), '10')
    return Response.json({ batchcomplete: '' })
  } })
  assert.deepEqual(empty, { source: 'Wikimedia Commons', photos: [] })
  for (const response of [new Response('', { status: 503 }), Response.json({ error: { code: 'badquery' } }), new Response('<html>')]) {
    await assert.rejects(searchPhotos('lake', { fetchImpl: async () => response }), /图片查询失败/)
  }
})

test('the project config launches a real stdio server that can read the bundled trip', async t => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const config = JSON.parse(await readFile(path.join(cwd, '.mcp.json'), 'utf8')).mcpServers['travel-guide-workflow']
  const client = new Client({ name: 'stdio-tests', version: '1' })
  await client.connect(new StdioClientTransport({ ...config, cwd }))
  t.after(() => client.close())
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), names)
  const reply = await client.callTool({ name: 'get_trip', arguments: { tripId: 'hangzhou-westlake' } })
  assert.equal(JSON.parse(reply.content[0].text).trip.id, 'hangzhou-westlake')
})
