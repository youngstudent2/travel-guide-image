import { test as base, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { open } from 'node:fs/promises'

const demo = JSON.parse(readFileSync(new URL('../../trips/hangzhou-westlake/trip.json', import.meta.url), 'utf8'))
const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#daeadc"/></svg>'
const shops = [
  { id: 'near', name: '湖边茶室', lon: 120.13, lat: 30.254, rating: 4.1, distance: 100 },
  { id: 'best', name: '北山茶室', lon: 120.132, lat: 30.255, rating: 4.9, distance: 300 },
]

const test = base.extend({
  page: async ({ page, context, baseURL }, use) => {
    const trips = new Map([[demo.id, structuredClone(demo)]])
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await context.route('**/*', async route => {
      const request = route.request()
      const { origin, pathname, searchParams } = new URL(request.url())
      if (origin === 'https://tile.openstreetmap.org')
        return route.fulfill({ contentType: 'image/svg+xml', headers: { 'Access-Control-Allow-Origin': '*' }, body: tile })
      if (origin !== baseURL) {
        errors.push('Unexpected network request: ' + origin)
        return route.abort()
      }
      if (!pathname.startsWith('/api/')) return route.continue()
      if (pathname === '/api/trips') return route.fulfill({ json: { trips: [...trips.values()] } })
      if (pathname.startsWith('/api/trips/')) {
        const id = decodeURIComponent(pathname.slice('/api/trips/'.length))
        if (request.method() === 'PUT') trips.set(id, request.postDataJSON())
        if (request.method() === 'DELETE') {
          trips.delete(id)
          return route.fulfill({ json: { ok: true, id } })
        }
        return route.fulfill({ status: trips.has(id) ? 200 : 404, json: { trip: trips.get(id) } })
      }
      switch (pathname) {
        case '/api/config':
          return route.fulfill({ json: { amapConfigured: true, tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            tileAttribution: 'OpenStreetMap' } })
        case '/api/search': {
          const name = searchParams.get('q')
          return route.fulfill({ json: { places: [{ name, address: '杭州', lon: name === '茶馆' ? 120.14 : 120.13, lat: 30.25 }] } })
        }
        case '/api/route': {
          const points = searchParams.get('coords').split(';').map(pair => pair.split(',').map(Number))
          const legs = points.slice(1).map((point, i) => ({ path: [points[i], point], distance: 600, duration: 480 }))
          return route.fulfill({ json: { legs, distance: legs.length * 600, duration: legs.length * 480, source: '高德' } })
        }
        case '/api/nearby':
          return route.fulfill({ json: { source: '高德', places: searchParams.get('keyword') === '茶' ? shops : [] } })
        default:
          errors.push('Unexpected API request: ' + pathname)
          return route.abort()
      }
    })
    await use(page)
    expect(errors).toEqual([])
  },
})

const button = (page, name) => page.getByRole('button', { name, exact: true })
const stops = page => page.locator('.timeline .point-name')

test.beforeEach(async ({ page }) => {
  await page.goto('/?trip=hangzhou-westlake')
  await expect(page.getByRole('heading', { name: demo.title })).toBeVisible()
})

test('desktop itinerary editing, stop order and next-day start', async ({ page }) => {
  for (const { name } of demo.days[0].points)
    await expect(page.locator('.map-name').getByText(name, { exact: true })).toBeVisible()
  for (const [mode, summary] of [['直线', '直线总长'], ['步行', '步行全程']]) {
    await button(page, mode).click()
    await expect(button(page, mode)).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.route-summary')).toContainText(summary)
  }
  await button(page, '行程地图').click()
  await button(page, '新建行程').click()
  await page.getByRole('textbox', { name: '行程名称', exact: true }).fill('Weekend in Hangzhou')
  await button(page, '创建行程').click()
  await expect(page.getByRole('heading', { name: 'Weekend in Hangzhou' })).toBeVisible()
  await button(page, '添加起点').click()
  await page.getByLabel('地点名或地址').fill('书店\n茶馆')
  await button(page, '搜索地点').click()
  for (const name of ['书店', '茶馆'])
    await page.getByRole('dialog').getByRole('button', { name: new RegExp(name + ' 杭州') }).click()
  await expect(stops(page)).toHaveText(['书店', '茶馆'])
  await expect(page.locator('.leg-detail')).toContainText('8 分钟')
  await button(page, '管理：茶馆').click()
  await button(page, '编辑地点').click()
  await page.getByLabel('时间', { exact: true }).fill('10:30')
  await page.getByLabel('预算').fill('¥30')
  await page.getByLabel('地点笔记').fill('二楼临窗集合')
  await page.getByLabel('在攻略长图中高亮展示').check()
  await button(page, '保存地点').click()
  const tea = page.getByRole('listitem').filter({ has: button(page, '茶馆') })
  for (const detail of ['10:30', '¥30', '二楼临窗集合']) await expect(tea).toContainText(detail)
  await button(page, '管理：茶馆').click()
  await button(page, '上移为起点').click()
  await expect(stops(page)).toHaveText(['茶馆', '书店'])
  await button(page, '新增一天').click()
  await expect(page.getByLabel('沿用起点「茶馆」')).toBeChecked()
  await button(page, '创建当天行程').click()
  await expect(button(page, '第 2 天')).toHaveAttribute('aria-pressed', 'true')
  await expect(stops(page)).toHaveText(['茶馆'])
  await expect(page.getByText('已同步到本地文件', { exact: true })).toBeVisible()
  await page.reload()
  await expect(stops(page)).toHaveText(['茶馆'])
  await button(page, '管理：茶馆').click()
  await button(page, '编辑地点').click()
  await expect(page.getByLabel('在攻略长图中高亮展示')).toBeChecked()
})

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('pick a map point, sort shops by rating and add the best match', async ({ page }) => {
    async function checkWidth() {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    await checkWidth()
    await button(page, '添加地点').click()
    await button(page, '地图选点').click()
    await expect(page.getByText('点击地图选择地点')).toBeVisible()
    await page.locator('.map-canvas').tap({ position: { x: 90, y: 130 } })
    await page.getByLabel('地点名称').fill('湖畔集合点')
    await button(page, '保存地点').click()
    await expect(stops(page).last()).toHaveText('湖畔集合点')
    await button(page, '查找附近店铺').click()
    await expect(page.getByLabel('附近搜索中心').locator('option:checked')).toHaveText('湖畔集合点')
    await page.getByLabel('店名或菜系').fill('茶')
    await button(page, '搜索店铺').click()
    const names = page.locator('.shop-name b')
    await expect(names).toHaveText(['湖边茶室', '北山茶室'])
    await page.getByLabel('店铺排序').selectOption('rating')
    await expect(names).toHaveText(['北山茶室', '湖边茶室'])
    await checkWidth()
    await button(page, '加入行程：北山茶室').click()
    await expect(stops(page).last()).toHaveText('北山茶室')
    await checkWidth()
  })
})

test('map and daily guide downloads are both 3400px PNGs', async ({ page }) => {
  await expect(page.locator('.leaflet-tile-loaded').first()).toBeVisible()
  for (const label of ['保存高清地图图片', '保存当日攻略长图']) {
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, label).click()])
    expect(await download.failure()).toBeNull()
    const file = await open(await download.path())
    try {
      const header = Buffer.alloc(24)
      expect((await file.read(header)).bytesRead).toBe(header.length)
      expect(header.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect(header.toString('ascii', 12, 16)).toBe('IHDR')
      expect(header.readUInt32BE(16)).toBe(3400)
    } finally { await file.close() }
  }
})
