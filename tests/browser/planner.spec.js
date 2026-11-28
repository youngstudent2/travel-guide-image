import { test as base, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { TRANSPORT_STYLES } from '../../shared/transport.js'

const weekend = {
  id: 'weekend', title: '湖畔周末', active: 'day-1',
  days: [
    {
      id: 'day-1', title: '从旅馆到茶室', mode: 'walk',
      points: [
        { id: 'inn', name: '湖畔旅馆', lon: 120.13, lat: 30.25, transport: '大堂集合' },
        { id: 'pier', name: '湖边码头', lon: 120.135, lat: 30.248, transport: '建议步行 · 约 5 分钟' },
        { id: 'tea', name: '北岸茶室', lon: 120.145, lat: 30.255, transport: '建议打车 · 3.1 公里约 13 分钟' },
      ],
    },
    {
      id: 'day-2', title: '书店与公园', mode: 'line',
      points: [
        { id: 'books', name: '桥头书店', lon: 120.14, lat: 30.25, transport: '建议地铁 1 号线 · 约 25 分钟' },
        { id: 'park', name: '河滨公园', lon: 120.143, lat: 30.251, transport: '建议步行 · 约 5 分钟' },
      ],
    },
  ],
}
const market = {
  id: 'market', title: '集市半日游',
  days: [{ id: 'market-day', title: '逛早市', points: [
    { id: 'gate', name: '集市南门', lon: 120.12, lat: 30.24, transport: '南门集合' },
  ] }],
}
const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#daeadc"/></svg>'

const test = base.extend({
  trips: async ({ page, baseURL }, use) => {
    const trips = structuredClone([weekend, market])
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      const request = route.request()
      const { origin, pathname, searchParams } = new URL(request.url())
      if (origin === 'https://tile.openstreetmap.org')
        return route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: tile })
      if (origin === baseURL && request.method() === 'GET') {
        if (!pathname.startsWith('/api/')) return route.continue()
        if (pathname === '/api/config')
          return route.fulfill({ json: { amapConfigured: true, tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', tileAttribution: 'OpenStreetMap' } })
        if (pathname === '/api/trips') return route.fulfill({ json: { trips } })
        if (pathname === '/api/route' && searchParams.get('mode') === 'walk') {
          const points = searchParams.get('coords').split(';').map(pair => pair.split(',').map(Number))
          const legs = points.slice(1).map((end, i) => ({
            distance: 1600, duration: 1200, path: [points[i], [points[i][0], end[1]], end],
          }))
          return route.fulfill({ json: { mode: 'walk', source: 'OSRM', legs, distance: legs.length * 1600, duration: legs.length * 1200 } })
        }
      }
      errors.push('Unexpected request: ' + request.method() + ' ' + request.url())
      return route.abort()
    })
    await page.goto('/?trip=weekend')
    await expect(page.getByRole('heading', { name: weekend.title })).toBeVisible()
    await use(trips)
    expect(errors).toEqual([])
  },
})

const button = (page, name) => page.getByRole('button', { name, exact: true })

async function expectDay(page, day) {
  await expect(page.getByRole('heading', { name: day.title })).toBeVisible()
  const rows = page.locator('.timeline > li')
  await expect(rows).toHaveCount(day.points.length)
  for (const [index, point] of day.points.entries()) {
    await expect(rows.nth(index).getByRole('button', { name: point.name, exact: true })).toBeVisible()
    await expect(rows.nth(index).locator('.transport-badge')).toHaveText('推荐交通 · ' + point.transport)
    await expect(page.locator('.map-name').getByText(point.name, { exact: true })).toBeVisible()
  }
}

const editingOrTransit = /驾车|公交|编辑|添加|新增|新建|删除|管理：/

