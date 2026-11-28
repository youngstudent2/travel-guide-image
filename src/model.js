import { useEffect, useRef, useState } from 'react'
import { normalizeMode, validateTrip } from '../shared/trip-schema.js'
import { meters } from '../shared/geo.js'
export const key = 'travel-guide-planner.v1'
export const id = () => crypto.randomUUID()
export const initialPoints = [
  ['杭州香格里拉饭店', '北山街 · 酒店', 120.1316647, 30.2547684],
  ['岳王庙', '北山街 80 号 · 历史古迹', 120.1298095, 30.2547029],
  ['曲院风荷', '西湖风景区 · 湖滨公园', 120.1286767, 30.2521659],
  ['苏堤', '西湖风景区 · 湖上步道', 120.1375385, 30.2349207],
]
export function makeDay(points = [], date = '') {
  return { id: id(), points, date, mode: normalizeMode() }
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
  return {
    id: 'hangzhou-westlake',
    destination: '杭州',
    title: '杭州西湖一日游',
    active: day.id,
    days: [day],
  }
}
export const modeLabels = {
  walk: '步行',
  drive: '驾车',
  transit: '公交',
  line: '直线',
}
export const categoryLabels = {
  hotel: '酒店',
  sight: '景点',
  food: '美食',
  cafe: '咖啡',
  shop: '购物',
  transit: '交通',
  other: '其他',
}
export const nearbyCategories = {
  美食: 'food',
  咖啡: 'cafe',
  购物: 'shop',
  景点: 'sight',
  茶馆: 'cafe',
  酒店: 'hotel',
}

export function legLabel(mode, leg) {
  const duration =
    mode !== 'line' && Number.isFinite(leg.duration)
      ? ' · 约 ' + Math.round(leg.duration / 60) + ' 分钟'
      : ''
  return modeLabels[mode] + ' ' + distanceText(leg.distance) + duration
}

const bookKey = key + '.trips'
function withActive(trips, ...choices) {
  return (
    choices.find((choice) => trips.some((t) => t.id === choice)) ?? trips[0].id
  )
}
function readBook() {
  const requested = new URLSearchParams(location.search).get('trip')
  try {
    const saved = JSON.parse(localStorage.getItem(bookKey))
    const previous = saved ? null : JSON.parse(localStorage.getItem(key))
    const raw =
      saved?.trips ??
      (previous ? [{ ...previous, id: previous.id || id() }] : [])
    const trips = raw
      .map((t) => validateTrip(t))
      .filter((result) => result.ok)
      .map((result) => result.trip)
    if (trips.length)
      return {
        trips,
        active: withActive(trips, requested, saved?.active),
        pending: saved?.pending ?? [],
        localOnly:
          saved?.localOnly ?? (saved?.pending ? [] : trips.map((t) => t.id)),
      }
  } catch {
    /* Storage may be unavailable in a private browser. */
  }
  const trip = validateTrip(initialPlan()).trip
  return { trips: [trip], active: trip.id, pending: [], localOnly: [] }
}

