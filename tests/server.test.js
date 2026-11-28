import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { amapCenter } from '../shared/amap.js'
import { meters, orderedCoords } from '../shared/geo.js'
import {
  AmapError, amapSearchPlaces, configuredAmapKey, nearbyWithClient, routeWithClient,
  searchPlacesWithClient, verifyAmapKey, weatherWithClient,
} from '../server/amap.js'
import { mapApi } from '../server/api.js'
import { DEFAULT_ENV_PATH } from '../server/env.js'
import { getWeather, nearbyPlaces, planMapRoute, planRoute, searchPlaces } from '../server/services.js'
import { createHttpServer } from '../server/start.js'
import { deleteTrip, getTrip, listTrips, saveTrip } from '../server/trips.js'

const start = { lon: 120.1316647, lat: 30.2547684 }
const mid = { lon: 120.13, lat: 30.254 }
const end = { lon: 120.128, lat: 30.25 }
const gcj = p => amapCenter(p).join(',')
const line = [start, mid, end].map(gcj).join(';')
const trip = { id: 'lake', title: '湖畔', days: [{ points: [{ name: '码头', ...start }] }] }
const ok = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })
const mockClient = fn => ({ async callTool({ name, arguments: args }) { return fn(name, args) } })
function checkPoint(point, expected) {
  assert.ok(meters(point, expected) < 1, 'expected WGS84 within one metre')
}

async function temporary(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'travel-wave2a-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function env(t, name, value) {
  const old = process.env[name]
  process.env[name] = value
  t.after(() => {
    if (old === undefined) delete process.env[name]
    else process.env[name] = old
  })
}

async function listen(t, server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}

test('text search converts GCJ02 and spends at most six detail requests', async () => {
  const calls = []
  const client = mockClient((name, args) => {
    calls.push([name, args])
    if (name === 'maps_text_search') return ok({ pois: [
      ...Array.from({ length: 8 }, (_, id) => ({ name: '地点', id: String(id) })),
      { name: '湖边', location: gcj(start) },
    ] })
    return { structuredContent: { poi: { cityname: '杭州', address: '湖滨路', location: gcj(start) } } }
  })
  const places = await searchPlacesWithClient(client, '湖', { city: '杭州' })
  assert.equal(places.length, 7)
  assert.deepEqual(calls[0], ['maps_text_search', { keywords: '湖', city: '杭州' }])
  assert.equal(calls.length, 7)
  assert.deepEqual(calls[1], ['maps_search_detail', { id: '0' }])
  assert.equal(places[0].city, '杭州')
  assert.equal(places[0].address, '湖滨路')
  checkPoint(places[0], start)
})

test('nearby search filters by radius in WGS84, deduplicates and preserves unknown ratings', async () => {
  const calls = []
  const client = mockClient((name, args) => {
    calls.push([name, args])
    if (name === 'maps_around_search') return ok({ pois: [
      { id: 'a', name: '茶馆' }, { id: 'a', name: '重复' },
      { id: 'b', name: '咖啡', location: gcj(mid) },
      { id: 'c', name: '远处', location: gcj(end), rating: 5 },
    ] })
    return ok(args.id === 'a' ? { location: gcj(start), biz_ext: { rating: '4.6' } } : { rating: [] })
  })
  const places = await nearbyWithClient(client, start, '茶', { radius: 300 })
  assert.deepEqual(calls[0], ['maps_around_search', { location: gcj(start), keywords: '茶', radius: '300', strategy: 1 }])
  assert.deepEqual(places.map(p => [p.id, p.rating]), [['a', 4.6], ['b', null]])
  assert.equal(places[0].distance, 0)
  checkPoint(places[1], mid)
})

