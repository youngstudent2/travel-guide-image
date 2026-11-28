import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { renderGuide, renderGuideFromFile } from '../scripts/render-guide.js'

const hangzhou = fileURLToPath(new URL('../trips/hangzhou-westlake/trip.json', import.meta.url))
const longFlatTrip = {
  id: 'long-flat-demo',
  title: '九站长日平铺示例',
  days: [{
    title: '从早市到夜市',
    points: [
      { name: '酒店起点', lon: 109.4026, lat: 24.3151, time: '08:30', note: '一楼集合出发。' },
      { name: '早市', lon: 109.4044, lat: 24.3143, time: '08:45', transport: '建议步行 · 3 分钟', note: '逛早市买小吃。' },
      { name: '老字号粉店', lon: 109.4042, lat: 24.3144, time: '10:00', transport: '建议步行', note: '吃一碗热粉。' },
      { name: '酒店起点', lon: 109.4026, lat: 24.3151, time: '11:30', transport: '建议步行 · 3 分钟', note: '回房午休。' },
      { name: '江边公园入口', lon: 109.4100, lat: 24.3050, time: '15:30', transport: '建议步行过江 · 20 分钟', note: '步行过桥。' },
      { name: '山顶观景台', lon: 109.4094, lat: 24.3029, time: '16:30', transport: '建议步行登山', note: '看城市全景。' },
      { name: '晚饭老店', lon: 109.4252, lat: 24.3176, time: '19:00', transport: '建议打车 · 13 分钟', note: '吃当地特色菜。' },
      { name: '古镇江岸', lon: 109.4232, lat: 24.3181, time: '20:15', transport: '建议步行 · 4 分钟', note: '逛夜市吹江风。' },
      { name: '酒店起点', lon: 109.4026, lat: 24.3151, time: '21:45', transport: '建议打车 · 20 分钟', note: '打车回住处。' },
    ],
  }],
}
const offline = { fetchTiles:false, fetchRoutes:false, fetchPhotos:false, skipImages:true }
const malicious = '<script>alert("假站")</script>'
const stops = [
  { name:'长街起点', shortName:'长街', lon:120, lat:30, rating:0, time:'09:00', note:'从东门集合。' },
  { name:'溪边', lon:120.012, lat:30.003, transport:'建议打车' },
  { name:'车站', lon:120.025, lat:30.003, transport:'建议公交' },
]
const photo = { url:'https://photos.example.test/lake.png', caption:'桥与溪流', credit:'摄影：林 & 江', position:'25% 70%' }
const authored = { id:'cards', title:'沿溪散步', days:[
  { title:'过溪', date:'2026-11-28', points:[{ ...stops[0], name:'另存的平面行程' }], cards:[
    { period:'清晨', title:malicious, intro:'桥下的水声。', points:stops, photos:[photo], notes:['穿过石桥。', malicious] },
    { period:'下午', title:'沿溪回程', mode:'line', points:[stops[2], { ...stops[0], name:malicious, transport:'步行' }] },
  ] },
  { title:'休整', points:[] },
] }

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'travel-render-'))
  t.after(() => rm(dir, { recursive:true, force:true }))
  return dir
}

const articles = html => [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)].map(m => m[1])
const crumbNames = html => [...html.match(/<div class="order">([\s\S]*?)<\/div>/)[1].matchAll(/<span>(.*?)<\/span>/g)].map(m => m[1])

