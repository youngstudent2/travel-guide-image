import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { amapCenter, amapNearbyUrl } from '../shared/amap.js'
import { coordinate, meters, orderedCoords } from '../shared/geo.js'
import { layoutMapLabels } from '../shared/map-labels.js'
import { routeArrows } from '../shared/route-arrows.js'
import { classifyTransport, legTransports, TRANSPORT_STYLES, transportStyle, usedTransportStyles } from '../shared/transport.js'
import {
  isValidTripId, normalizeMode, normalizeTrip, slugifyTripId,
  validateTrip, ROUTE_MODES, VALID_CATEGORIES, VALID_MODES,
} from '../shared/trip-schema.js'
import { DEFAULT_ENV_PATH, loadEnv, parseDotEnv, readEnvValue } from '../server/env.js'

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

const schema = readJson('../schemas/trip.schema.json')
const checkSchema = new AjvJsonSchemaValidator().getValidator(schema)
const start = { lon: 120.1316647, lat: 30.2547684 }
const minimal = () => ({
  id: 'lake', title: '西湖', days: [{ points: [{ name: '湖边', ...start }] }],
})

test('coordinates include the map edges and exclude non-finite or non-numeric input', () => {
  for (const sign of [-1, 1]) {
    assert.ok(coordinate(sign * 180, sign * 85.05112878))
    assert.equal(coordinate(sign * 180.000001, 0), false)
    assert.equal(coordinate(0, sign * 85.05112879), false)
  }
  for (const value of [NaN, Infinity, '0', null]) {
    assert.equal(coordinate(value, 0), false)
    assert.equal(coordinate(0, value), false)
  }
})

test('meters gives symmetric great-circle distances, including across the date line', () => {
  const a = { lon: 179.5, lat: 0 }, b = { lon: -179.5, lat: 0 }
  assert.equal(meters(a, a), 0)
  assert.ok(Math.abs(meters(a, b) - 111195) < 1)
  assert.equal(meters(a, b), meters(b, a))
})

test('orderedCoords uses longitude first, six decimals and visiting order', () => {
  assert.equal(orderedCoords([]), '')
  assert.equal(orderedCoords([start, { lon: -3, lat: 0 }]), '120.131665,30.254768;-3.000000,0.000000')
})

test('transport classification and styles follow the primary recommendation', () => {
  for (const [text, kind] of [
    ['建议步行过江 · 1.76 公里（也可打车）', 'walk'],
    ['建议打车 · 3.15 公里', 'taxi'],
    ['建议地铁 1 号线', 'transit'],
    ['', 'walk'],
  ]) {
    assert.equal(classifyTransport(text), kind)
    assert.equal(transportStyle(text), TRANSPORT_STYLES[kind])
    assert.equal(transportStyle(kind), TRANSPORT_STYLES[kind])
  }
})

test('leg styles use arrival stops and the legend keeps first-use order', () => {
  const { walk, taxi, transit } = TRANSPORT_STYLES
  const points = ['步行', '公交', '打车', '地铁', ''].map(transport => ({ transport }))
  assert.deepEqual(legTransports(points), [transit, taxi, transit, walk])
  assert.deepEqual(usedTransportStyles(points), [transit, taxi, walk])
  for (const noLegs of [[], [{ transport: '打车' }]]) {
    assert.deepEqual(legTransports(noLegs), [])
    assert.deepEqual(usedTransportStyles(noLegs), [walk])
  }
})

test('every transport uses solid SVG and canvas strokes in both map modes', () => {
  for (const style of Object.values(TRANSPORT_STYLES)) {
    assert.equal(style.dashArray, null)
    assert.equal(style.lineDashArray, null)
    assert.deepEqual(style.canvasDash, [])
    assert.deepEqual(style.lineCanvasDash, [])
  }
})

test('Amap centers use GCJ-02 inside China and preserve overseas coordinates', () => {
  assert.deepEqual(amapCenter(start), ['120.136419', '30.252474'])
  assert.deepEqual(amapCenter({ lon: -74, lat: 40.7 }), ['-74.000000', '40.700000'])
})

test('Amap nearby links encode keywords without exposing a key parameter', () => {
  const keyword = '茶馆 & 咖啡#湖畔'
  const url = new URL(amapNearbyUrl(start, keyword))
  assert.equal(url.origin + url.pathname, 'https://www.amap.com/ssr/embed/search')
  assert.equal(url.searchParams.get('keyword'), keyword)
  assert.deepEqual(['lng', 'lat'].map(k => url.searchParams.get(k)), amapCenter(start))
  assert.equal(url.searchParams.has('key'), false)
})