for (const [mode, tool] of [['walk', 'maps_direction_walking'], ['drive', 'maps_direction_driving']]) {
  test(mode + ' parses flat and nested route paths and totals multiple legs', async () => {
    const points = [start, end, start]
    let n = 0
    const client = mockClient((name, args) => {
      assert.equal(name, tool)
      assert.deepEqual(args, { origin: gcj(points[n]), destination: gcj(points[n + 1]) })
      const route = { paths: [{ distance: '210', cost: { duration: '50' },
        steps: [{ polyline: n ? line.split(';').reverse().join(';') : line, instruction: '沿湖' }] }] }
      return ok(n++ ? { route } : route)
    })
    const data = await routeWithClient(client, points, mode)
    assert.deepEqual([data.distance, data.duration, data.legs.length], [420, 100, 2])
    assert.equal(data.legs[0].summary, '沿湖')
    for (const [i, point] of [start, mid, end].entries()) {
      const [lon, lat] = data.legs[0].path[i]
      checkPoint({ lon, lat }, point)
    }
  })
}

test('walk and drive preserve distance and duration when Amap MCP omits polylines', async () => {
  const client = mockClient(() => ok({
    paths: [{ distance: '3148', duration: '780', steps: [{ instruction: '沿蟠龙路向北行驶' }] }],
  }))
  const data = await routeWithClient(client, [start, end], 'drive')
  assert.deepEqual([data.distance, data.duration, data.legs.length], [3148, 780, 1])
  assert.equal(data.legs[0].summary, '沿蟠龙路向北行驶')
  assert.equal(data.legs[0].approximateGeometry, true)
  assert.equal(data.legs[0].path.length, 2)
  checkPoint({ lon: data.legs[0].path[0][0], lat: data.legs[0].path[0][1] }, start)
  checkPoint({ lon: data.legs[0].path[1][0], lat: data.legs[0].path[1][1] }, end)
})

test('transit resolves a municipality once and preserves walk, bus, rail and missing geometry', async () => {
  const calls = [], locations = [start, mid, end, { lon: 120.127, lat: 30.249 }].map(gcj)
  const client = mockClient((name, args) => {
    calls.push(name)
    if (name === 'maps_regeocode') {
      assert.deepEqual(args, { location: locations[0] })
      return ok({ regeocode: { addressComponent: { city: [], province: '北京市' } } })
    }
    assert.equal(name, 'maps_direction_transit_integrated')
    assert.equal(args.city, '北京市')
    assert.equal(args.cityd, args.city)
    return ok({ route: { transits: [{ distance: '900', duration: '180', segments: args.origin !== locations[0] ? [{}] : [
      { walking: { steps: [{ polyline: locations.slice(0, 2).join(';') }] } },
      { bus: { buslines: [{ name: '1路', polyline: locations.slice(1, 3).join(';') }] } },
      { railway: { polyline: locations.slice(2).join(';') } },
    ] }] } })
  })
  const last = { lon: 120.127, lat: 30.249 }
  const result = await routeWithClient(client, [start, last, end], 'transit')
  assert.equal(calls.filter(c => c === 'maps_regeocode').length, 1)
  assert.equal(result.legs[0].summary, '1路')
  assert.equal(result.legs[0].path.length, 4)
  for (const [index, p] of [start, mid, end, last].entries()) {
    const [lon, lat] = result.legs[0].path[index]
    checkPoint({ lon, lat }, p)
  }
  assert.equal(result.legs[1].path.length, 2)
  await routeWithClient(client, [start, last], 'transit', { city: '北京市' })
  assert.equal(calls.filter(c => c === 'maps_regeocode').length, 1)
})

test('weather and diagnostics handle structured, text and HTTP failures without reflecting secrets', async () => {
  const forecasts = [{ city: '杭州市', casts: [{ date: '2026-11-28' }] }]
  const client = mockClient((name, args) => {
    assert.equal(name, 'maps_weather')
    assert.deepEqual(args, { city: '杭州' })
    return ok({ forecasts })
  })
  assert.deepEqual(await weatherWithClient(client, '杭州'), { city: '杭州市', forecasts })
  for (const [payload, code, status] of [
    [() => ({ isError: true, ...ok('INVALID_USER_KEY test-secret') }), 'AMAP_KEY_INVALID', 401],
    [() => { throw Object.assign(new Error('test-secret'), { code: 403 }) }, 'AMAP_KEY_INVALID', 401],
    [() => ok({ status: '0', infocode: '10009' }), 'AMAP_KEY_INVALID', 401],
    [() => ok({ error: 'DAILY_QUERY_OVER_LIMIT' }), 'AMAP_QUOTA_EXCEEDED', 429],
    [() => ({ content: [{ type: 'text', text: 'CUQPS_HAS_EXCEEDED_THE_LIMIT' }] }), 'AMAP_QUOTA_EXCEEDED', 429],
    [() => ok({ status: 0, infocode: '10004' }), 'AMAP_QUOTA_EXCEEDED', 429],
    [() => { throw new Error('fetch failed: test-secret') }, 'AMAP_UNAVAILABLE', 502],
  ]) {
    await assert.rejects(weatherWithClient(mockClient(payload), '北京'), error =>
      error instanceof AmapError && error.code === code && error.status === status && !error.message.includes('test-secret'))
  }
  assert.equal((await verifyAmapKey('')).code, 'AMAP_KEY_REQUIRED')
})

