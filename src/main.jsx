import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpRight, BedDouble, BookOpen, CalendarDays, Check, ChevronDown,
  Car, Download, Footprints, Map as MapIcon, MapPin, RefreshCw, TrainFront, X,
} from 'lucide-react'
import { amapNearbyUrl } from '../shared/amap.js'
import { legTransports, transportStyle } from '../shared/transport.js'
import { api, categoryLabels, distanceText, initialPlan, legLabel, useRoute } from './model.js'
import './style.css'

const TripMap = lazy(() => import('./TripMap.jsx'))

function downloadTrip(trip) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(trip, null, 2) + '\n'], {
    type: 'application/json',
  }))
  const link = document.createElement('a')
  link.href = url
  link.download = trip.id + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function TripSwitcher({ trips, trip, onSelect, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="trip-switcher" aria-labelledby="switch-title"
      onCancel={onClose} onClick={e => { if (e.target === ref.current) onClose() }}>
      <div className="switch-sheet">
        <div className="switch-head">
          <h2 id="switch-title">选择行程</h2>
          <button onClick={onClose} aria-label="关闭行程列表"><X size={19} /></button>
        </div>
        <ul>{trips.map(t => (
          <li key={t.id}>
            <button aria-current={t.id === trip.id} onClick={() => onSelect(t.id)}>
              <span><strong>{t.title}</strong><small>{[t.destination, t.days.length + ' 天'].filter(Boolean).join(' · ')}</small></span>
              {t.id === trip.id && <Check size={17} />}
            </button>
          </li>
        ))}</ul>
        <div className="switch-actions">
          <button onClick={() => downloadTrip(trip)}><Download size={15} />下载当前 JSON</button>
          <a href={'/output/' + encodeURIComponent(trip.id) + '/index.html'} target="_blank" rel="noreferrer">
            <BookOpen size={15} />打开离线图册
          </a>
        </div>
      </div>
    </dialog>
  )
}

