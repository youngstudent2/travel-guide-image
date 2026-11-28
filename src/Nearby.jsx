import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  ExternalLink,
  MapPin,
  Plus,
  Search,
  Star,
} from 'lucide-react'
import { api, distanceText, nearbyCategories } from './model'
import { amapNearbyUrl } from '../shared/amap.js'

export default function Nearby({
  day,
  initial,
  onClose,
  onResults,
  onFocus,
  onCenter,
  focused,
  onAdd,
}) {
  const [anchor, setAnchor] = useState(initial?.point || day.points[0])
  const [category, setCategory] = useState(initial?.category || '美食')
  const [radius, setRadius] = useState(1500)
  const [attempt, setAttempt] = useState(0),
    [data, setData] = useState(null),
    [error, setError] = useState(''),
    [sort, setSort] = useState(initial?.sort || 'default')
  const [keyword, setKeyword] = useState(initial?.keyword || ''),
    [draft, setDraft] = useState(initial?.keyword || '')
  useEffect(() => {
    if (anchor) onCenter({ ...anchor })
  }, [anchor, onCenter])
  useEffect(() => {
    const request = new AbortController()
    setError('')
    setData(null)
    onResults(null)
    if (!anchor) return
    api(
      'nearby',
      { lon: anchor.lon, lat: anchor.lat, category, keyword, radius },
      request.signal,
    )
      .then((result) => {
        if (!request.signal.aborted) {
          setData(result)
          onResults(result.places)
        }
      })
      .catch((e) => {
        if (!request.signal.aborted) setError(e.message)
      })
    return () => request.abort()
  }, [anchor, category, keyword, radius, attempt, onResults])
  const rows = (data?.places || []).map((p, i) => ({ ...p, number: i + 1 }))
  if (sort === 'rating')
    rows.sort(
      (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.distance - b.distance,
    )
  if (sort === 'distance') rows.sort((a, b) => a.distance - b.distance)
  return (
    <section className="nearby">
      <button className="back" onClick={onClose}>
        <ArrowLeft size={16} />
        返回当天行程
      </button>
      <h1>附近店铺</h1>
      <label>
        以此地点为中心
        <select
          aria-label="附近搜索中心"
          value={anchor?.id || 'link'}
          onChange={(e) =>
            setAnchor(
              day.points.find((p) => p.id === e.target.value) || initial.point,
            )
          }
        >
          {initial?.point &&
            !day.points.some((p) => p.id === initial.point.id) && (
              <option value={initial.point.id || 'link'}>地图指定位置</option>
            )}
          {day.points.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="sort-label">搜索范围
        <select value={radius} onChange={e => setRadius(Number(e.target.value))}>
          {[1000, 1500, 3000].map(r => <option key={r} value={r}>{r / 1000} 公里</option>)}
        </select>
      </label>
      <div className="categories">
        {Object.keys(nearbyCategories).map((c) => (
          <button
            aria-pressed={category === c}
            key={c}
            onClick={() => {
              setKeyword('')
              setDraft('')
              setCategory(c)
            }}
          >
            {c}
          </button>
        ))}
      </div>
      <form
        className="keyword-search"
        onSubmit={(e) => {
          e.preventDefault()
          setKeyword(draft.trim())
        }}
      >
        <input
          aria-label="店名或菜系"
          placeholder="店名或菜系，如火锅"
          maxLength={60}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button className="secondary" aria-label="搜索店铺">
          <Search size={15} />
        </button>
      </form>
      {anchor && (
        <a
          className="amap-link"
          href={amapNearbyUrl(anchor, keyword || category)}
          target="_blank"
          rel="noreferrer"
        >
          在高德地图查看周边 <ExternalLink size={13} />
        </a>
      )}
      {data && (
        <>
          <div className="near-source">
            <MapPin size={14} />
            {(data.radius || radius) / 1000} 公里内 · {data.source}
          </div>
          <label className="sort-label">
            排序
            <select aria-label="店铺排序" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="default">
                {data.source === 'OpenStreetMap'
                  ? '默认（距离）'
                  : '高德推荐（扫街榜优先）'}
              </option>
              <option value="distance">距离优先</option>
              {data.source !== 'OpenStreetMap' && (
                <option value="rating">评分优先</option>
              )}
            </select>
          </label>
        </>
      )}
      {error ? (
        <div className="empty" role="alert">
          <p>{error}</p>
          <button
            className="secondary"
            onClick={() => setAttempt((n) => n + 1)}
          >
            重新查找
          </button>
        </div>
      ) : !data ? (
        <p className="empty" role="status">
          <Search size={17} />
          正在查询附近店铺…
        </p>
      ) : rows.length === 0 ? (
        <p className="empty">周边暂无匹配店铺，可切换地点或类别。</p>
      ) : (
        rows.map((p) => (
          <div
            className={'shop-row' + (focused?.id === p.id ? ' chosen' : '')}
            key={p.id || p.name + p.lat}
          >
            <button className="shop-name" onClick={() => onFocus(p)}>
              <i>{p.number}</i>
              <span>
                <b>{p.name}</b>
                <small>
                  {distanceText(p.distance)}
                  {p.address ? ' · ' + p.address : ''}
                </small>
                <small>
                  <Star size={12} />{' '}
                  {p.rating == null ? '暂无评分' : p.rating.toFixed(1) + ' 分'}
                </small>
              </span>
            </button>
            <button
              className="icon"
              disabled={day.points.length >= 80}
              onClick={() => onAdd({ ...p, category: nearbyCategories[category] })}
              title={'加入行程：' + p.name}
              aria-label={'加入行程：' + p.name}
            >
              <Plus size={17} />
            </button>
          </div>
        ))
      )}
      {data?.source === 'OpenStreetMap' && (
        <p className="source-note">
          当前使用开放地图，按距离查找。商户详情可在高德地图查看。
        </p>
      )}
    </section>
  )
}