export function useTripBook() {
  const [book, setBook] = useState(readBook)
  const current = useRef(book)
  const [localSaved, setLocalSaved] = useState(true)
  const [connection, setConnection] = useState('loading')
  const [failures, setFailures] = useState({})
  const [attempt, setAttempt] = useState(0)
  const inFlight = useRef(new Set())
  const synced = useRef(new Set())
  const ready = useRef(false)
  const timers = useRef(new Map())
  const selection = useRef(null)

  function commit(next) {
    current.current = next
    setBook(next)
    try {
      localStorage.setItem(bookKey, JSON.stringify(next))
      setLocalSaved(true)
    } catch {
      setLocalSaved(false)
    }
  }
  function queue(tripId) {
    clearTimeout(timers.current.get(tripId))
    if (ready.current)
      timers.current.set(
        tripId,
        setTimeout(() => flush(tripId), 400),
      )
  }
  async function flush(tripId) {
    timers.current.delete(tripId)
    if (
      inFlight.current.has(tripId) ||
      !current.current.pending.includes(tripId)
    )
      return
    inFlight.current.add(tripId)
    const snapshot = current.current.trips.find((t) => t.id === tripId)
    try {
      const response = await fetch(
        '/api/trips/' + encodeURIComponent(tripId),
        snapshot
          ? {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(snapshot),
            }
          : { method: 'DELETE' },
      )
      if (!(response.status === 404 && !snapshot)) {
        const result = await response.json()
        if (
          !response.ok ||
          (snapshot ? result.trip?.id !== tripId : !result.ok)
        )
          throw Error(result.error || '文件保存失败')
      }
      if (snapshot) synced.current.add(tripId)
      else synced.current.delete(tripId)
      setFailures((prev) => ({ ...prev, [tripId]: '' }))
      const latest = current.current
      if (snapshot === latest.trips.find((t) => t.id === tripId))
        commit({
          ...latest,
          pending: latest.pending.filter((k) => k !== tripId),
          localOnly: latest.localOnly.filter((k) => k !== tripId),
        })
    } catch (err) {
      setFailures((prev) => ({ ...prev, [tripId]: err.message }))
    } finally {
      inFlight.current.delete(tripId)
      if (snapshot !== current.current.trips.find((t) => t.id === tripId))
        queue(tripId)
    }
  }
  function select(active) {
    selection.current = active
    const url = new URL(location.href)
    url.searchParams.set('trip', active)
    history.replaceState(history.state, '', url)
  }
  function changeBook(next, changedId) {
    if (next.active !== current.current.active) select(next.active)
    if (changedId) {
      next.pending = [...new Set([...current.current.pending, changedId])]
      setFailures((prev) => ({ ...prev, [changedId]: '' }))
    }
    commit(next)
    if (changedId) queue(changedId)
  }
  useEffect(() => {
    const controller = new AbortController()
    // A slow list response must not undo a save or deletion that finishes first.
    const pendingAtRead = current.current.pending
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(8000),
    ])
    api('trips', {}, signal)
      .then((data) => {
        if (controller.signal.aborted) return
        const files = data.trips.map((raw) => {
          const result = validateTrip(raw)
          if (!result.ok) throw Error(result.errors[0])
          return result.trip
        })
        const local = current.current
        const fileIds = new Set(files.map((t) => t.id))
        const localOnly = local.localOnly.filter((k) => !fileIds.has(k))
        const keepLocal = new Set([
          ...pendingAtRead,
          ...local.pending,
          ...localOnly,
        ])
        const trips = [
          ...files.filter((t) => !keepLocal.has(t.id)),
          ...local.trips.filter((t) => keepLocal.has(t.id)),
        ]
        for (const k of pendingAtRead) {
          if (synced.current.has(k)) fileIds.add(k)
          else fileIds.delete(k)
        }
        synced.current = fileIds
        if (!trips.length) trips.push(...local.trips)
        const requested = new URLSearchParams(location.search).get('trip')
        commit({
          active: withActive(trips, selection.current, requested, local.active),
          trips,
          pending: local.pending,
          localOnly,
        })
        ready.current = true
        setConnection('online')
        local.pending.forEach(queue)
      })
      .catch(() => {
        if (controller.signal.aborted) return
        commit(current.current)
        setConnection('offline')
        ready.current = false
      })
    const reconnect = () => setAttempt((n) => n + 1)
    window.addEventListener('online', reconnect)
    return () => {
      controller.abort()
      ready.current = false
      timers.current.forEach(clearTimeout)
      window.removeEventListener('online', reconnect)
    }
  }, [attempt])

  const failed = book.pending.find((k) => failures[k])
  const warning = !localSaved || !!failed
  const retry = () => setAttempt((n) => n + 1)
  const status = !localSaved
    ? '浏览器保存失败'
    : failed
      ? '文件同步失败'
      : connection === 'offline' && book.pending.length
        ? '本机已保存 · 待同步'
        : book.pending.length
          ? '正在同步…'
          : synced.current.has(book.active)
            ? '已同步到本地文件'
            : '本机已保存'
  return {
    book,
    changeBook,
    status,
    warning,
    retry,
    canRetry: !!failed || connection === 'offline',
    detail: failed ? failures[failed] : '',
  }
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
  return {
    mode: 'line',
    distance: legs.reduce((n, leg) => n + leg.distance, 0),
    legs,
  }
}
export async function api(endpoint, params, signal) {
  const query = new URLSearchParams(params).toString()
  let response, data
  try {
    response = await fetch('/api/' + endpoint + (query ? '?' + query : ''), {
      signal,
    })
    data = await response.json()
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('无法连接本地地图服务，请检查连接后重试。')
  }
  if (!response.ok) throw new Error(data.error || '查询失败，请重试。')
  return data
}
