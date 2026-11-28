import { useEffect, useMemo, useState } from 'react'
import { meters, orderedCoords } from '../shared/geo.js'
import sample from './sample-route.json'

export const categoryLabels = {
  hotel: '酒店', sight: '景点', food: '美食', cafe: '咖啡',
  shop: '购物', transit: '交通', other: '其他',
}

export function initialPlan() {
  const stops = [
    ['杭州香格里拉饭店', '北山街 · 酒店', 120.1316647, 30.2547684],
    ['岳王庙', '北山街 80 号 · 历史古迹', 120.1298095, 30.2547029],
    ['曲院风荷', '西湖风景区 · 湖滨公园', 120.1286767, 30.2521659],
    ['苏堤', '西湖风景区 · 湖上步道', 120.1375385, 30.2349207],
  ]
  return {
    version: 1, id: 'hangzhou-westlake', destination: '杭州 · 西湖',
    title: '杭州西湖一日游', active: 'day-1',
    days: [{
      id: 'day-1', title: '从北山街走上苏堤', mode: 'walk',
      points: stops.map(([name, address, lon, lat], i) => ({
        id: 'day-1-p' + i, name, address, lon, lat, category: i ? 'sight' : 'hotel',
      })),
    }],
  }
}

export async function api(endpoint, params, signal) {
  const query = new URLSearchParams(params).toString()
  const response = await fetch('/api/' + endpoint + (query ? '?' + query : ''), {
    signal, cache: 'no-store',
  })
  if (!response.ok) throw Error('本地地图服务暂时无法响应。')
  return response.json()
}

export function distanceText(distance) {
  return distance < 1000
    ? Math.round(distance) + ' 米'
    : (distance / 1000).toFixed(1) + ' 公里'
}

export function legLabel(mode, leg) {
  if (mode === 'line') return '直线 ' + distanceText(leg.distance)
  const duration = Number.isFinite(leg.duration)
    ? ' · 约 ' + Math.round(leg.duration / 60) + ' 分钟' : ''
  return '步行参考 ' + distanceText(leg.distance) + duration
}

function straightRoute(points) {
  const legs = points.slice(1).map((p, i) => ({
    distance: meters(points[i], p),
    path: [[points[i].lon, points[i].lat], [p.lon, p.lat]],
  }))
  return { mode: 'line', distance: legs.reduce((n, leg) => n + leg.distance, 0), legs }
}

const sampleKey = 'walk:' + sample.coords
const routeCache = new Map([[sampleKey, { ...sample.route, mode: 'walk', source: 'OSRM' }]])

export function useRoute(points, mode) {
  const coords = orderedCoords(points)
  const key = mode + ':' + coords
  const [result, setResult] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const hasLegs = points.length > 1
  useEffect(() => {
    if (!hasLegs || mode === 'line' || routeCache.has(key)) return
    const controller = new AbortController()
    api('route', { coords, mode }, controller.signal).then(route => {
      if (controller.signal.aborted) return
      if (routeCache.size >= 100) {
        routeCache.delete([...routeCache.keys()].find(k => k !== sampleKey))
      }
      routeCache.set(key, route)
      setResult({ key })
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, error: '步行路线暂不可用' })
    })
    return () => controller.abort()
  }, [coords, mode, key, hasLegs, attempt])
  const direct = useMemo(() => hasLegs && mode === 'line' ? straightRoute(points) : null, [hasLegs, mode, points])
  const route = direct || (hasLegs ? routeCache.get(key) : null)
  const error = !route && result?.key === key ? result.error : null
  function retry() {
    setResult(null)
    setAttempt(n => n + 1)
  }
  return { route, error, retry }
}