test('a road crossing the preferred label position moves the entire label clear', () => {
  const point = { x: 100, y: 90, w: 50, h: 18 }
  const road = [[{ x: 0, y: 90 }, { x: 240, y: 90 }]]
  const [preferred] = layoutMapLabels([point], 240, 180)
  assert.ok(preferred.y < 90 && preferred.y + preferred.h > 90)
  const [label] = layoutMapLabels([point], 240, 180, 5, road)
  assert.ok(label.y + label.h <= 83 || label.y >= 97)
  assert.ok(label.x >= 5 && label.x + label.w <= 235)
  assert.ok(label.y >= 5 && label.y + label.h <= 175)
})

test('each direction of a return trip has one arrow just before its own arrival', () => {
  const a = { x: 30, y: 70 }, b = { x: 260, y: 70 }
  const paths = [[a, b], [b, a]]
  const arrows = routeArrows(paths)
  assert.deepEqual(arrows.map(arrow => arrow.leg), [0, 1])
  for (const arrow of arrows) {
    const [departure, arrival] = paths[arrow.leg]
    assert.equal(arrow.y, arrival.y)
    assert.ok(arrow.x > a.x && arrow.x < b.x)
    assert.ok(Math.abs(arrow.x - arrival.x) < Math.abs(arrow.x - departure.x))
    assert.equal(Math.abs(arrow.angle), arrow.leg * 180)
  }
})

test('a bent leg uses the arrival segment and keeps one arrow even under a label', () => {
  const path = [[{ x: 40, y: 55 }, { x: 160, y: 55 }, { x: 160, y: 180 }]]
  const label = { x: 145, y: 157, w: 30, h: 25 }
  const arrows = routeArrows(path, { labels: [label] })
  assert.equal(arrows.length, 1)
  const [arrow] = arrows
  assert.equal(arrow.angle, 90)
  assert.equal(arrow.x, 160)
  assert.ok(arrow.y > 117.5 && arrow.y + 8.5 * arrow.scale <= label.y)
  assert.equal(routeArrows(path, { labels: [{ x: 0, y: 0, w: 200, h: 200 }] }).length, 1)
})

test('repeated points preserve direction and zero-length legs yield no arrows', () => {
  const a = { x: 40, y: 40 }, b = { x: 40, y: 180 }
  const expected = routeArrows([[a, b]])
  assert.equal(expected.length, 1)
  assert.equal(expected[0].angle, 90)
  assert.deepEqual(routeArrows([[a, a, b, b]]), expected)
  assert.deepEqual(routeArrows([[], [a], [a, a]]), [])
})

function tempEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trip-env-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, '.env')
}

test('dotenv parses LF and CRLF, exports, quotes, escapes and comments', () => {
  const lines = [
    '', ' # ignore', ' export A = one # after value', 'EMPTY=',
    "SINGLE='  literal \\n # text  ' # trailing",
    String.raw`DOUBLE="line\nquote\"slash\\end # inside" # trailing`,
    'MISSING_EQUALS', 'BAD-KEY=value', 'A=last', 'COLOR=blue # sky',
  ]
  for (const newline of ['\n', '\r\n']) {
    assert.deepEqual(parseDotEnv(lines.join(newline)), {
      A: 'last', EMPTY: '', SINGLE: '  literal \\n # text  ',
      DOUBLE: 'line\nquote"slash\\end # inside', COLOR: 'blue',
    })
  }
  assert.equal(DEFAULT_ENV_PATH, fileURLToPath(new URL('../.env', import.meta.url)))
})

test('loadEnv preserves explicit shell values and fills missing and empty entries', t => {
  const key = 'TRIP_TEST_SHELL_' + process.pid
  const original = process.env[key]
  t.after(() => {
    if (original === undefined) delete process.env[key]
    else process.env[key] = original
  })
  const envPath = tempEnv(t)
  writeFileSync(envPath, key + '=file\n')
  process.env[key] = 'shell'
  assert.deepEqual(loadEnv({ envPath }), { [key]: 'file' })
  assert.equal(process.env[key], 'shell')
  process.env[key] = ''
  loadEnv({ envPath })
  assert.equal(process.env[key], 'file')
  const isolated = {}
  loadEnv({ envPath, targetEnv: isolated })
  assert.deepEqual(isolated, { [key]: 'file' })
})

