import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildAlbumFromFile, buildAlbumHtml, buildAllAlbums, escapeHtml, renderDayRouteSvg,
} from '../scripts/build-album.js'
import { arrowGlyph } from '../shared/route-arrows.js'
import { TRANSPORT_STYLES } from '../shared/transport.js'

const demoPath = fileURLToPath(new URL('../trips/hangzhou-westlake/trip.json', import.meta.url))
const demo = JSON.parse(readFileSync(demoPath, 'utf8'))
const stop = { name: '渡口', lon: 179.9, lat: 60 }

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'field-guide-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('empty, single and coincident stops produce finite SVGs with named pins', () => {
  const empty = renderDayRouteSvg({ points: [] })
  assert.match(empty, /^<svg/)
  assert.match(empty, /尚未安排站点/)
  for (const points of [[stop], [stop, { ...stop, name: '回到渡口' }]]) {
    const svg = renderDayRouteSvg({ points }, { width: 500, height: 300 })
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/)
    assert.equal(svg.split('class="pin" transform="translate(250 150)"').length - 1, points.length)
    assert.ok(!svg.includes(arrowGlyph))
    for (const p of points) assert.ok(svg.includes(p.name))
  }
})

test('route geometry preserves aspect and local direction across the date line', () => {
  const points = [stop, { ...stop, lon: -179.9, name: '桥边' }, { ...stop, lon: -179.9, lat: 60.1, name: '车站' }]
  for (const mode of ['line', 'walk', 'drive', 'transit']) {
    const svg = renderDayRouteSvg({ mode, points })
    assert.doesNotMatch(svg, /stroke-dasharray/)
    assert.equal(svg.split('<polyline ').length - 1, 2)
    assert.equal(svg.split('<line ').length - 1, 3)
    assert.equal(svg.split(arrowGlyph).length - 1, 2)
    assert.match(svg, /rotate\(0\)/)
    assert.match(svg, /rotate\(-90\)/)
    const [a, b, c] = Array.from(svg.matchAll(/class="pin" transform="translate\(([\d.]+) ([\d.]+)\)"/g),
      match => ({ x: Number(match[1]), y: Number(match[2]) }))
    assert.ok(Math.abs((b.x - a.x) / (b.y - c.y) - 1) < 0.01)
    for (const p of points) assert.ok(svg.includes(p.name))
  }
})

test('demo album includes field notes, highlighted stops, map links, navigation and print layout', () => {
  const html = buildAlbumHtml(demo)
  assert.match(html, /^<!DOCTYPE html>/i)
  for (const text of [demo.title, demo.destination, demo.days[0].morningNote,
    ...demo.days[0].points.map(p => p.name), '选择行程日期', '全部天数', '← 上一天', '下一天 →',
    '打印 / 存为 PDF', 'window.print()', '@media print', '步行路线', '/?trip=' + demo.id]) {
    assert.ok(html.includes(text), text)
  }
  assert.equal(html.split('class="stop highlight"').length - 1, 3)
  const badges = Array.from(html.matchAll(/<span class="stop-transport" data-transport="walk">([^<]*)<\/span>/g), match => match[1])
  assert.deepEqual(badges, ['建议步行 · 约 3 分钟', '建议步行 · 约 5 分钟', '建议沿堤步行 · 约 35 分钟'])
  assert.equal(html.split('href="https://www.amap.com/').length - 1, 4)
  assert.doesNotMatch(html, /<(?:script|img|link)\b[^>]*(?:src|href)=/i)
})

test('mixed legs, arrows, pills, badges and daily legends use the arrival transport', () => {
  const points = ['', '建议步行（也可打车）', '建议打车', '建议地铁 1 号线'].map((transport, i) =>
    ({ name: '站' + i, lon: 120 + i, lat: 25, transport, highlight: i === 2 }))
  const days = ['walk', 'line'].map(mode => ({ mode, points }))
  days.push({ points: demo.days[0].points })
  const html = buildAlbumHtml({ id: 'mixed', title: '联程', days })
  const cards = Array.from(html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g), match => match[1])
  const legendOf = card => card.match(/<ul class="map-legend"[^>]*>([\s\S]*?)<\/ul>/)[1]
  const styles = Object.values(TRANSPORT_STYLES)
  for (const card of cards.slice(0, 2)) {
    const strokes = card.match(/<polyline\b[^>]*>/g)
    const legend = legendOf(card)
    const swatches = legend.match(/<path\b[^>]*>/g)
    assert.equal(strokes.length, 3)
    assert.equal(swatches.length, 3)
    assert.deepEqual(Array.from(legend.matchAll(/<\/svg>([^<]+)<\/li>/g), m => m[1]), ['步行', '打车 / 驾车', '公交 / 轨道'])
    for (const [j, style] of styles.entries()) {
      for (const element of [strokes[j], swatches[j]]) {
        assert.ok(element.includes(`stroke="${['#10664e', '#c05621', '#24568a'][j]}"`))
        assert.doesNotMatch(element, /stroke-dasharray/)
      }
      assert.equal(card.split(`d="${arrowGlyph}" fill="${style.arrowColor}"`).length - 1, 1)
      assert.ok(card.includes(`<span class="stop-transport" data-transport="${style.kind}">${points[j + 1].transport}</span>`))
    }
    assert.deepEqual(Array.from(card.matchAll(/<g class="leg-pill"[^>]*>\s*<rect[^>]*\/>\s*<text[^>]*>([^<]+)<\/text>/g),
      m => m[1]), ['打车', '公交'])
    assert.ok(card.includes('步行 1 段 · 打车 1 段 · 公交 1 段'))
  }
  const walkLegend = legendOf(cards[2])
  assert.match(walkLegend, /<\/svg>步行<\/li>/)
  assert.doesNotMatch(walkLegend, /打车|公交|stroke-dasharray/)
  assert.doesNotMatch(cards[2], /class="leg-pill"|步行 \d+ 段/)
})

