import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Map as MapIcon,
  ChevronDown,
  CircleCheck,
  Pencil,
  Plus,
  Store,
  Flag,
  AlertCircle,
  CalendarDays,
  Ellipsis,
  ArrowUp,
  ArrowDown,
  Trash2,
  MapPin,
} from 'lucide-react'
import { orderedCoords, coordinate } from '../shared/geo'
import {
  id,
  makeDay,
  useTripBook,
  legLabel,
  nearbyCategories,
  categoryLabels,
  straightRoute,
  api,
} from './model'
import { slugifyTripId, validateTrip } from '../shared/trip-schema.js'
import sample from './sample-route.json'
import Nearby from './Nearby'
import {
  AddPlaces,
  Dialog,
  EditPlace,
  DayForm,
  TripName,
  TripList,
} from './Dialogs'
import './style.css'

const TripMap = React.lazy(() => import('./TripMap'))
const sampleKey = 'walk:' + sample.coords
const routeCache = new Map([
  [sampleKey, { ...sample.route, mode: 'walk', source: 'OSRM' }],
])
function linkQuery() {
  const p = new URLSearchParams(location.search)
  if (
    !p.has('lon') ||
    !p.has('lat') ||
    !Object.hasOwn(nearbyCategories, p.get('category'))
  )
    return null
  const lon = Number(p.get('lon')),
    lat = Number(p.get('lat'))
  return coordinate(lon, lat)
    ? {
        point: { lon, lat, id: 'link', name: '地图指定位置' },
        category: p.get('category'),
        keyword: (p.get('keyword') || '').slice(0, 60),
        sort: p.get('sort'),
      }
    : null
}
function App() {
  const {
    book,
    changeBook,
    status,
    warning,
    retry: retrySync,
    canRetry,
    detail,
  } = useTripBook()
  const [config, setConfig] = useState(null)
  const trip = book.trips.find((t) => t.id === book.active)
  const day = trip.days.find((d) => d.id === trip.active),
    dayIndex = trip.days.indexOf(day)
  const [dialog, setDialog] = useState(null),
    [edit, setEdit] = useState(null),
    [picking, setPicking] = useState(null)
  const [selected, setSelected] = useState(null),
    [menu, setMenu] = useState(null),
    [focus, setFocus] = useState(null)
  const [near, setNear] = useState(linkQuery),
    [shops, setShops] = useState(null),
    [shop, setShop] = useState(null)
  const [routeState, setRouteState] = useState(null),
    [retry, setRetry] = useState(0)
  const side = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    api('config', {}, controller.signal)
      .then(setConfig)
      .catch(() => {})
    return () => controller.abort()
  }, [])
  const coords = orderedCoords(day.points)
  const routeKey = day.mode + ':' + coords
  const city = trip.destination || ''
  const direct = useMemo(() => straightRoute(day.points), [day.points])
  useEffect(() => {
    if (
      day.mode === 'line' ||
      day.points.length < 2 ||
      routeCache.has(routeKey)
    )
      return
    const controller = new AbortController()
    setRouteState(null)
    api('route', { coords, mode: day.mode, city }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (routeCache.size >= 100)
          routeCache.delete([...routeCache.keys()].find((k) => k !== sampleKey))
        routeCache.set(routeKey, result)
        setRouteState({ routeKey, result })
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setRouteState({ routeKey, error: e.message })
      })
    return () => controller.abort()
  }, [coords, routeKey, city, day.mode, retry, day.points.length])
  const route =
    day.points.length < 2
      ? null
      : day.mode === 'line'
        ? direct
        : routeCache.get(routeKey) ||
          (routeState?.routeKey === routeKey ? routeState.result : null)
  const error =
    day.mode !== 'line' && !route && routeState?.routeKey === routeKey
      ? routeState.error
      : null

  const updateTrip = (fn) =>
    changeBook(
      {
        ...book,
        trips: book.trips.map((t) => (t.id === trip.id ? fn(t) : t)),
      },
      trip.id,
    )
  function installTrip(t) {
    changeBook(
      {
        ...book,
        active: t.id,
        trips: [...book.trips.filter((existing) => existing.id !== t.id), t],
      },
      t.id,
    )
    resetView()
  }
  function deleteTrip(tripId) {
    const trips = book.trips.filter((t) => t.id !== tripId)
    if (!trips.length) return
    const active = book.active === tripId ? trips[0].id : book.active
    changeBook({ ...book, active, trips }, tripId)
    resetView()
  }
  const updateDay = (fn) =>
    updateTrip((t) => ({
      ...t,
      days: t.days.map((d) => (d.id === t.active ? fn(d) : d)),
    }))
  const close = () => setDialog(null)
  function resetView() {
    setNear(null)
    setShops(null)
    setShop(null)
    setSelected(null)
    setFocus(null)
    setMenu(null)
    setPicking(null)
    setDialog(null)
  }
  function switchDay(dayId) {
    resetView()
    updateTrip((t) => ({ ...t, active: dayId }))
  }
  function append(point) {
    const p = {
      time: point.time || '',
      budget: point.budget || '',
      note: point.note || '',
      category: point.category || 'other',
      highlight: !!point.highlight,
      name: point.name,
      address: point.address || '',
      lon: point.lon,
      lat: point.lat,
      id: id(),
    }
    updateDay((d) => ({ ...d, points: [...d.points, p] }))
    setSelected(p.id)
  }
  function movePoint(pointId, delta) {
    updateDay((d) => {
      const list = [...d.points],
        i = list.findIndex((p) => p.id === pointId),
        j = i + delta
      if (i < 0 || j < 0 || j >= list.length) return d
      ;[list[i], list[j]] = [list[j], list[i]]
      return { ...d, points: list }
    })
    setMenu(null)
  }
  function activatePlace(p) {
    setSelected(p.id)
    setFocus({ ...p })
    setMenu(null)
  }
  function startPick(draft = {}) {
    setPicking(draft)
    close()
    document.querySelector('.map-frame')?.scrollIntoView({ block: 'nearest' })
  }
  function picked(p) {
    setEdit({ ...picking, lon: p.lon, lat: p.lat })
    setPicking(null)
    setDialog('edit')
  }
  function leaveNearby() {
    setNear(null)
    setShops(null)
    setShop(null)
    setFocus(null)
  }
  const focusedShop = (p) => {
    setShop(p)
    setFocus({ ...p })
  }
  return (
    <div className="app">
      <header>
        <button
          className="brand"
          onClick={() => setDialog('trips')}
          title="打开我的行程"
        >
          <MapIcon size={30} strokeWidth={2} />
          <strong>行程地图</strong>
          <ChevronDown size={15} />
        </button>
        <span
          className={'saved' + (warning ? ' warning' : '')}
          role="status"
          title={detail}
        >
          {warning ? <AlertCircle size={16} /> : <CircleCheck size={16} />}
          {status}
          {canRetry && (
            <button onClick={retrySync} aria-label="重试文件同步">
              重试
            </button>
          )}
        </span>
      </header>
      <main>
        <aside ref={side}>
          {near ? (
            <Nearby
              day={day}
              initial={near}
              onClose={leaveNearby}
              onResults={setShops}
              onCenter={setFocus}
              focused={shop}
              onFocus={focusedShop}
              onAdd={(p) => {
                append(p)
                leaveNearby()
              }}
            />
          ) : (
            <>
              <div className="trip-head">
                <h1>{trip.title}</h1>
                <button
                  className="icon"
                  aria-label="修改行程名称"
                  onClick={() => setDialog('rename')}
                >
                  <Pencil size={16} />
                </button>
              </div>
              <div className="day-tabs">
                {trip.days.map((d, i) => (
                  <button
                    className={d.id === day.id ? 'active' : ''}
                    aria-pressed={d.id === day.id}
                    key={d.id}
                    onClick={() => switchDay(d.id)}
                  >
                    第 {i + 1} 天
                  </button>
                ))}
                <button
                  disabled={trip.days.length >= 30}
                  className="add-day"
                  onClick={() => setDialog('addDay')}
                >
                  <Plus size={15} />
                  新增一天
                </button>
              </div>
              <div className="section-head">
                <h2>{day.title || '行程点位'}</h2>
                <button className="day-date" onClick={() => setDialog('date')}>
                  <CalendarDays size={14} />
                  {day.date || '设置日期 / 当日信息'}
                </button>
              </div>
              {day.morningNote && <p className="day-note">{day.morningNote}</p>}
              <ol className="timeline">
                {day.points.map((p, i) => (
                  <li key={p.id}>
                    <button
                      className={'point-badge' + (i === 0 ? ' hotel' : '')}
                      title={'定位：' + p.name}
                      onClick={() => activatePlace(p)}
                    >
                      {i === 0 ? <Flag size={15} /> : i + 1}
                    </button>
                    <div className="point-body">
                      <button
                        className={
                          'point-name' + (selected === p.id ? ' active' : '')
                        }
                        onClick={() => activatePlace(p)}
                      >
                        {p.name}
                      </button>
                      <div className="stop-meta">
                        {p.time && <b>{p.time}</b>}
                        {p.category && p.category !== 'other' && (
                          <span>{categoryLabels[p.category]}</span>
                        )}
                        {p.budget && <span>{p.budget}</span>}
                      </div>
                      <small>
                        {i === 0
                          ? '起点' + (p.address ? ' · ' + p.address : '')
                          : p.address || '行程途经点'}
                      </small>
                      {p.note && <p className="stop-note">{p.note}</p>}
                      {i > 0 && route?.legs[i - 1] && (
                        <span className="leg-detail">
                          {legLabel(day.mode, route.legs[i - 1])}
                          {route.legs[i - 1].summary &&
                            ' · ' + route.legs[i - 1].summary}
                        </span>
                      )}
                    </div>
                    <button
                      className="icon more"
                      aria-label={'管理：' + p.name}
                      aria-expanded={menu === p.id}
                      onClick={() => setMenu(menu === p.id ? null : p.id)}
                    >
                      <Ellipsis size={18} />
                    </button>
                    {menu === p.id && (
                      <>
                        <button
                          className="menu-scrim"
                          aria-label="收起地点菜单"
                          onClick={() => setMenu(null)}
                        />
                        <div className="point-menu">
                          <button
                            onClick={() => {
                              setEdit(p)
                              setMenu(null)
                              setDialog('edit')
                            }}
                          >
                            <Pencil size={14} />
                            编辑地点
                          </button>
                          <button
                            disabled={i === 0}
                            onClick={() => movePoint(p.id, -1)}
                          >
                            <ArrowUp size={14} />
                            上移{i === 1 ? '为起点' : ''}
                          </button>
                          <button
                            disabled={i === day.points.length - 1}
                            onClick={() => movePoint(p.id, 1)}
                          >
                            <ArrowDown size={14} />
                            下移
                          </button>
                          <button
                            onClick={() => {
                              setEdit(p)
                              setMenu(null)
                              setDialog('remove')
                            }}
                          >
                            <Trash2 size={14} />
                            移除地点
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ol>
              {day.points.length === 0 && (
                <p className="empty">
                  <MapPin size={18} />
                  先添加酒店或当天的出发地。
                </p>
              )}
              <div className="main-actions">
                <button
                  className="primary"
                  disabled={day.points.length >= 80}
                  onClick={() => setDialog('add')}
                >
                  <Plus size={18} />
                  {day.points.length ? '添加地点' : '添加起点'}
                </button>
                <button
                  className="secondary"
                  disabled={!day.points.length}
                  onClick={() => {
                    setMenu(null)
                    setNear({
                      point:
                        day.points.find((p) => p.id === selected) ||
                        day.points[0],
                    })
                  }}
                >
                  <Store size={17} />
                  查找附近店铺
                </button>
              </div>
            </>
          )}
        </aside>
        <React.Suspense
          fallback={<section className="map-frame" aria-label="地图加载中" />}
        >
          <TripMap
            config={config}
            day={day}
            route={route}
            status={error}
            onRetry={() => setRetry((n) => n + 1)}
            onMode={(mode) => updateDay((d) => ({ ...d, mode }))}
            onPick={picked}
            picking={!!picking}
            cancelPick={() => {
              setPicking(null)
              if (picking.id || picking.name) {
                setEdit(picking)
                setDialog('edit')
              } else setDialog('add')
            }}
            onSelect={(p) => {
              setSelected(p.id)
              if (near) leaveNearby()
            }}
            selected={selected}
            shops={shops}
            onShop={focusedShop}
            focus={focus}
          />
        </React.Suspense>
      </main>
      {dialog === 'add' && (
        <AddPlaces
          isStart={!day.points.length}
          onClose={close}
          city={city}
          remaining={80 - day.points.length}
          center={day.points.at(-1)}
          onAdd={append}
          onMap={() => startPick()}
        />
      )}
      {dialog === 'edit' && (
        <EditPlace
          title={
            edit.id ? '编辑地点' : day.points.length ? '添加地点' : '添加起点'
          }
          point={edit}
          onClose={close}
          onMap={startPick}
          onSave={(p) => {
            if (p.id)
              updateDay((d) => ({
                ...d,
                points: d.points.map((s) => (s.id === p.id ? p : s)),
              }))
            else append(p)
            close()
          }}
        />
      )}
      {dialog === 'remove' && (
        <Dialog title="移除地点" onClose={close}>
          <p>
            从第 {dayIndex + 1} 天移除「{edit.name}」？
            {day.points[0]?.id === edit.id && day.points.length > 1
              ? '下一站将成为起点。'
              : ''}
          </p>
          <div className="two-actions">
            <button className="secondary" onClick={close}>
              取消
            </button>
            <button
              className="primary"
              onClick={() => {
                updateDay((d) => ({
                  ...d,
                  points: d.points.filter((p) => p.id !== edit.id),
                }))
                close()
              }}
            >
              确认移除
            </button>
          </div>
        </Dialog>
      )}
      {['addDay', 'date'].includes(dialog) && (
        <DayForm
          day={day}
          add={dialog === 'addDay'}
          onClose={close}
          onSave={(fields, reuse) => {
            if (dialog === 'date') updateDay((d) => ({ ...d, ...fields }))
            else {
              const d = makeDay(
                reuse && day.points.length
                  ? [{ ...day.points[0], id: id() }]
                  : [],
                fields.date,
              )
              updateTrip((t) => ({
                ...t,
                days: [...t.days, { ...d, ...fields }],
                active: d.id,
              }))
              resetView()
            }
            close()
          }}
        />
      )}
      {['rename', 'create'].includes(dialog) && (
        <TripName
          current={dialog === 'rename' ? trip.title : ''}
          onClose={close}
          destination={dialog === 'rename' ? city : ''}
          onSave={(title, destination) => {
            if (dialog === 'rename')
              updateTrip((t) => ({ ...t, title, destination }))
            else {
              const d = makeDay()
              let slug = slugifyTripId(title)
              if (book.trips.some((t) => t.id === slug))
                slug = slug.slice(0, 54) + '-' + id().slice(0, 8)
              installTrip(
                validateTrip({
                  id: slug,
                  title,
                  destination,
                  active: d.id,
                  days: [d],
                }).trip,
              )
            }
            close()
          }}
        />
      )}
      {dialog === 'trips' && (
        <TripList
          trips={book.trips}
          active={trip}
          config={config}
          onImport={installTrip}
          onDelete={deleteTrip}
          onClose={close}
          onCreate={() => setDialog('create')}
          onSelect={(active) => {
            changeBook({ ...book, active })
            resetView()
          }}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(<App />)