// These fixture days use each transport once, so its color identifies the leg
// even when selecting a stop changes the Leaflet drawing order.
async function expectRoute(page, kinds) {
  await expect(page.locator('.route-leg')).toHaveCount(kinds.length)
  await expect(page.locator('.pin.arrow')).toHaveCount(kinds.length)
  for (const kind of kinds) {
    const { color, arrowColor } = TRANSPORT_STYLES[kind]
    const leg = page.locator(`.route-leg[stroke="${color}"]`)
    const swatch = page.locator(`.map-legend [data-transport="${kind}"] path`)
    await expect(swatch).toHaveAttribute('stroke', color)
    for (const stroke of [leg, swatch]) {
      await expect(stroke).not.toHaveAttribute('stroke-dasharray')
      await expect(stroke).toHaveCSS('stroke-dasharray', 'none')
    }
    const connector = page.locator(`.timeline-connector[data-transport="${kind}"]`)
    await expect(connector).toHaveCSS('border-left-style', 'solid')
    await expect(connector).toHaveCSS('border-left-color', await leg.evaluate(path => getComputedStyle(path).stroke))

    const arrow = page.locator(`.pin.arrow svg:has(path[fill="${arrowColor}"])`)
    await expect(arrow).toHaveCount(1)
    const box = await arrow.boundingBox()
    const [start, end] = await leg.evaluate(path =>
      [0, path.getTotalLength()].map(length => {
        const { x, y } = path.getPointAtLength(length).matrixTransform(path.getScreenCTM())
        return { x, y }
      }))
    const distanceTo = point => Math.hypot(point.x - box.x - box.width / 2, point.y - box.y - box.height / 2)
    expect(distanceTo(end)).toBeGreaterThan(0)
    expect(distanceTo(end)).toBeLessThan(distanceTo(start))
  }
}

test('desktop reads trips, switches map modes and refreshes the saved itinerary', async ({ page, trips }) => {
  const [first, second] = trips
  const days = page.getByRole('navigation', { name: '行程天数' })
  await expect(days.getByRole('button')).toHaveText(['第 1 天', '第 2 天'])
  await expect(button(page, '第 1 天')).toHaveAttribute('aria-pressed', 'true')
  await expectDay(page, first.days[0])
  await expect(page.getByRole('button', { name: editingOrTransit })).toHaveCount(0)

  const summary = page.locator('.route-summary')
  const legend = page.getByRole('group', { name: '交通图例' })
  const walk = page.locator('.route-leg[stroke="#10664e"]')
  const taxi = page.locator('.route-leg[stroke="#c05621"]')
  await expect(legend.locator('span')).toHaveText(['步行', '打车 / 驾车'])
  await expect(summary).toContainText('步行 1 段 · 打车 1 段')
  await expect(summary).toContainText('路线总长 3.2 公里')
  await expect(summary).not.toContainText(/步行全程|分钟/)
  await expect(summary).toContainText('OSRM')
  await expect(page.locator('.pin.start')).toHaveText('起')
  await expect(page.locator('.pin.stop')).toHaveText(['1', '2'])
  await expect(page.locator('.point-badge:not(.hotel)')).toHaveText(['1', '2'])
  await expect(page.locator('.map-leg-pill [data-transport="taxi"]')).toHaveText('打车')
  await expectRoute(page, ['walk', 'taxi'])
  const taxiRow = page.locator('.timeline li').nth(2)
  await expect(taxiRow.locator('.transport-badge[data-transport="taxi"]')).toHaveCSS('background-color', 'rgb(251, 239, 231)')
  await expect(taxiRow.locator('.leg-detail')).toHaveText('地图轨迹参考 1.6 公里')
  await expect(page.locator('.leg-detail').first()).toHaveText('步行参考 1.6 公里 · 约 20 分钟')
  // Hover and click the actual screen geometry, including the transparent hit target.
  const hitPoint = await page.locator('.leg-hit').nth(1).evaluate(path => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() * 0.3).matrixTransform(path.getScreenCTM())
    return { x, y }
  })
  await page.mouse.move(hitPoint.x, hitPoint.y)
  const tooltip = page.locator('.leg-tooltip')
  await expect(tooltip).toContainText('第 1 站 → 第 2 站')
  await expect(tooltip).toContainText('建议打车')
  await expect(tooltip).not.toContainText('1.6 公里')
  const tipBox = await tooltip.boundingBox()
  expect(tipBox.width).toBeGreaterThanOrEqual(150)
  expect(tipBox.width).toBeGreaterThan(tipBox.height)
  await page.mouse.click(hitPoint.x, hitPoint.y)
  await expect(taxiRow).toHaveClass('selected')
  await expect(taxi).toHaveAttribute('stroke-width', '7')
  await button(page, '湖边码头').click()
  await expect(walk).toHaveClass(/selected/)
  await expect(taxi).toHaveAttribute('stroke-width', String(TRANSPORT_STYLES.taxi.weight))
  await button(page, '显示全程').click()
  await button(page, '直线箭头').click()
  await expect(button(page, '直线箭头')).toHaveAttribute('aria-pressed', 'true')
  await expect(summary).toContainText('直线总长')
  await expect(summary).not.toContainText(/分钟|OSRM/)
  await expectRoute(page, ['walk', 'taxi'])
  await expectDay(page, first.days[0])

  await button(page, '步行路线').click()
  await expect(button(page, '步行路线')).toHaveAttribute('aria-pressed', 'true')
  await expect(summary).toContainText('路线总长 3.2 公里')
  await expectRoute(page, ['walk', 'taxi'])

  await button(page, '第 2 天').click()
  await expect(button(page, '第 2 天')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, '直线箭头')).toHaveAttribute('aria-pressed', 'true')
  await expectDay(page, first.days[1])
  await expect(legend.locator('span')).toHaveText(['步行'])
  await button(page, '步行路线').click()
  await expect(summary).toContainText('步行全程 1.6 公里')
  await expect(summary).toContainText('约 20 分钟')
  await button(page, '行程地图').click()
  const dialog = page.getByRole('dialog', { name: '选择行程' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: editingOrTransit })).toHaveCount(0)
  await dialog.getByRole('button', { name: new RegExp(second.title) }).click()
  await expect(page).toHaveURL(/\?trip=market$/)
  await expect(page.getByRole('heading', { name: second.title })).toBeVisible()
  await expectDay(page, second.days[0])

  // Simulate an AI save. The change reaches the viewer via the next trip-list response.
  second.days[0].points[0].name = '集市东门'
  second.days[0].points[0].transport = '建议步行至东门集合'
  await Promise.all([page.waitForResponse('**/api/trips'), button(page, '刷新行程').click()])
  await expectDay(page, second.days[0])
  await expect(page.getByRole('button', { name: '集市南门', exact: true })).toHaveCount(0)
})

