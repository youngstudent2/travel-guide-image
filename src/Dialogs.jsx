import { useEffect, useRef, useState } from 'react'
import {
  MapPin,
  MousePointer2,
  Plus,
  Search,
  X,
  ChevronRight,
} from 'lucide-react'
import { api } from './model'
import { coordinate } from '../shared/geo'

export function Dialog({ title, onClose, children }) {
  const ref = useRef(null)
  useEffect(() => {
    ref.current.showModal()
  }, [])
  return (
    <dialog ref={ref} onCancel={onClose} aria-label={title}>
      <div className="dialog-head">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function AddPlaces({ onClose, center, onAdd, onMap, isStart }) {
  const [input, setInput] = useState(''),
    [queue, setQueue] = useState([]),
    [results, setResults] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const controller = useRef(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function search(list, bias = center) {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setQueue(list)
    setResults(null)
    setError('')
    setBusy(true)
    try {
      setResults(
        await api(
          'search',
          { q: list[0], ...(bias ? { lat: bias.lat, lon: bias.lon } : {}) },
          request.signal,
        ),
      )
    } catch (e) {
      if (!request.signal.aborted) setError(e.message)
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }
  function next(place) {
    if (place) onAdd(place)
    const remaining = queue.slice(1)
    if (!remaining.length) {
      onClose()
      return
    }
    setInput(remaining.join('\n'))
    search(remaining, place || center)
  }
  const submit = (e) => {
    e.preventDefault()
    const lines = input
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (lines.length) search(lines)
  }
  return (
    <Dialog title={isStart ? '添加起点和途经点' : '添加地点'} onClose={onClose}>
      <form onSubmit={submit}>
        <label htmlFor="places">地点名或地址</label>
        <textarea
          id="places"
          autoFocus
          rows="3"
          placeholder={'每行一个地点，可加城市名\n例如：杭州 岳王庙'}
          value={input}
          onChange={(e) => {
            controller.current?.abort()
            setBusy(false)
            setInput(e.target.value)
            setQueue([])
            setResults(null)
            setError('')
          }}
        />
        <div className="two-actions">
          <button type="button" className="secondary" onClick={onMap}>
            <MousePointer2 size={16} />
            地图选点
          </button>
          <button className="primary" disabled={!input.trim() || busy}>
            <Search size={16} />
            {busy ? '正在查找…' : '搜索地点'}
          </button>
        </div>
      </form>
      {queue.length > 0 && (
        <div className="results">
          <div className="result-title">
            <strong>确认「{queue[0]}」</strong>
            {queue.length > 1 && (
              <button className="text-button" onClick={() => next(null)}>
                跳过本项
              </button>
            )}
          </div>
          {error && <p role="alert">{error}</p>}
          {results?.length === 0 && (
            <p>未找到匹配地点，可加上城市名重试，或直接在地图上选点。</p>
          )}
          {results?.map((p, i) => (
            <button className="result" key={i} onClick={() => next(p)}>
              <MapPin size={16} />
              <span>
                <b>{p.name}</b>
                <small>{p.address}</small>
              </span>
              <Plus size={17} />
            </button>
          ))}
        </div>
      )}
    </Dialog>
  )
}

export function EditPlace({ point, onClose, onSave, onMap, title }) {
  const [name, setName] = useState(point.name || ''),
    [address, setAddress] = useState(point.address || '')
  const [lat, setLat] = useState(String(point.lat)),
    [lon, setLon] = useState(String(point.lon))
  const valid =
    name.trim() &&
    lat.trim() &&
    lon.trim() &&
    coordinate(Number(lon), Number(lat))
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (valid)
            onSave({
              ...point,
              name: name.trim(),
              address: address.trim(),
              lat: Number(lat),
              lon: Number(lon),
            })
        }}
      >
        <label>
          地点名称
          <input
            autoFocus
            required
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          地址或备注
          <input
            value={address}
            maxLength={400}
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <div className="field-pair">
          <label>
            经度（WGS84）
            <input
              required
              type="number"
              step="any"
              min="-180"
              max="180"
              value={lon}
              onChange={(e) => setLon(e.target.value)}
            />
          </label>
          <label>
            纬度
            <input
              required
              type="number"
              min="-85.05"
              max="85.05"
              step="any"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
            />
          </label>
        </div>
        <div className="two-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => onMap({ ...point, name, address })}
          >
            <MousePointer2 size={16} />
            重新选点
          </button>
          <button className="primary" disabled={!valid}>
            保存地点
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function DayForm({ day, add, onClose, onSave }) {
  const next = day.date ? new Date(day.date + 'T12:00:00Z') : null
  if (next && add) next.setUTCDate(next.getUTCDate() + 1)
  const [date, setDate] = useState(next ? next.toISOString().slice(0, 10) : ''),
    [reuse, setReuse] = useState(!!day.points.length)
  return (
    <Dialog title={add ? '新增一天' : '设置日期'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSave(date, reuse)
        }}
      >
        <label>
          出行日期（选填）
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {add && day.points.length > 0 && (
          <label className="check">
            <input
              type="checkbox"
              checked={reuse}
              onChange={(e) => setReuse(e.target.checked)}
            />
            沿用起点「{day.points[0].name}」
          </label>
        )}
        <button className="primary full">
          {add ? '创建当天行程' : '保存日期'}
        </button>
      </form>
    </Dialog>
  )
}

export function TripName({ current = '', onSave, onClose }) {
  const [name, setName] = useState(current)
  return (
    <Dialog title={current ? '修改行程名称' : '新建行程'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onSave(name.trim())
        }}
      >
        <label>
          行程名称
          <input
            autoFocus
            required
            value={name}
            maxLength={80}
            placeholder="例如：成都周末两日游"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button className="primary full" disabled={!name.trim()}>
          {current ? '保存名称' : '创建行程'}
        </button>
      </form>
    </Dialog>
  )
}
export function TripList({ trips, onSelect, onCreate, onClose }) {
  return (
    <Dialog title="我的行程" onClose={onClose}>
      {trips.map((t) => (
        <button className="result" key={t.id} onClick={() => onSelect(t.id)}>
          <span>
            <b>{t.title}</b>
            <small>{t.days.length} 天</small>
          </span>
          <ChevronRight size={17} />
        </button>
      ))}
      <a className="result" href="/local-itineraries/index.html">
        <span><b>成都行程图册</b><small>11 月 21–24 日 · 分日高清图</small></span>
        <ChevronRight size={17} />
      </a>
      <button className="primary full" onClick={onCreate}>
        <Plus size={17} />
        新建行程
      </button>
    </Dialog>
  )
}
