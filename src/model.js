import { coordinate, meters } from '../shared/geo.js'
export const key = 'travel-guide-planner.v1'
export const id = () => crypto.randomUUID()
export const initialPoints = [
  ['杭州香格里拉饭店', '北山街 · 酒店', 120.1316647, 30.2547684],
  ['岳王庙', '北山街 80 号 · 历史古迹', 120.1298095, 30.2547029],
  ['曲院风荷', '西湖风景区 · 湖滨公园', 120.1286767, 30.2521659],
  ['苏堤', '西湖风景区 · 湖上步道', 120.1375385, 30.2349207],
]
export function makeDay(points = [], date = '') {
  return { id: id(), points, date, mode: 'road' }
}
export function initialPlan() {
  const day = makeDay(
    initialPoints.map(([name, address, lon, lat]) => ({
      id: id(),
      name,
      address,
      lon,
      lat,
    })),
  )
  return { title: '杭州西湖一日游', active: day.id, days: [day] }
}
export function readPlan() {
  try {
    const p = JSON.parse(localStorage.getItem(key))
    if (
      typeof p?.title === 'string' &&
      Array.isArray(p.days) &&
      p.days.some((d) => d.id === p.active) &&
      p.days.every(
        (d) =>
          Array.isArray(d.points) &&
          d.points.every(
            (s) => typeof s.name === 'string' && coordinate(s.lon, s.lat),
          ),
      )
    )
      return p
  } catch {
    /* A new browser starts with the editable sample. */
  }
  return initialPlan()
}
export const distanceText = (distance) =>
  distance < 1000
    ? Math.round(distance) + ' 米'
    : (distance / 1000).toFixed(1) + ' 公里'
export function straightRoute(points) {
  const legs = points.slice(1).map((p, i) => ({
    distance: meters(points[i], p),
    path: [
      [points[i].lon, points[i].lat],
      [p.lon, p.lat],
    ],
  }))
  return { distance: legs.reduce((n, leg) => n + leg.distance, 0), legs }
}
export async function api(endpoint, params, signal) {
  const response = await fetch(
    '/api/' + endpoint + '?' + new URLSearchParams(params),
    { signal },
  )
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '查询失败，请重试。')
  return data
}
