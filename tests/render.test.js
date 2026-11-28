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
  { name:'长街起点', shortName:'长街', lon:120, lat:30, rating:0, budget:'预计 <20 元', time:'09:00', note:'从东门集合。' },
  { name:'溪边', lon:120.012, lat:30.003, transport:'建议打车' },
  { name:'车站', lon:120.025, lat:30.003, transport:'建议公交' },
]
const photo = { url:'https://photos.example.test/lake.png', caption:'桥与「溪流」 <清晨>', credit:'摄影：林 & 江', position:'25% 70%' }
const authored = { id:'cards', title:'沿溪散步', days:[
  { title:'过溪', date:'2026-11-28', subtitle:'沿岸 <慢走>', morningNote:'带水 & 雨具', points:[{ ...stops[0], name:'另存的平面行程' }], cards:[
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

async function openBrowser(t) {
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      const browser = await chromium.launch({ channel })
      t.after(() => browser.close())
      return browser
    } catch { /* Try the next installed Chromium. */ }
  }
  assert.fail('A Chromium browser is required for output verification')
}

const articles = html => [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)].map(m => m[1])
const stopNames = html => [...html.matchAll(/<strong class="stop-name"><span class="badge"[^>]*>[^<]+<\/span>(.*?)<\/strong>/g)].map(m => m[1])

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
    assert.doesNotMatch(html, /NaN|Infinity|<image |<img |class="credit"|class="order"/)
    const sheets = [...html.matchAll(/<section class="day-sheet"[^>]*>([\s\S]*?)<\/section>/g)]
    assert.equal(sheets.length, trip.days.length)
    for (const [i, day] of trip.days.entries()) {
      const cards = articles(sheets[i][1])
      if (day.points.length <= 6) assert.equal(cards.length, 1)
      else assert.ok(cards.length >= 2 && cards.length <= 3)
      const itinerary = []
      for (const [j, card] of cards.entries()) {
        const names = stopNames(card)
        if (j > 0) assert.equal(names[0], itinerary.at(-1))
        itinerary.push(...names.slice(j ? 1 : 0))
      }
      assert.deepEqual(itinerary, day.points.map(p => p.name))
      for (const p of day.points) assert.ok(sheets[i][1].includes(p.note))
    }
  }
  assert.equal(globalThis.fetch.mock.callCount(), 0)
})