test('short taxi connectors use shared arrow placement and omit the inline pill', () => {
  for (const [longitude, expectedArrows] of [[0.001, 0], [0.1, 1]]) {
    const points = [0, longitude, 1].map((lon, i) =>
      ({ name: String(i), lon, lat: 0, transport: i === 1 ? '打车' : '' }))
    const svg = renderDayRouteSvg({ points })
    assert.equal(svg.split(`d="${arrowGlyph}" fill="${TRANSPORT_STYLES.taxi.arrowColor}"`).length - 1, expectedArrows)
    assert.doesNotMatch(svg, /class="leg-pill"/)
  }
})

test('escapes text and attributes in every rendering context, including SVG labels', () => {
  const attack = `<script>alert(1)</script>" onmouseover="x & '`
  const escaped = '&lt;script&gt;alert(1)&lt;/script&gt;&quot; onmouseover=&quot;x &amp; &#39;'
  assert.equal(escapeHtml(attack), escaped)
  const day = { id: attack, title: attack, subtitle: attack, morningTitle: attack, morningNote: attack,
    points: [{ ...stop, name: attack, address: attack, note: attack, budget: attack, transport: attack, time: '" onmouseover="x' }] }
  const html = buildAlbumHtml({ id: 'escape', active: attack, title: attack, destination: attack,
    summary: attack, days: [day] }, { generatedAt: attack })
  assert.doesNotMatch(html, /<script>alert|\sonmouseover="|<\/script>"/i)
  assert.equal(html.match(/<script\b/gi).length, 1)
  assert.equal(html.match(/<\/script>/gi).length, 1)
  assert.ok(html.includes(`<h4>${escaped}</h4>`))
  assert.ok(html.includes(`<span class="stop-transport" data-transport="walk">${escaped}</span>`))
  for (const cls of ['note', 'address']) assert.ok(html.includes(`<p class="${cls}">${escaped}</p>`))
  assert.ok(renderDayRouteSvg(day).includes(`<title>${escaped}</title>`))
})

test('multiple days get ordinal navigation, stable weekdays, cycling accents and schema defaults', () => {
  const days = ['walk', 'road', 'drive', 'transit', 'line', undefined].map((mode, i) =>
    ({ date: '2026-11-28', mode, points: [], id: 'custom-' + i }))
  const html = buildAlbumHtml({ id: 'week', title: '六日行程', active: 'custom-4', days })
  assert.ok(html.includes('2026-11-28 周六'))
  assert.ok(html.includes('data-initial="day-5"'))
  assert.ok(html.includes('data-day="6" data-accent="1"'))
  assert.deepEqual(Array.from(html.matchAll(/<span class="mode">([^<]*)<\/span>/g), match => match[1]),
    ['步行路线', '步行路线', '步行路线', '步行路线', '直线串联', '步行路线'])
  assert.throws(() => buildAlbumHtml({ id: '../escape', title: '失败', days }), /trip.id/)
})

test('single-file builds create the album under the output root and support rebuilding', t => {
  const dir = temporaryDirectory(t)
  const output = join(dir, 'nested', 'output')
  const expected = { tripId: demo.id, outputPath: join(output, demo.id, 'index.html') }
  assert.deepEqual(buildAlbumFromFile(demoPath, output), expected)
  assert.equal(readFileSync(expected.outputPath, 'utf8'), buildAlbumHtml(demo))
  buildAlbumFromFile(demoPath, output)
  assert.deepEqual(readdirSync(join(output, demo.id)), ['index.html'])
})

test('batch catalog links all valid albums, skips invalid files and handles empty collections', t => {
  const dir = temporaryDirectory(t), tripsDir = join(dir, 'trips'), outputDir = join(dir, 'out')
  const { indexPath, albums } = buildAllAlbums({ tripsDir, outputDir })
  assert.deepEqual(albums, [])
  assert.match(readFileSync(indexPath, 'utf8'), /暂无行程图册/)
  const minimal = { title: 'A & B', days: [{ points: [] }] }
  for (const [folder, contents] of Object.entries({
    alpha: JSON.stringify({ ...minimal, id: 'first' }), broken: '{',
    invalid: JSON.stringify({ ...minimal, id: '../escape' }), missing: '',
    omega: JSON.stringify({ ...minimal, id: 'second' }),
  })) {
    mkdirSync(join(tripsDir, folder), { recursive: true })
    if (contents) writeFileSync(join(tripsDir, folder, 'trip.json'), contents)
  }
  const warn = t.mock.method(console, 'warn', () => {})
  const result = buildAllAlbums({ tripsDir, outputDir })
  assert.equal(warn.mock.callCount(), 2)
  assert.deepEqual(result.albums.map(album => album.tripId), ['first', 'second'])
  const catalog = readFileSync(result.indexPath, 'utf8')
  for (const album of result.albums) {
    assert.ok(catalog.includes(`href="./${album.tripId}/index.html">A &amp; B</a>`))
    assert.ok(readFileSync(album.outputPath, 'utf8').includes('<title>A &amp; B</title>'))
  }
})