test('dynamic key reads, cached and concurrent searches, rotation and the key probe', async t => {
  const envPath = path.join(await temporary(t), '.env')
  for (const key of ['one', 'two']) {
    await writeFile(envPath, 'AMAP_MAPS_API_KEY=' + key)
    assert.equal(configuredAmapKey({ envPath, env: {} }), key)
  }
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-key-1')
  t.mock.method(Client.prototype, 'connect', async () => {})
  const times = []
  t.mock.method(Client.prototype, 'callTool', async ({ name }) => {
    times.push(Date.now())
    return ok(name === 'maps_weather' ? { forecasts: [] } : { pois: [{ name: '茶馆', location: gcj(start) }] })
  })
  const [first, second] = await Promise.all([amapSearchPlaces('茶'), amapSearchPlaces('茶')])
  assert.deepEqual(first, second)
  assert.deepEqual(await amapSearchPlaces('茶'), first)
  assert.equal(times.length, 1)
  process.env.AMAP_MAPS_API_KEY = 'fixture-key-2'
  await amapSearchPlaces('茶')
  assert.deepEqual(await verifyAmapKey('fixture-probe'), { ok: true })
  assert.equal(times.length, 3)
  assert.ok(times[1] - times[0] >= 350)
})

test('Amap cache refreshes recency, evicts the 129th entry and expires at five minutes', async t => {
  const isolated = await import('../server/amap.js?cache-test')
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-lru')
  let time = Date.now(), calls = 0
  t.mock.method(Date, 'now', () => time)
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'callTool', async () => { calls++; return ok({ pois: [] }) })
  async function search(i) {
    time += 600
    await isolated.amapSearchPlaces(String(i))
  }
  for (let i = 0; i < 128; i++) await search(i)
  await search(0)
  await search(128)
  await search(0)
  assert.equal(calls, 129)
  await search(1)
  assert.equal(calls, 130)
  time += 300000
  await search(0)
  assert.equal(calls, 131)
})

test('the map requests one OSRM walking polyline per itinerary even with an Amap key', async t => {
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-map-only')
  const amap = t.mock.method(Client.prototype, 'connect', async () => { throw new Error('unexpected Amap request') })
  const points = [start, mid, end]
  const paths = [
    [[start.lon, start.lat], [mid.lon, start.lat], [mid.lon, mid.lat]],
    [[mid.lon, mid.lat], [end.lon, mid.lat], [end.lon, end.lat]],
  ]
  const requests = []
  const osrm = await listen(t, http.createServer((req, res) => {
    requests.push(new URL(req.url, 'http://localhost'))
    res.end(JSON.stringify({ code: 'Ok', routes: [{ distance: 300, duration: 180,
      legs: paths.map(coordinates => ({ distance: 150, duration: 90, steps: [{ geometry: { type: 'LineString', coordinates } }] })),
    }] }))
  }))
  env(t, 'WALK_ROUTE_URL', osrm + '/foot/')
  const base = await listen(t, http.createServer(mapApi))
  const coords = orderedCoords(points)
  const expected = { source: 'OSRM', mode: 'walk', distance: 300, duration: 180,
    legs: paths.map(path => ({ distance: 150, duration: 90, path })) }
  for (const query of ['', '&mode=walk', '&mode=drive', '&mode=road', '&mode=transit']) {
    const response = await fetch(base + '/api/route?coords=' + coords + query)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), expected)
  }
  assert.deepEqual(await planMapRoute(points), expected)
  assert.equal((await planMapRoute(points, { mode: 'line' })).source, '直线估算')
  assert.equal((await fetch(base + '/api/route?coords=' + coords + '&mode=fly')).status, 400)
  assert.equal(amap.mock.callCount(), 0)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].pathname, '/foot/' + coords)
  assert.equal(requests[0].searchParams.get('geometries'), 'geojson')
  assert.equal(requests[0].searchParams.get('steps'), 'true')
})

