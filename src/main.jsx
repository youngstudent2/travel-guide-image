import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Map as MapIcon,
  ChevronDown,
  CircleCheck,
  Pencil,
  Plus,
  Store,
  BedDouble,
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
  readPlan,
  straightRoute,
  key,
  distanceText,
  api,
} from './model'
import sample from './sample-route.json'
import TripMap from './TripMap'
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

const routeCache = new Map([[sample.coords, sample.route]])
function getBook() {
  try {
    const saved = JSON.parse(localStorage.getItem(key + '.trips'))
    if (
      saved?.trips?.some((t) => t.id === saved.active) &&
      saved.trips.every((t) => t.days?.some((d) => d.id === t.active))
    )
      return saved
  } catch {}
  const trip = { ...readPlan(), id: id() }
  return { active: trip.id, trips: [trip] }
}
function linkQuery() {
  const p = new URLSearchParams(location.search)
  if (
    !p.has('lon') ||
    !p.has('lat') ||
    !['美食', '咖啡', '购物'].includes(p.get('category'))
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
  const [book, setBook] = useState(getBook),
    [saved, setSaved] = useState(true)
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
  const [road, setRoad] = useState(null),
    [retry, setRetry] = useState(0)
  const side = useRef(null)
  useEffect(() => {
    try {
      localStorage.setItem(key + '.trips', JSON.stringify(book))
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }, [book])
  const coords = orderedCoords(day.points)
  const direct = useMemo(() => straightRoute(day.points), [day.points])
  useEffect(() => {
    if (day.mode !== 'road' || day.points.length < 2 || routeCache.has(coords))
      return
    const controller = new AbortController()
    setRoad(null)
    api('route', { coords }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (routeCache.size >= 100)
          routeCache.delete(routeCache.keys().next().value)
        routeCache.set(coords, result)
        setRoad({ coords, result })
      })
      .catch((e) => {
        if (!controller.signal.aborted) setRoad({ coords, error: e.message })
      })
    return () => controller.abort()
  }, [coords, day.mode, retry, day.points.length])
  const route =
    day.points.length < 2
      ? null
      : day.mode === 'line'
        ? direct
        : routeCache.get(coords) ||
          (road?.coords === coords ? road.result : null)
  const error =
    day.mode === 'road' && !route && road?.coords === coords ? road.error : null

  const updateTrip = (fn) =>
    setBook((b) => ({
      ...b,
      trips: b.trips.map((t) => (t.id === b.active ? fn(t) : t)),
    }))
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
        <span className={'saved' + (saved ? '' : ' warning')}>
          <CircleCheck size={16} />
          {saved ? '本机已保存' : '保存失败，请检查浏览器空间'}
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
                <button className="add-day" onClick={() => setDialog('addDay')}>
                  <Plus size={15} />
                  新增一天
                </button>
              </div>
              <div className="section-head">
                <h2>行程点位</h2>
                <button className="day-date" onClick={() => setDialog('date')}>
                  <CalendarDays size={14} />
                  {day.date || '设置日期'}
                </button>
              </div>
              <ol className="timeline">
                {day.points.map((p, i) => (
                  <li key={p.id}>
                    <button
                      className={'point-badge' + (i === 0 ? ' hotel' : '')}
                      title={'定位：' + p.name}
                      onClick={() => activatePlace(p)}
                    >
                      {i === 0 ? <BedDouble size={16} /> : i + 1}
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
                      <small>
                        {i === 0
                          ? '起点' + (p.address ? ' · ' + p.address : '')
                          : p.address || '行程途经点'}
                      </small>
                      {i > 0 && route?.legs[i - 1] && (
                        <span className="leg-detail">
                          {day.mode === 'road' ? '步行' : '直线'}{' '}
                          {distanceText(route.legs[i - 1].distance)}
                          {day.mode === 'road'
                            ? ' · 约 ' +
                              Math.round(route.legs[i - 1].duration / 60) +
                              ' 分钟'
                            : ''}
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
                <button className="primary" onClick={() => setDialog('add')}>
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
        <TripMap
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
      </main>
      {dialog === 'add' && (
        <AddPlaces
          isStart={!day.points.length}
          onClose={close}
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
          onSave={(date, reuse) => {
            if (dialog === 'date') updateDay((d) => ({ ...d, date }))
            else {
              const d = makeDay(
                reuse && day.points.length
                  ? [{ ...day.points[0], id: id() }]
                  : [],
                date,
              )
              updateTrip((t) => ({ ...t, days: [...t.days, d], active: d.id }))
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
          onSave={(title) => {
            if (dialog === 'rename') updateTrip((t) => ({ ...t, title }))
            else {
              const d = makeDay(),
                t = { id: id(), title, active: d.id, days: [d] }
              setBook((b) => ({ active: t.id, trips: [...b.trips, t] }))
              resetView()
            }
            close()
          }}
        />
      )}
      {dialog === 'trips' && (
        <TripList
          trips={book.trips}
          onClose={close}
          onCreate={() => setDialog('create')}
          onSelect={(active) => {
            setBook((b) => ({ ...b, active }))
            resetView()
          }}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(<App />)