test('transit keeps its palette and recommendation after refresh and on the return to the hotel', async ({ page, trips }) => {
  const day = trips[0].days[0]
  day.points.push({ ...day.points[0], id: 'back', transport: '建议地铁 · 约 8 分钟' })
  await button(page, '刷新行程').click()
  const legend = page.locator('.map-legend')
  await expect(legend.locator('span')).toHaveText(['步行', '打车 / 驾车', '公交 / 轨道'])
  const path = page.locator('.route-leg[stroke="#24568a"]')
  await expectRoute(page, ['walk', 'taxi', 'transit'])
  await expect(page.locator('.timeline li').last().locator('.leg-detail')).toHaveText('地图轨迹参考 1.6 公里')
  await button(page, '直线箭头').click()
  await expect(page.locator('.route-summary')).toContainText('直线总长')
  await expectRoute(page, ['walk', 'taxi', 'transit'])
  await expect(page.locator('.map-leg-pill [data-transport="transit"]')).toHaveText('公交')
  await page.locator('.timeline li').last().locator('.point-badge').click()
  await expect(page.locator('.pin.selected')).toHaveText('3')
  await expect(path).toHaveClass(/selected/)
})

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('focuses a stop and changes map mode without horizontal overflow', async ({ page, trips }) => {
    const day = trips[0].days[0]
    await expectDay(page, day)
    const fitsWidth = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    expect(await fitsWidth()).toBe(true)
    await button(page, '定位：北岸茶室').tap()
    await expect(page.locator('.timeline li.selected .point-name')).toHaveText('北岸茶室')
    const pin = page.locator('.pin.selected[title="北岸茶室"]')
    await expect(pin).toBeInViewport()
    const marker = await pin.boundingBox()
    const map = await page.locator('.map-canvas').boundingBox()
    expect(Math.abs(marker.x + marker.width / 2 - (map.x + map.width / 2))).toBeLessThan(2)
    expect(Math.abs(marker.y + marker.height / 2 - (map.y + map.height / 2))).toBeLessThan(2)
    await button(page, '直线箭头').tap()
    await expect(button(page, '直线箭头')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.route-summary')).toContainText('直线总长')
    expect(await fitsWidth()).toBe(true)
  })
})