test('readEnvValue sees fresh disk values and uses trimmed shell overrides first', t => {
  const envPath = tempEnv(t)
  const env = { KEY: '  ' }
  assert.equal(readEnvValue('KEY', { envPath, env }), '')
  assert.deepEqual(loadEnv({ envPath, targetEnv: env }), {})
  for (const value of ['first', 'second']) {
    writeFileSync(envPath, `KEY="  ${value}  "`)
    assert.equal(readEnvValue('KEY', { envPath, env }), value)
  }
  env.KEY = '  shell  '
  assert.equal(readEnvValue('KEY', { envPath, env }), 'shell')
  assert.equal(readEnvValue('MISSING', { envPath, env }), '')
  rmSync(envPath)
  delete env.KEY
  assert.equal(readEnvValue('KEY', { envPath, env }), '')
})

test('trip IDs are ASCII slugs and slugification always produces a bounded safe ID', () => {
  for (const id of ['../evil', 'A', '-a', 'a/b', 'a\\b', 'a'.repeat(65), 'x\n', null]) {
    assert.equal(isValidTripId(id), false)
  }
  assert.equal(slugifyTripId('  Café / WEST Lake!  '), 'cafe-west-lake')
  assert.equal(slugifyTripId('A'.repeat(100)), 'a'.repeat(64))
  assert.match(slugifyTripId('西湖'), /^trip-[a-z0-9]+$/)
  assert.ok(isValidTripId('a'.repeat(64)))
})

test('minimal trips acquire stable IDs and complete defaults without changing the input', () => {
  const raw = minimal()
  const normalized = normalizeTrip(raw)
  assert.deepEqual(normalized, {
    version: 1, id: 'lake', title: '西湖', destination: '', summary: '', active: 'day-1',
    days: [{
      id: 'day-1', date: '', title: '', subtitle: '', mode: 'walk', morningTitle: '', morningNote: '', cards: [],
      points: [{
        id: 'day-1-p0', name: '湖边', ...start, address: '', time: '', budget: '',
        transport: '', note: '', highlight: false, category: 'other', shortName: '', rating: null,
      }],
    }],
  })
  assert.deepEqual(raw, minimal())
  assert.deepEqual(normalizeTrip(normalized), normalized)
})

test('legacy mode, generated IDs and active-day fallback work across days', () => {
  const raw = minimal()
  raw.days[0].id = 'arrival'
  assert.deepEqual(VALID_MODES, ['walk', 'line'])
  assert.deepEqual(VALID_MODES, schema.$defs.mode.enum)
  assert.deepEqual(ROUTE_MODES, ['walk', 'drive', 'transit', 'line'])
  for (const mode of [undefined, 'road', 'drive', 'transit']) {
    raw.days[0].mode = mode
    assert.equal(normalizeMode(mode), 'walk')
    assert.ok(checkSchema(raw).valid)
    assert.equal(normalizeTrip(raw).days[0].mode, 'walk')
  }
  assert.equal(normalizeMode('teleport'), 'teleport')
  raw.days.push({ points: [{ id: 'pier', name: '码头', ...start }] })
  raw.active = 'day-2'
  const trip = normalizeTrip(raw)
  assert.equal(trip.days[0].points[0].id, 'arrival-p0')
  assert.equal(trip.days[1].points[0].id, 'pier')
  assert.equal(trip.active, 'day-2')
  raw.active = 'missing'
  assert.equal(normalizeTrip(raw).active, 'arrival')
})