test('flat trips preserve every leg, field notes, and shared anchors without network access', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('offline export fetched an asset'))
  const dir = await workspace(t)
  const longFlatPath = join(dir, 'long-flat.json')
  await writeFile(longFlatPath, JSON.stringify(longFlatTrip), 'utf8')
  for (const path of [hangzhou, longFlatPath]) {
    const trip = JSON.parse(await readFile(path, 'utf8'))
    const result = await renderGuideFromFile(path, { ...offline, outputDir:join(dir, trip.id) })
    assert.deepEqual(result.dayImages, [])
    assert.deepEqual(result.cardImages, [])
    const html = await readFile(result.htmlPath, 'utf8')
    assert.doesNotMatch(html, /NaN|Infinity|<image |<img /)
    const sheets = [...html.matchAll(/<section class="day-sheet"[^>]*>([\s\S]*?)<\/section>/g)]
    assert.equal(sheets.length, trip.days.length)
    for (const [i, day] of trip.days.entries()) {
      const cards = articles(sheets[i][1])
      if (day.points.length <= 6) assert.equal(cards.length, 1)
      else assert.ok(cards.length >= 2 && cards.length <= 3)
      const itinerary = []
      for (const [j, card] of cards.entries()) {
        const names = crumbNames(card)
        if (j > 0) assert.equal(names[0], itinerary.at(-1))
        itinerary.push(...names.slice(j ? 1 : 0))
      }
      assert.deepEqual(itinerary, day.points.map(p => p.shortName || p.name))
      for (const p of day.points) assert.ok(sheets[i][1].includes(p.note))
    }
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('authored cards keep editorial copy, page numbers and scoped transport keys; all text is escaped', async t => {
  const result = await renderGuide(authored, { ...offline, outputDir:await workspace(t) })
  const html = await readFile(result.htmlPath, 'utf8')
  const [first, second, empty] = articles(html)
  assert.match(first, /第 1\/2 张/)
  assert.match(second, /第 2\/2 张/)
  assert.match(first, /星期六/)
  assert.match(first, /打车 1 段 · 公交 1 段/)
  assert.match(first, /&lt;script&gt;alert\(&quot;假站&quot;\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert|另存的平面行程|NaN|undefined|Infinity/)
  assert.doesNotMatch(first, /从东门集合|<img /)
  assert.match(second, /评分 0\/5/)
  assert.deepEqual([first, second, empty].map(card => [...card.matchAll(/class="key" data-kind="([^"]+)"/g)].map(m => m[1])),
    [['taxi', 'transit'], ['walk'], []])
  for (const card of [first, second, empty]) {
    assert.match(card, /<g class="real">/)
    assert.match(card, /<g class="direct">/)
  }
  assert.match(first, /<text[^>]*>打车<\/text>/)
  assert.match(first, /<text[^>]*>公交<\/text>/)
  assert.match(first, /<g class="pin"[^>]+><title>长街起点<\/title>/)
})

test('single, coincident, dateline and distant stops have finite projections and unique pins', async t => {
  const p = { ...stops[0], lon:179.999 }
  const days = [[p], [p, { ...p, name:'回集合点' }], [p, { ...p, lon:-179.999 }], [p, { ...p, lon:10 }]]
    .map(points => ({ points }))
  const result = await renderGuide({ ...authored, days }, { ...offline, outputDir:await workspace(t) })
  const cards = articles(await readFile(result.htmlPath, 'utf8'))
  assert.deepEqual(cards.map(c => Number(c.match(/data-zoom="(\d+)"/)[1])), [15, 16, 17, 10])
  assert.deepEqual(cards.map(c => [...c.matchAll(/class="pin"/g)].length), [1, 1, 2, 2])
  for (const card of cards) {
    assert.doesNotMatch(card, /NaN|Infinity/)
    for (const match of card.matchAll(/class="pin" transform="translate\(([-\d.]+) ([-\d.]+)\)/g)) {
      assert.ok(+match[1] >= 54 && +match[1] <= 592 && +match[2] >= 46 && +match[2] <= 334)
    }
  }
})

test('route vertices, tile grid, bounded fetches, photo cache and provider fallback', async t => {
  const dir = await workspace(t)
  const env = { TILE_URL:'https://tiles.example.test/{z}/{x}/{y}.png', WALK_ROUTE_URL:'https://routes.example.test/foot/',
    TILE_ATTRIBUTION:'© Test & OSM' }
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key]
    process.env[key] = value
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old })
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4XkAAAAASUVORK5CYII=', 'base64')
  let active = 0, peak = 0, tiles = 0, photos = 0, routes = 0
  t.mock.method(globalThis, 'fetch', async url => {
    const { hostname, pathname } = new URL(url)
    if (hostname === 'photos.example.test') { photos++; return new Response(png) }
    if (hostname === 'routes.example.test') {
      routes++
      assert.match(pathname, /120\.000000,30\.000000;120\.012000,30\.003000/)
      return Response.json({ code:'Ok', routes:[{ legs:stops.slice(1).map((p, i) => ({
        steps:[{ geometry:{ coordinates:[[stops[i].lon, stops[i].lat], [p.lon, p.lat + .004], [p.lon, p.lat]] } }],
      })) }] })
    }
    assert.equal(hostname, 'tiles.example.test')
    assert.match(pathname, /^\/\d+\/\d+\/\d+\.png$/)
    tiles++; active++; peak = Math.max(peak, active)
    await new Promise(r => setTimeout(r, 5))
    active--
    return new Response(png)
  })
  const card = { ...authored.days[0].cards[0], photos:[photo, { ...photo, url:photo.url + '?view=2' }] }
  const trip = { ...authored, days:[{ cards:[card] }] }
  const opts = { outputDir:join(dir, 'atlas'), cacheDir:join(dir, 'cache'), skipImages:true }
  const result = await renderGuide(trip, opts)
  const html = await readFile(result.htmlPath, 'utf8')
  assert.equal(routes, 1)
  assert.equal(peak, 4)
  assert.ok(tiles >= 6)
  assert.equal((html.match(/<image href="data:image\/png;base64,/g) || []).length, tiles)
  assert.equal((html.match(/data-geometry="osrm"/g) || []).length, 2)
  assert.match(html, /<div class="hero duo">/)
  assert.match(html, /object-position:25% 70%/)
  assert.match(html, /林 &amp; 江/)
  assert.match(html, /© Test &amp; OSM/)
  assert.doesNotMatch(html, /https:\/\/(tiles|photos|routes)\.example/)
  const originalCount = tiles
  await renderGuide(trip, opts)
  assert.equal(tiles, originalCount)
  assert.equal(photos, 2)
  globalThis.fetch.mock.mockImplementation(async () => { throw new Error('offline') })
  process.env.WALK_ROUTE_URL += 'unavailable/'
  await renderGuide(trip, { ...opts, cacheDir:join(dir, 'empty') })
  const fallback = await readFile(result.htmlPath, 'utf8')
  assert.match(fallback, /直线示意/)
  assert.doesNotMatch(fallback, /<image |<figure |data-geometry="osrm"/)
})

test('headless export decodes at retina width, stitches all cards, and the offline atlas navigates and prints', async t => {
  const dir = await workspace(t)
  let browser
  for (const channel of ['chrome', 'msedge', undefined]) {
    try { browser = await chromium.launch({ channel }); break } catch { /* Try next installed browser. */ }
  }
  assert.ok(browser, 'A Chromium browser is required for output verification')
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport:{ width:390, height:844 }, offline:true })
  for (const format of ['jpg', 'png']) {
    const result = await renderGuide(authored, { ...offline, skipImages:false, format, outputDir:join(dir, format) })
    assert.equal(result.dayImages.length, 2)
    assert.equal(result.cardImages.length, 3)
    const sizes = []
    for (const file of [...result.dayImages, ...result.cardImages]) {
      const bytes = await readFile(file)
      assert.ok(bytes.length > 1000 && file.endsWith('.' + format))
      assert.equal(bytes.subarray(0, 2).toString('hex'), format === 'png' ? '8950' : 'ffd8')
      const size = await page.evaluate(async data => {
        const img = new Image()
        img.src = data
        await img.decode()
        return [img.naturalWidth, img.naturalHeight]
      }, 'data:image/' + (format === 'jpg' ? 'jpeg' : 'png') + ';base64,' + bytes.toString('base64'))
      assert.equal(size[0], 1360)
      sizes.push(size[1])
    }
    assert.ok(Math.abs(sizes[0] - sizes[2] - sizes[3]) <= 4, 'day one contains both cards edge to edge')
    assert.equal(sizes[1], sizes[4])
    await page.goto(pathToFileURL(result.htmlPath).href)
    const first = page.locator('.card').first()
    await page.getByRole('button', { name:'直线箭头' }).click()
    assert.equal(await first.locator('.direct').evaluate(e => getComputedStyle(e).display), 'inline')
    assert.equal(await first.locator('.real').evaluate(e => getComputedStyle(e).display), 'none')
    await page.getByRole('button', { name:'真实道路' }).click()
    assert.equal(await first.locator('.direct').evaluate(e => getComputedStyle(e).display), 'none')
    await page.getByRole('button', { name:'下一天' }).click()
    assert.equal(await page.locator('.day-sheet:visible').getAttribute('data-day'), '2')
    await page.getByRole('button', { name:'上一天' }).click()
    await page.getByLabel('选择行程日期').selectOption('2')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.emulateMedia({ media:'print' })
    assert.equal(await page.locator('.day-sheet:visible').count(), 2)
    assert.equal(await page.locator('nav').isVisible(), false)
    await page.emulateMedia({ media:'screen' })
  }
})