test('both PNG downloads are 3400px wide and contain the rendered basemap', async ({ page, trips }) => {
  await expectDay(page, trips[0].days[0])
  await expect(page.locator('.leaflet-tile-loaded').first()).toBeVisible()
  // Capture the route and legend paint operations before the PNG flattens them.
  await page.evaluate(() => {
    window.posterText = []
    window.posterStrokes = []
    window.posterGlyphs = []
    const prototype = CanvasRenderingContext2D.prototype
    const stroke = prototype.stroke
    prototype.stroke = function (...args) {
      window.posterStrokes.push({ color: this.strokeStyle, dash: this.getLineDash() })
      return stroke.apply(this, args)
    }
    const fill = prototype.fill
    prototype.fill = function (...args) {
      if (args[0] instanceof Path2D) window.posterGlyphs.push(this.fillStyle)
      return fill.apply(this, args)
    }
    const paint = prototype.fillText
    prototype.fillText = function (text, ...args) {
      window.posterText.push({ text, color: this.fillStyle })
      return paint.call(this, text, ...args)
    }
  })
  for (const [label, suffix] of [['保存高清地图图片', '-行程地图.png'], ['保存当日攻略长图', '-行程攻略长图.png']]) {
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, label).click()])
    expect(await download.failure()).toBeNull()
    expect(download.suggestedFilename()).toContain(suffix)
    const { painted, strokes, glyphs } = await page.evaluate(() => ({
      painted: window.posterText.splice(0), strokes: window.posterStrokes.splice(0), glyphs: window.posterGlyphs.splice(0),
    }))
    const styles = [TRANSPORT_STYLES.walk, TRANSPORT_STYLES.taxi]
    expect(glyphs).toEqual(styles.map(style => style.arrowColor))
    for (const { color } of styles) {
      // One route stroke and one matching legend swatch for each fixture leg.
      expect(strokes.filter(stroke => stroke.color === color)).toEqual([{ color, dash: [] }, { color, dash: [] }])
    }
    const labels = painted.map(entry => entry.text)
    expect(labels).toEqual(expect.arrayContaining(['步行', '打车 / 驾车', '打车']))
    if (label === '保存当日攻略长图') {
      expect(labels).toContain('步行 1 段 · 打车 1 段 · 路网参考 3.2 公里')
      expect(painted).toContainEqual({ text: '交通建议：建议打车 · 3.1 公里约 13 分钟', color: '#8f3a11' })
      expect(labels).toContain('↳ 地图轨迹参考 1.6 公里')
      expect(labels.filter(text => text.includes('步行参考'))).toHaveLength(1)
    }
    const png = await readFile(await download.path())
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const { width, tileFraction } = await page.evaluate(async base64 => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      // Sample the entire download at thumbnail scale so both poster layouts are covered.
      const canvas = document.createElement('canvas')
      canvas.width = 100
      canvas.height = Math.round(100 * bitmap.height / bitmap.width)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let matches = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 0xda && pixels[i + 1] === 0xea && pixels[i + 2] === 0xdc && pixels[i + 3] === 255) matches++
      }
      const width = bitmap.width
      bitmap.close()
      return { width, tileFraction: matches / (canvas.width * canvas.height) }
    }, png.toString('base64'))
    expect(width).toBe(3400)
    expect(tileFraction).toBeGreaterThan(0.1)
  }
})