test('JSON Schema and runtime agree on required fields, bounds, types and enums', () => {
  function check(raw, valid) {
    assert.equal(checkSchema(raw).valid, valid)
    assert.equal(validateTrip(raw).ok, valid)
  }
  const raw = minimal()
  const day = raw.days[0], point = day.points[0]
  for (const [object, values] of [
    [raw, { version: 1.5, id: '../evil', title: '', destination: 'x'.repeat(81), summary: 'x'.repeat(401), active: null }],
    [day, { id: 1, date: '2026-1-31', title: 'x'.repeat(121), subtitle: 'x'.repeat(201), mode: 'teleport',
      morningTitle: 'x'.repeat(81), morningNote: 'x'.repeat(401) }],
    [point, { id: false, name: '', address: 'x'.repeat(401), lon: 181, lat: 85.05112879, time: 'x'.repeat(41),
      budget: 'x'.repeat(81), transport: 'x'.repeat(81), note: 'x'.repeat(501), highlight: 1, category: 'restaurant' }],
  ]) {
    for (const [key, value] of Object.entries(values)) {
      const previous = object[key]
      object[key] = value
      check(raw, false)
      if (previous === undefined) delete object[key]
      else object[key] = previous
    }
  }
  for (const invalid of [null, [], {}, { ...raw, id: undefined }, { ...raw, days: [] },
    { ...raw, days: [{}] }, { ...raw, days: [{ points: [{ name: '湖' }] }] }]) check(invalid, false)
  for (const mode of VALID_MODES) {
    day.mode = mode
    check(raw, true)
    assert.equal(normalizeTrip(raw).days[0].mode, mode)
  }
  for (const category of VALID_CATEGORIES) {
    point.category = category
    check(raw, true)
  }
  day.date = '2026-11-28'
  point.transport = 5
  check(raw, false)
  point.transport = '🚕'.repeat(80)
  assert.equal(normalizeTrip(raw).days[0].points[0].transport, point.transport)
  raw.title = '🌳'.repeat(120)
  point.lon = -180
  point.lat = -85.05112878
  check(raw, true)
  check({ ...raw, title: raw.title + '🌳' }, false)
  day.points = Array(80).fill(point)
  check(raw, true)
  day.points.push(point)
  check(raw, false)
  day.points = []
  raw.days = Array(30).fill(day)
  check(raw, true)
  raw.days.push(day)
  check(raw, false)
})

test('validation reports all offending paths and normalization throws the same failures', () => {
  const raw = minimal()
  Object.assign(raw.days[0].points[0], { lon: '120', lat: NaN })
  raw.id = '../evil'
  const result = validateTrip(raw)
  assert.equal(result.ok, false)
  for (const path of ['trip.id', 'trip.days[0].points[0].lon', 'trip.days[0].points[0].lat']) {
    assert.ok(result.errors.some(message => message.startsWith(path + ':')), path)
  }
  assert.throws(() => normalizeTrip(raw), { message: result.errors.join('\n') })
})

test('card days flatten only shared boundaries and preserve both editorial and explicit flat stops', () => {
  const trip = minimal()
  const stop = trip.days[0].points[0]
  const pier = { ...stop, name: '码头', lon: 121, rating: 4.8, shortName: '渡口' }
  const joint = { ...pier, name: '上船', lon: 121.000004 }
  const photo = { url: 'assets/西湖 春景.jpg' }
  const morning = { period: '早市', intro: '沿湖吃早餐。', photos: [photo], mode: 'road', points: [stop, pier] }
  const evening = { id: 'ferry', points: [joint, joint, { ...stop, id: 'return' }],
    mode: 'line', mapSummary: '乘船', mapCaption: '末班船前抵达。', notes: ['上船前买票。'] }
  for (const flat of [{}, { points: [] }]) {
    trip.days = [{ ...flat, cards: [morning, evening, {}] }]
    const original = structuredClone(trip)
    assert.ok(checkSchema(trip).valid)
    const normalized = normalizeTrip(trip)
    const [day] = normalized.days
    assert.deepEqual(day.points.map(p => p.id), ['day-1-c1-p0', 'day-1-c1-p1', 'ferry-p1', 'return'])
    assert.deepEqual(day.cards[1].points.map(p => p.id), ['ferry-p0', 'ferry-p1', 'return'])
    assert.deepEqual(day.cards[0].photos, [{ ...photo, caption: '', position: '50% 50%', credit: '' }])
    assert.equal(day.cards[0].mode, 'walk')
    assert.equal(day.cards[1].mode, 'line')
    assert.equal(day.points[1].shortName, '渡口')
    assert.equal(day.points[1].rating, 4.8)
    assert.deepEqual(day.cards[2], { id: 'day-1-c3', title: '', period: '', intro: '', photos: [],
      mapSummary: '', mapCaption: '', notes: [], mode: 'walk', points: [] })
    assert.deepEqual(normalizeTrip(normalized), normalized)
    assert.deepEqual(trip, original)
  }
  trip.days[0].points = [stop]
  const [day] = normalizeTrip(trip).days
  assert.deepEqual(day.points.map(p => p.id), ['day-1-p0'])
  assert.equal(day.cards[1].points.length, 3)
})

