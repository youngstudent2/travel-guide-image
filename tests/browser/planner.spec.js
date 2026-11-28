import { test as base, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const weekend = {
  id: 'weekend', title: '湖畔周末', active: 'day-1',
  days: [
    {
      id: 'day-1', title: '从旅馆到茶室', mode: 'walk',
      points: [
        { id: 'inn', name: '湖畔旅馆', lon: 120.13, lat: 30.25, transport: '大堂集合' },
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

test('desktop reads trips, switches map modes and refreshes the saved itinerary', async ({ page, trips }) => {
  const [first, second] = trips
  const days = page.getByRole('navigation', { name: '行程天数' })
  await expect(days.getByRole('button')).toHaveText(['第 1 天', '第 2 天'])
  await expect(button(page, '第 1 天')).toHaveAttribute('aria-pressed', 'true')
  await expectDay(page, first.days[0])
  await expect(page.getByRole('button', { name: editingOrTransit })).toHaveCount(0)

  const summary = page.locator('.route-summary')
  const arrows = page.locator('.pin.arrow svg path')
  const dashed = page.locator('.leaflet-overlay-pane path[stroke-dasharray]')
  await expect(summary).toContainText('步行路线总长 1.6 公里')
  await expect(summary).toContainText('20 分钟')
  await expect(summary).toContainText('OSRM')
  await expect(arrows.first()).toBeVisible()
  const walkColor = await arrows.first().getAttribute('fill')
  const walkCount = await arrows.count()
  await button(page, '直线箭头').click()
  await expect(button(page, '直线箭头')).toHaveAttribute('aria-pressed', 'true')
  await expect(summary).toContainText('直线总长')
  await expect(summary).not.toContainText(/分钟|OSRM/)
  await expect(dashed).toHaveCount(1)
  await expect(arrows.first()).toBeVisible()
  await expect(page.locator(`.pin.arrow path[fill="${walkColor}"]`)).toHaveCount(0)
  await expectDay(page, first.days[0])

  await button(page, '步行路线').click()
  await expect(button(page, '步行路线')).toHaveAttribute('aria-pressed', 'true')
  await expect(summary).toContainText('步行路线总长 1.6 公里')
  await expect(dashed).toHaveCount(0)
  await expect(arrows).toHaveCount(walkCount)
  await expect(page.locator(`.pin.arrow path[fill="${walkColor}"]`)).toHaveCount(walkCount)

  await button(page, '第 2 天').click()
  await expect(button(page, '第 2 天')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, '直线箭头')).toHaveAttribute('aria-pressed', 'true')
  await expectDay(page, first.days[1])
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
  for (const [label, suffix] of [['保存高清地图图片', '-行程地图.png'], ['保存当日攻略长图', '-行程攻略长图.png']]) {
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, label).click()])
    expect(await download.failure()).toBeNull()
    expect(download.suggestedFilename()).toContain(suffix)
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