test('authored cards keep editorial copy, page numbers and scoped transport keys; all text is escaped', async t => {
  const result = await renderGuide(authored, { ...offline, outputDir:await workspace(t) })
  const html = await readFile(result.htmlPath, 'utf8')
  const [first, second, empty] = articles(html)
  assert.match(first, /class="card-period">清晨<\/span>/)
  assert.match(first, /class="card-index">1 \/ 2<\/span>/)
  assert.match(second, /class="card-period">下午<\/span>沿溪回程/)
  assert.match(second, /class="card-index">2 \/ 2<\/span>/)
  assert.equal(html.match(/<header class="masthead">/g).length, 2)
  assert.match(html, /第 1 天 · 11月28日星期六/)
  assert.match(html, /步行 1 段 · 打车 1 段 · 公交 1 段/)
  assert.match(html, /沿岸 &lt;慢走&gt;/)
  assert.match(html, /出发提醒<\/strong>带水 &amp; 雨具/)
  assert.doesNotMatch(first + second, /星期六|带水|第 1 天|class="credit"/)
  assert.match(first, /打车 1 段 · 公交 1 段/)
  assert.match(first, /&lt;script&gt;alert\(&quot;假站&quot;\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert|另存的平面行程|NaN|undefined|Infinity/)
  assert.doesNotMatch(first, /从东门集合|<img /)
  assert.match(second, /class="pill rating">0 分/)
  assert.match(first, /预计 &lt;20 元/)
  assert.equal(first.match(/class="pill rating"/g).length, 1)
  assert.deepEqual([first, second, empty].map(card => [...card.matchAll(/class="key" data-kind="([^"]+)"/g)].map(m => m[1])),
    [['taxi', 'transit'], ['walk'], []])
  for (const card of [first, second]) {
    assert.doesNotMatch(card, /<g class="real">|stroke-dasharray/)
    assert.match(card, /<g class="direct">/)
  }
  assert.match(empty, /本时段暂无站点/)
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
  assert.deepEqual([...cards[1].matchAll(/class="badge"[^>]*>([^<]+)/g)].map(m => m[1]), ['起', '起'])
  assert.doesNotMatch(cards[1], /rotate\(/)
  for (const card of cards) {
    assert.doesNotMatch(card, /NaN|Infinity/)
    for (const match of card.matchAll(/class="pin" transform="translate\(([-\d.]+) ([-\d.]+)\)/g)) {
      assert.ok(+match[1] >= 32 && +match[1] <= 572 && +match[2] >= 26 && +match[2] <= 330)
    }
  }
})

test('straight legs have one terminal arrow in the travel direction and clear midpoint pills only on long transfers', async t => {
  const start = { name:'集合', lon:120, lat:30 }
  const end = { name:'终点', lon:120.05, lat:30, transport:'公交' }
  const cards = [
    { points:[start, { ...end, lon:120.007, name:'短途', transport:'打车' }, end] },
    { points:[start, { ...end, transport:'打车' }, { ...end, lon:120.025, name:'折返', transport:'步行' }] },
    { points:stops },
  ]
  const result = await renderGuide({ ...authored, days:[{ cards }] }, { ...offline, outputDir:await workspace(t) })
  const browser = await openBrowser(t)
  const page = await browser.newPage({ offline:true })
  await page.goto(pathToFileURL(result.htmlPath).href)
  const measures = await page.locator('.map-frame svg').evaluateAll(maps => maps.map(map => {
    const legs = [...map.querySelectorAll('.direct polyline:nth-child(2)')]
    const arrows = [...map.querySelectorAll('.direct > path')]
    const obstacles = [...map.querySelectorAll('.pin,.direct > path,svg > g:last-child > text')]
    const pills = [...map.querySelectorAll('.direct rect')].map(rect => {
      const box = rect.getBoundingClientRect()
      return {
        label:rect.nextElementSibling.textContent,
        x:rect.parentNode.transform.baseVal.getItem(0).matrix.e + rect.width.baseVal.value / 2,
        collides:obstacles.some(el => {
          const other = el.getBoundingClientRect()
          return box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom
        }),
      }
    })
    return { arrowCount:arrows.length, pills, legs:legs.map((line, i) => {
      const [a, b] = line.points
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy)
      const transform = arrows[i].transform.baseVal
      const { e:x, f:y } = transform.getItem(0).matrix
      return { length, midpoint:(a.x + b.x) / 2, distanceToB:Math.hypot(b.x - x, b.y - y),
        crossTrack:Math.abs(dx * (y - a.y) - dy * (x - a.x)) / length,
        angleError:Math.abs(transform.getItem(1).angle - Math.atan2(dy, dx) * 180 / Math.PI) }
    }) }
  }))
  for (const { arrowCount, legs, pills } of measures) {
    assert.equal(arrowCount, legs.length)
    for (const leg of legs) {
      assert.ok(leg.crossTrack < .02 && leg.angleError < .02, 'arrow is on the straight vector and points toward B')
      assert.ok(leg.distanceToB >= 8 && leg.distanceToB <= 52.02 && leg.distanceToB < leg.length / 2)
    }
    for (const pill of pills) {
      assert.equal(pill.collides, false)
      assert.ok(legs.some(leg => leg.length >= 78 && Math.abs(pill.x - leg.midpoint) < .02))
    }
  }
  assert.ok(measures[0].legs[0].length < 78)
  assert.deepEqual(measures.map(m => m.pills.map(p => p.label)), [['公交'], [], ['打车', '公交']])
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
      assert.match(pathname, /120\.000000,30\.000000;120\.012000,30\.003000$/)
      return Response.json({ code:'Ok', routes:[{ legs:[{
        steps:[{ geometry:{ coordinates:[[120, 30], [120.006, 30.007], [120.012, 30.003]] } }],
      }] }] })
    }
    assert.equal(hostname, 'tiles.example.test')
    assert.match(pathname, /^\/\d+\/\d+\/\d+\.png$/)
    tiles++; active++; peak = Math.max(peak, active)
    await new Promise(r => setTimeout(r, 5))
    active--
    return new Response(png)
  })
  const card = { ...authored.days[0].cards[0], points:[stops[0], { ...stops[1], transport:'步行' }, stops[2]],
    photos:[photo, { ...photo, url:photo.url + '?view=2' }] }
  const trip = { ...authored, days:[{ cards:[card, authored.days[0].cards[1]] }] }
  const opts = { outputDir:join(dir, 'atlas'), cacheDir:join(dir, 'cache'), skipImages:true }
  const result = await renderGuide(trip, opts)
  const html = await readFile(result.htmlPath, 'utf8')
  assert.equal(routes, 1)
  assert.equal(peak, 4)
  assert.ok(tiles >= 6)
  assert.ok((html.match(/<image href="data:image\/png;base64,/g) || []).length >= tiles)
  assert.equal((html.match(/data-geometry="osrm"/g) || []).length, 1)
  assert.match(html, /<div class="hero duo">/)
  assert.match(html, /object-position:25% 70%/)
  assert.match(html, /alt="桥与「溪流」 &lt;清晨&gt;"/)
  assert.match(html, /© Test &amp; OSM/)
  assert.equal((html.match(/© Test &amp; OSM/g) || []).length, 1)
  assert.doesNotMatch(html, /https:\/\/(tiles|photos|routes)\.example/)
  const browser = await openBrowser(t)
  const page = await browser.newPage({ offline:true })
  await page.goto(pathToFileURL(result.htmlPath).href)
  const first = page.locator('.card').first()
  assert.equal(await first.locator('.direct').isVisible(), true)
  assert.equal(await first.locator('.real').isVisible(), false)
  assert.equal(await page.getByRole('button', { name:'直线实线' }).getAttribute('aria-pressed'), 'true')
  const direct = first.locator('.direct polyline:nth-child(2)')
  assert.deepEqual(await direct.evaluateAll(lines => lines.map(l => l.points.length)), [2, 2])
  assert.equal(await first.locator('.direct > path').count(), 2)
  await page.getByRole('button', { name:'步行路网' }).click()
  assert.equal(await first.locator('.real').isVisible(), true)
  assert.equal(await first.locator('.direct').isVisible(), false)
  assert.equal(await first.locator('.real > path').count(), 2)
  assert.ok(await first.locator('.real polyline').first().evaluate(l => l.points.length > 2))
  assert.equal(await page.locator('.card').last().locator('.direct').isVisible(), true)
  await page.getByRole('button', { name:'直线实线' }).click()
  assert.equal(await first.locator('.direct').isVisible(), true)
  const originalCount = tiles
  await renderGuide(trip, opts)
  assert.equal(tiles, originalCount)
  assert.equal(photos, 2)
  globalThis.fetch.mock.mockImplementation(async () => { throw new Error('offline') })
  process.env.WALK_ROUTE_URL += 'unavailable/'
  await renderGuide(trip, { ...opts, cacheDir:join(dir, 'empty') })
  const fallback = await readFile(result.htmlPath, 'utf8')
  assert.doesNotMatch(fallback, /<image |<figure |data-geometry="osrm"|class="day-foot"/)
})

test('headless export decodes at retina width, stitches all cards, and the offline atlas navigates and prints', async t => {
  const dir = await workspace(t)
  const browser = await openBrowser(t)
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
    await page.setViewportSize({ width:720, height:1000 })
    await page.goto(pathToFileURL(result.htmlPath).href)
    const masthead = page.locator('.day-sheet:visible .masthead')
    assert.ok(Math.abs(sizes[0] - sizes[2] - sizes[3] - 2 * (await masthead.boundingBox()).height) <= 5)
    assert.equal(await page.getByRole('button', { name:'步行路网' }).isDisabled(), true)
    await page.getByRole('button', { name:'下一天' }).click()
    assert.equal(await page.locator('.day-sheet:visible').getAttribute('data-day'), '2')
    assert.ok(Math.abs(sizes[1] - sizes[4] - 2 * (await masthead.boundingBox()).height) <= 3)
    await page.setViewportSize({ width:390, height:844 })
    await page.getByRole('button', { name:'上一天' }).click()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.getByLabel('选择行程日期').selectOption('2')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.emulateMedia({ media:'print' })
    assert.equal(await page.locator('.day-sheet:visible').count(), 2)
    assert.equal(await page.locator('nav').isVisible(), false)
    await page.emulateMedia({ media:'screen' })
  }
})