test('card field bounds and safe photo locations agree with JSON Schema', () => {
  const trip = minimal()
  const point = trip.days[0].points[0]
  const photo = { url: 'assets/lake.jpg', position: '50% 45%' }
  const card = { points: [point], photos: [photo] }
  const day = { cards: [card] }
  trip.days = [day]
  function check(valid, label) {
    assert.equal(checkSchema(trip).valid, valid, 'schema: ' + label)
    assert.equal(validateTrip(trip).ok, valid, 'runtime: ' + label)
  }
  for (const [object, fields] of [
    [day, { cards: Array(9).fill({}) }],
    [card, { id: 5, period: 'x'.repeat(61), title: 'x'.repeat(121), intro: 'x'.repeat(401),
      photos: [photo, photo, photo], notes: Array(7).fill(''), mapSummary: 'x'.repeat(121),
      mapCaption: 'x'.repeat(241), mode: 'taxi', points: Array(31).fill(point) }],
    [photo, { caption: 'x'.repeat(81), credit: 'x'.repeat(161), position: 'x'.repeat(31) }],
    [point, { shortName: 'x'.repeat(41), rating: '5' }],
  ]) {
    for (const [key, value] of Object.entries(fields)) {
      const old = object[key]
      object[key] = value
      check(false, key)
      if (old === undefined) delete object[key]
      else object[key] = old
    }
  }
  for (const url of [undefined, '', 'file:///C:/foo', '//evil.example/a', 'javascript:alert(1)', 'https://',
    'trips/../.env', 'assets/nested/../../pic', 'assets/%2e%2e/pic', 'assets/..\\pic',
    'assets/', '/assets/lake.jpg', 'assets/..%20/private', 'https://user@/pic', 'https://example.org:99999/pic',
    'https://example.org/%xx', 'https://example.org/' + 'x'.repeat(481)]) {
    photo.url = url
    check(false, String(url))
  }
  for (const url of ['https://example.org/a?size=1200', 'http://example.org/a', 'trips/lake/照片.jpg',
    'assets/lake%20view.png', 'https://example.org/%E6%B9%96.jpg', 'assets/a.png']) {
    photo.url = url
    check(true, url)
  }
  for (const value of [-0.01, 0, 5, 5.01, null]) {
    point.rating = value
    check(value === null || (value >= 0 && value <= 5), 'rating')
  }
  card.notes = ['🌳'.repeat(321)]
  check(false, 'long note')
  card.notes = ['🌳'.repeat(320)]
  for (const mode of ['drive', 'transit', 'road']) {
    card.mode = mode
    check(true, mode)
    assert.equal(normalizeTrip(trip).days[0].cards[0].mode, 'walk')
  }
})

test('a maximum-size card day round-trips with all 240 flat stops', () => {
  const trip = minimal()
  trip.days = [{ cards: Array.from({ length: 8 }, (_, c) => ({
    points: Array.from({ length: 30 }, (_, p) => ({ name: '站', lon: c, lat: p })),
  })) }]
  const normalized = normalizeTrip(trip)
  assert.equal(normalized.days[0].points.length, 240)
  assert.ok(checkSchema(normalized).valid)
  assert.deepEqual(normalizeTrip(normalized), normalized)
})

test('West Lake demo validates and selects the bundled walking route in stop order', () => {
  const demo = readJson('../trips/hangzhou-westlake/trip.json')
  const sample = readJson('../src/sample-route.json')
  assert.equal(checkSchema(demo).valid, true)
  const normalized = normalizeTrip(demo)
  assert.deepEqual(normalized, { ...demo, days: demo.days.map(day => ({ ...day, cards: [],
    points: day.points.map(point => ({ ...point, shortName: '', rating: null })) })) })
  assert.equal(demo.id, 'hangzhou-westlake')
  assert.equal(demo.days.length, 1)
  const [day] = demo.days
  assert.equal(day.mode, 'walk')
  assert.deepEqual(day.points.map(({ lon, lat }) => [lon, lat]), [
    [120.1316647, 30.2547684], [120.1298095, 30.2547029],
    [120.1286767, 30.2521659], [120.1375385, 30.2349207],
  ])
  assert.equal(orderedCoords(day.points), sample.coords)
})