test('AI route planning retrieves Amap walking, taxi and transit estimates without polylines', async t => {
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-ai-routes')
  t.mock.method(Client.prototype, 'connect', async () => {})
  const calls = []
  t.mock.method(Client.prototype, 'callTool', async ({ name, arguments: args }) => {
    calls.push(name)
    const estimate = { distance: '3100', duration: '780' }
    if (name === 'maps_direction_transit_integrated') {
      assert.equal(args.city, '杭州')
      return ok({ transits: [estimate] })
    }
    return ok({ paths: [estimate] })
  })
  for (const mode of ['walk', 'drive', 'transit', 'road']) {
    const route = await planRoute([start, end], { mode, city: '杭州' })
    assert.equal(route.source, '高德地图 MCP')
    assert.equal(route.mode, mode === 'road' ? 'walk' : mode)
    assert.deepEqual([route.distance, route.duration], [3100, 780])
  }
  assert.equal((await planRoute([start, end], { mode: 'line' })).source, '直线估算')
  assert.deepEqual(calls, ['maps_direction_walking', 'maps_direction_driving', 'maps_direction_transit_integrated'])
})

test('international search, walking and nearby fall back to the configured OSM endpoints', async t => {
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-key')
  for (const [name, endpoint] of [['NOMINATIM_URL', 'search'], ['WALK_ROUTE_URL', 'route'], ['PHOTON_URL', 'reverse']])
    env(t, name, 'https://fixture.invalid/' + endpoint)
  t.mock.method(Client.prototype, 'connect', async () => {})
  let invalidKey = false
  t.mock.method(Client.prototype, 'callTool', async () =>
    ok(invalidKey ? { status: '0', infocode: '10001' } : { pois: [], paths: [] }))
  const center = { lon: 2.34, lat: 48.85 }, trace = []
  t.mock.method(globalThis, 'fetch', async url => {
    trace.push(url)
    if (url.pathname === '/search') return Response.json([{ display_name: 'Café, Paris', lon: '2.34', lat: '48.85' }])
    if (url.pathname === '/reverse') return Response.json({ features: [{ properties: {
      name: 'Hôtel', osm_type: 'N', osm_id: 8 }, geometry: { coordinates: [2.34, 48.85] } }] })
    return Response.json({ code: 'Ok', routes: [{ distance: 12, duration: 9, legs: [{
      distance: 12, duration: 9, steps: [{ geometry: { coordinates: [[2.34, 48.85], [2.341, 48.85]] } }],
    }] }] })
  })
  const found = await searchPlaces('Café', { city: 'Paris', center })
  assert.equal(found.source, 'OpenStreetMap')
  assert.equal(trace[0].searchParams.get('q'), 'Café, Paris')
  assert.equal(found.places[0].lon, center.lon)
  const route = await planRoute([center, { lon: 2.341, lat: 48.85 }], { mode: 'road' })
  assert.deepEqual([route.mode, route.source, route.distance, route.legs[0].path.length], ['walk', 'OSRM', 12, 2])
  const nearby = await nearbyPlaces(center, { category: '酒店', radius: 9000 })
  assert.deepEqual([nearby.radius, nearby.source, nearby.places[0].rating], [5000, 'OpenStreetMap', null])
  assert.equal(trace.at(-1).searchParams.get('osm_tag'), 'tourism:hotel')
  assert.equal(trace.at(-1).searchParams.get('radius'), '5')
  assert.equal(new URL(nearby.amapUrl).searchParams.has('key'), false)
  invalidKey = true
  await assert.rejects(searchPlaces('invalid'), { code: 'AMAP_KEY_INVALID' })
  await assert.rejects(getWeather('北京'), { code: 'AMAP_KEY_INVALID' })
  assert.equal(trace.length, 3)
})