function Timeline({ day, mode, route, selected, onFocus }) {
  const styles = legTransports(day.points)
  return (
    <ol className="timeline">
      {day.points.map((p, i) => {
        const style = styles[i - 1] || transportStyle(p.transport)
        const next = styles[i]
        const leg = route?.legs?.[i - 1]
        const Icon = { walk: Footprints, taxi: Car, transit: TrainFront }[style.kind]
        return (
          <li key={p.id} className={selected === p.id ? 'selected' : undefined}>
            {next && <span className="timeline-connector" aria-hidden="true"
              data-transport={next.kind} style={{ '--leg-color': next.color }} />}
            <button className={'point-badge' + (i === 0 ? ' hotel' : '')}
              aria-label={'定位：' + p.name} onClick={() => onFocus(p)}>
              {i === 0 ? <BedDouble size={15} /> : i}
            </button>
            <div className="point-body">
              <button className="point-name" onClick={() => onFocus(p)}>{p.name}</button>
              <div className="stop-meta">
                {p.time && <b>{p.time}</b>}
                {categoryLabels[p.category] && <span className="category">{categoryLabels[p.category]}</span>}
                {p.highlight && <span className="highlight">重点推荐</span>}
                {p.budget && <span>{p.budget}</span>}
              </div>
              {p.address && <p className="address">{p.address}</p>}
              {p.note && <p className="stop-note">{p.note}</p>}
              {p.transport && <div className="transport-badge" data-transport={style.kind}
                style={{ '--leg-color': style.color, backgroundColor: style.pillBg,
                  borderColor: style.pillBorder, color: style.pillText }}>
                <Icon size={15} /><span><b>推荐交通</b> · {p.transport}</span>
              </div>}
              {leg && <small className="leg-detail">{style.kind === 'walk'
                ? legLabel(mode, leg) : '地图轨迹参考 ' + distanceText(leg.distance)}</small>}
              <a className="stop-link" href={amapNearbyUrl(p, p.name)} target="_blank" rel="noreferrer">
                高德查看<ArrowUpRight size={12} />
              </a>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function Workbench({ trip, day, config, mode, onDay, onMode }) {
  const [selected, setSelected] = useState(null)
  const [focus, setFocus] = useState(null)
  const { route, error, retry } = useRoute(day.points, mode)
  function focusStop(point) {
    setSelected(point.id)
    setFocus({ lon: point.lon, lat: point.lat })
    if (window.matchMedia('(max-width: 720px)').matches)
      document.querySelector('.map-frame')?.scrollIntoView({ block: 'start' })
  }
  return (
    <main>
      <aside aria-label="行程详情">
        {trip.destination && <div className="destination"><MapPin size={14} />{trip.destination}</div>}
        <h1>{trip.title}</h1>
        {trip.summary && <p className="summary">{trip.summary}</p>}
        <nav className="day-tabs" aria-label="行程天数">
          {trip.days.map((d, i) => <button key={d.id} aria-pressed={d.id === day.id}
            onClick={() => onDay(d.id)}>第 {i + 1} 天</button>)}
        </nav>
        {day.date && <time className="day-date"><CalendarDays size={14} />{day.date}</time>}
        <h2>{day.title || '当日行程'}</h2>
        {day.subtitle && <p className="subtitle">{day.subtitle}</p>}
        {(day.morningTitle || day.morningNote) && <div className="morning">
          {day.morningTitle && <strong>{day.morningTitle}</strong>}
          {day.morningNote && <p>{day.morningNote}</p>}
        </div>}
        <Timeline day={day} mode={mode} route={route} selected={selected} onFocus={focusStop} />
        {!day.points.length && <p className="subtitle">这一天还没有安排地点。</p>}
        <footer>需要增删地点或调整节奏？直接在 Codex / Claude Code / Qoder 对话中修改并保存，再点击顶部「刷新行程」即可更新。</footer>
      </aside>
      <Suspense fallback={<section className="map-frame" aria-label="地图加载中" />}>
        <TripMap day={day} mode={mode} config={config} route={route} status={error} onRetry={retry}
          onMode={onMode} selected={selected} onSelect={p => setSelected(p.id)} focus={focus} />
      </Suspense>
    </main>
  )
}

function App() {
  const [library, setLibrary] = useState({ trips: [], status: '正在读取行程…' })
  const [tripId, setTripId] = useState(() => new URLSearchParams(location.search).get('trip'))
  const [dayIds, setDayIds] = useState({})
  const [modes, setModes] = useState({})
  const [config, setConfig] = useState(null)
  const [switcher, setSwitcher] = useState(false)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    api('config', {}, controller.signal).then(setConfig).catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
    api('trips', {}, signal).then(({ trips }) => {
      if (controller.signal.aborted) return
      setLibrary(trips.length
        ? { trips, status: '已从本地行程读取', local: true }
        : { trips: [initialPlan()], status: '暂无本地行程 · 西湖示例' })
    }).catch(() => {
      if (!controller.signal.aborted) setLibrary(previous => previous.local
        ? { ...previous, status: '刷新失败 · 显示上次读取的行程' }
        : { trips: [initialPlan()], status: '读取失败 · 西湖示例' })
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  const trip = library.trips.find(t => t.id === tripId) || library.trips[0]
  const day = trip?.days.find(d => d.id === dayIds[trip.id])
    || trip?.days.find(d => d.id === trip.active) || trip?.days[0]
  const dayKey = JSON.stringify([trip?.id, day?.id])
  const mode = modes[dayKey] || (day?.mode === 'line' ? 'line' : 'walk')
  useEffect(() => {
    if (day && library.local && dayIds[trip.id] !== day.id)
      setDayIds(previous => ({ ...previous, [trip.id]: day.id }))
  }, [day, trip, dayIds, library.local])
  useEffect(() => {
    if (!library.local || !trip) return
    const url = new URL(location.href)
    if (url.searchParams.get('trip') !== trip.id) {
      url.searchParams.set('trip', trip.id)
      history.replaceState(history.state, '', url)
    }
    if (tripId !== trip.id) setTripId(trip.id)
  }, [trip, tripId, library.local])
  return (
    <div className="app">
      <header>
        <button className="brand" aria-haspopup="dialog" aria-expanded={switcher} disabled={!trip}
          onClick={() => setSwitcher(true)}>
          <MapIcon size={26} /><strong>行程地图</strong><ChevronDown size={14} />
        </button>
        <div className="header-tools">
          <span className="read-status" role="status">{loading ? '正在读取行程…' : library.status}</span>
          <button className="refresh" aria-label="刷新行程" disabled={loading}
            onClick={() => { setLoading(true); setRevision(n => n + 1) }}>
            <RefreshCw size={15} />刷新行程
          </button>
          <span className="map-status">{config?.amapConfigured ? '高德 MCP 已配置' : '开放地图模式'}</span>
        </div>
      </header>
      {day && <Workbench key={dayKey} trip={trip} day={day} mode={mode} config={config}
        onDay={id => setDayIds(prev => ({ ...prev, [trip.id]: id }))}
        onMode={value => setModes(prev => ({ ...prev, [dayKey]: value }))} />}
      {switcher && trip && <TripSwitcher trips={library.trips} trip={trip} onClose={() => setSwitcher(false)}
        onSelect={id => { setTripId(id); setSwitcher(false) }} />}
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
