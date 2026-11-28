import { useEffect, useRef, useState } from 'react'
import {
  MapPin,
  MousePointer2,
  Plus,
  Search,
  X,
  ChevronRight,
  Trash2,
} from 'lucide-react'
import { validateTrip, VALID_CATEGORIES } from '../shared/trip-schema.js'
import { api, categoryLabels } from './model'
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

export function AddPlaces({
  onClose,
  center,
  onAdd,
  onMap,
  isStart,
  city,
  remaining,
}) {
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
      const result = await api(
        'search',
        {
          q: list[0],
          provider: 'auto',
          city,
          ...(bias ? { lat: bias.lat, lon: bias.lon } : {}),
        },
        request.signal,
      )
      if (!request.signal.aborted)
        setResults(Array.isArray(result) ? result : result.places)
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
    if (lines.length > remaining) {
      setError('当天还可添加 ' + remaining + ' 个地点。')
      return
    }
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
      {!queue.length && error && <p role="alert">{error}</p>}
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
  const [details, setDetails] = useState({
    time: point.time || '',
    budget: point.budget || '',
    note: point.note || '',
    category: point.category || 'other',
    highlight: !!point.highlight,
  })
  const field = (name) => ({
    value: details[name],
    onChange: (e) => setDetails({ ...details, [name]: e.target.value }),
  })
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
              ...details,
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
            maxLength={120}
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
            时间
            <input {...field('time')} maxLength={40} placeholder="09:00" />
          </label>
          <label>
            预算
            <input {...field('budget')} maxLength={80} placeholder="门票 ¥25" />
          </label>
        </div>
        <label>
          类别
          <select aria-label="类别" {...field('category')}>
            {VALID_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabels[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          地点笔记
          <textarea
            aria-label="地点笔记"
            {...field('note')}
            maxLength={500}
            rows={2}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={details.highlight}
            onChange={(e) =>
              setDetails({ ...details, highlight: e.target.checked })
            }
          />
          在攻略长图中高亮展示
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
              min="-85.05112878"
              max="85.05112878"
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
            onClick={() =>
              onMap({ ...point, ...details, name, address, lon, lat })
            }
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
  const [date, setDate] = useState(
      next && Number.isFinite(next.getTime())
        ? next.toISOString().slice(0, 10)
        : '',
    ),
    [reuse, setReuse] = useState(!!day.points.length)
  const [meta, setMeta] = useState(() =>
    Object.fromEntries(
      ['title', 'subtitle', 'morningTitle', 'morningNote'].map((k) => [
        k,
        add ? '' : day[k] || '',
      ]),
    ),
  )
  return (
    <Dialog title={add ? '新增一天' : '设置日期 / 当日信息'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ ...meta, date }, reuse)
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
        {[
          ['title', '当日标题', 120],
          ['subtitle', '副标题', 200],
          ['morningTitle', '出发提示标题', 80],
          ['morningNote', '出发提示内容', 400],
        ].map(([key, label, maxLength]) => {
          const Input = key === 'morningNote' ? 'textarea' : 'input'
          return (
            <label key={key}>
              {label}
              <Input
                aria-label={label}
                value={meta[key]}
                maxLength={maxLength}
                onChange={(e) => setMeta({ ...meta, [key]: e.target.value })}
              />
            </label>
          )
        })}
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
          {add ? '创建当天行程' : '保存当日信息'}
        </button>
      </form>
    </Dialog>
  )
}

export function TripName({ current = '', destination = '', onSave, onClose }) {
  const [name, setName] = useState(current)
  const [city, setCity] = useState(destination)
  return (
    <Dialog title={current ? '修改行程名称' : '新建行程'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim()) onSave(name.trim(), city.trim())
        }}
      >
        <label>
          行程名称
          <input
            autoFocus
            required
            value={name}
            maxLength={120}
            placeholder="例如：京都三日漫步"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          目的地
          <input
            value={city}
            maxLength={80}
            placeholder="城市名称"
            onChange={(e) => setCity(e.target.value)}
          />
        </label>
        <button className="primary full" disabled={!name.trim()}>
          {current ? '保存名称' : '创建行程'}
        </button>
      </form>
    </Dialog>
  )
}
export function TripList({
  trips,
  active,
  config,
  onImport,
  onDelete,
  onSelect,
  onCreate,
  onClose,
}) {
  const fileInput = useRef(null)
  const [error, setError] = useState('')
  async function importFile(event) {
    const file = event.target.files[0]
    event.target.value = ''
    if (!file) return
    try {
      const result = validateTrip(
        JSON.parse((await file.text()).replace(/^\uFEFF/, '')),
      )
      if (!result.ok) throw Error(result.errors.join('\n'))
      if (
        trips.some((t) => t.id === result.trip.id) &&
        !window.confirm('替换同一标识的行程「' + result.trip.title + '」？')
      )
        return
      onImport(result.trip)
    } catch (e) {
      setError('导入失败 · ' + e.message)
    }
  }
  function exportFile() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(active, null, 2) + '\n'], {
        type: 'application/json',
      }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = active.id + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }
  return (
    <Dialog title="我的行程" onClose={onClose}>
      <p className="config-status">
        {config?.amapConfigured
          ? '高德地图 Key 已配置'
          : config?.amapConfigured === false
            ? '未配置高德 Key · 当前使用 OSM 兜底'
            : '高德地图配置状态未知'}
      </p>
      {trips.map((t) => (
        <div className="trip-row" key={t.id}>
          <button
            className="result"
            aria-current={t.id === active.id ? 'true' : undefined}
            onClick={() => onSelect(t.id)}
          >
            <span>
              <b>{t.title}</b>
              <small>
                {t.days.length} 天 {t.destination && <em>{t.destination}</em>}
              </small>
            </span>
            <ChevronRight size={17} />
          </button>
          {trips.length > 1 && (
            <button
              className="icon"
              aria-label={'删除行程：' + t.title}
              onClick={() => {
                if (window.confirm('删除行程「' + t.title + '」及其本地文件？'))
                  onDelete(t.id)
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      ))}
      <input
        type="file"
        ref={fileInput}
        accept=".json"
        aria-label="导入行程 JSON"
        hidden
        onChange={importFile}
      />
      <div className="two-actions json-actions">
        <button className="secondary" onClick={() => fileInput.current.click()}>
          导入行程 JSON
        </button>
        <button className="secondary" onClick={exportFile}>
          导出当前行程 JSON
        </button>
      </div>
      {error && (
        <p className="import-error" role="alert">
          {error}
        </p>
      )}
      <button className="primary full" onClick={onCreate}>
        <Plus size={17} />
        新建行程
      </button>
    </Dialog>
  )
}