test('keyless services use Nominatim, OSRM and Photon and explain which modes require Amap', async t => {
  env(t, 'AMAP_MAPS_API_KEY', '')
  // Run this case even when the developer has a real key on disk.
  const read = fs.readFileSync
  const stub = t.mock.method(fs, 'readFileSync', (file, ...args) => file === DEFAULT_ENV_PATH ? '' : read(file, ...args))
  syncBuiltinESMExports()
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports() })
  for (const [name, endpoint] of [['NOMINATIM_URL', 'search'], ['WALK_ROUTE_URL', 'route'], ['PHOTON_URL', 'nearby']])
    env(t, name, 'https://keyless.invalid/' + endpoint)
  const calls = []
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.hostname, 'keyless.invalid')
    calls.push(url)
    if (url.pathname === '/search') return Response.json([])
    if (url.pathname === '/nearby') return Response.json({ features: [] })
    return Response.json({ code: 'Ok', routes: [{ distance: 50, duration: 30, legs: [{
      duration: 30, distance: 50, steps: [{ geometry: { coordinates: [[0, 0], [0, 0.001]] } }],
    }] }] })
  })
  assert.equal((await searchPlaces('湖边')).source, 'OpenStreetMap')
  assert.equal((await planRoute([{ lon: 0, lat: 0 }, { lon: 0, lat: 0.001 }])).source, 'OSRM')
  const nearby = await nearbyPlaces(start, { category: '自定义', radius: 1 })
  assert.equal(nearby.radius, 300)
  assert.equal(new URL(nearby.amapUrl).searchParams.get('keyword'), '美食')
  assert.equal(calls.at(-1).searchParams.has('osm_tag'), false)
  for (const operation of [
    () => planRoute([start, end], { mode: 'drive' }), () => planRoute([start, end], { mode: 'transit' }),
    () => getWeather('杭州'), () => searchPlaces('西湖', { provider: 'amap' }),
  ]) await assert.rejects(operation, { code: 'AMAP_KEY_REQUIRED', status: 400 })
  assert.equal(calls.length, 3)
})

test('file store validates, orders by mtime, ignores broken directories and rejects traversal', async t => {
  const tripsDir = await temporary(t), opts = { tripsDir }
  assert.deepEqual(await listTrips(opts), [])
  const saved = await saveTrip(trip, opts)
  assert.equal(saved.filePath, path.join(tripsDir, 'lake', 'trip.json'))
  const written = await readFile(saved.filePath, 'utf8')
  assert.equal(written, JSON.stringify(saved.trip, null, 2) + '\n')
  assert.deepEqual(await getTrip('lake', opts), saved.trip)
  await utimes(saved.filePath, new Date(2000, 0), new Date(2000, 0))
  await saveTrip(trip, { ...opts, tripId: 'other' })
  await mkdir(path.join(tripsDir, 'broken'))
  await writeFile(path.join(tripsDir, 'broken', 'trip.json'), '{')
  await mkdir(path.join(tripsDir, 'invalid'))
  await writeFile(path.join(tripsDir, 'invalid', 'trip.json'), '{}')
  assert.deepEqual((await listTrips(opts)).map(v => v.id), ['other', 'lake'])
  await Promise.all(['a', 'b', 'c'].map(title => saveTrip({ ...trip, title }, opts)))
  assert.ok(['a', 'b', 'c'].includes((await getTrip('lake', opts)).title))
  assert.deepEqual(await readdir(path.join(tripsDir, 'lake')), ['trip.json'])
  for (const id of ['../escape', '..\\evil', 'a/b']) {
    await assert.rejects(getTrip(id, opts), { status: 400 })
    await assert.rejects(deleteTrip(id, opts), { status: 400 })
    await assert.rejects(saveTrip(trip, { ...opts, tripId: id }), { status: 400 })
  }
  assert.deepEqual(await deleteTrip('lake', opts), { ok: true, id: 'lake' })
  assert.equal(await getTrip('lake', opts), null)
  await assert.rejects(deleteTrip('lake', opts), { status: 404 })
  assert.ok((await listTrips()).some(t => t.id === 'hangzhou-westlake'))
})

test('HTTP config, trip CRUD, line routing, validation and same-site protection', async t => {
  const tripsDir = await temporary(t)
  const base = await listen(t, http.createServer((req, res) => mapApi(req, res, undefined, { tripsDir })))
  const request = (pathname, options) => fetch(base + '/api/' + pathname, options)
  const put = body => request('trips/api-lake', { method: 'PUT', body })
  let response = await request('config')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  const config = await response.json()
  assert.deepEqual(Object.keys(config).sort(), ['amapConfigured', 'tileAttribution', 'tileUrl'])
  assert.equal(config.amapConfigured, Boolean(configuredAmapKey()))
  assert.ok(config.tileUrl && config.tileAttribution)
  response = await put(JSON.stringify(trip))
  assert.equal(response.status, 200)
  const saved = await response.json()
  assert.equal(saved.trip.id, 'api-lake')
  assert.equal(saved.path, path.join(tripsDir, 'api-lake', 'trip.json'))
  assert.deepEqual(await (await request('trips/api-lake')).json(), { trip: saved.trip })
  assert.deepEqual(await (await request('trips')).json(), { trips: [saved.trip] })
  const route = await (await request('route?coords=0,0;0,1;0,2&mode=line')).json()
  assert.equal(route.source, '直线估算')
  assert.equal(route.duration, 0)
  assert.equal(route.mode, 'line')
  assert.deepEqual(route.legs[1].path, [[0, 1], [0, 2]])
  assert.ok(Math.abs(route.distance - 222390) < 1)
  for (const pathname of ['search?q=x&lon=3', 'search?q=x&provider=other', 'search?q=', 'weather',
    'route?coords=1,2;1,&mode=line', 'route?coords=1,2;2,3&mode=bus', 'nearby?lat=99&lon=1',
    'nearby?lat=1&lon=2&radius=x', 'trips/%2E%2E%2Fescape']) {
    assert.equal((await request(pathname)).status, 400, pathname)
  }
  for (const body of ['{', '{"days":[]}']) {
    const invalid = await put(body)
    assert.equal(invalid.status, 400)
    const { error, details } = await invalid.json()
    assert.ok(error && details.length)
  }
  assert.equal((await put('x'.repeat(1024 * 1024 + 1))).status, 413)
  const remove = { method: 'DELETE' }
  assert.equal((await request('trips/api-lake', { ...remove, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.deepEqual(await (await request('trips/api-lake', remove)).json(), { ok: true, id: 'api-lake' })
  assert.equal((await request('trips/api-lake')).status, 404)
  assert.deepEqual(await (await request('trips')).json(), { trips: [] })
  env(t, 'AMAP_MAPS_API_KEY', 'fixture-api-key')
  t.mock.method(Client.prototype, 'connect', async () => { throw Object.assign(new Error('private'), { code: 401 }) })
  response = await request('weather?city=Beijing')
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: new AmapError('AMAP_KEY_INVALID').message, code: 'AMAP_KEY_INVALID' })
})

test('standalone server serves dist and album files and rejects escapes from both roots', async t => {
  const root = await temporary(t), distDir = path.join(root, 'dist'), outputDir = path.join(root, 'output')
  await mkdir(distDir)
  await mkdir(path.join(outputDir, 'lake'), { recursive: true })
  await writeFile(path.join(distDir, 'index.html'), 'map')
  await writeFile(path.join(outputDir, 'lake/index.html'), 'album')
  await writeFile(path.join(root, 'private.txt'), 'private')
  const base = await listen(t, createHttpServer({ distDir, outputDir }))
  assert.equal(await (await fetch(base)).text(), 'map')
  const album = await fetch(base + '/output/lake/index.html')
  assert.equal(await album.text(), 'album')
  assert.match(album.headers.get('content-type'), /text\/html/)
  for (const prefix of ['', '/output']) {
    assert.equal((await fetch(base + prefix + '/..%2fprivate.txt')).status, 404)
    assert.equal((await fetch(base + prefix + '/..%5cprivate.txt')).status, 404)
  }
})
