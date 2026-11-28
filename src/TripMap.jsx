import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import {
  Maximize,
  Download,
  BookOpen,
  Plus,
  Minus,
  Footprints,
  MoveUpRight,
  Car,
  TrainFront,
  Layers,
  RefreshCw,
  X,
} from 'lucide-react'
import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { distanceText, key, modeLabels } from './model'
import { distinctMapPoints, drawMapNames } from './MapNames.js'
import { downloadMapImage, downloadGuideImage } from './exportMap.js'

const modeIcons = {
  walk: Footprints,
  drive: Car,
  transit: TrainFront,
  line: MoveUpRight,
}
const osmUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const osmCredit =
  '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'
const cartoCredit =
  osmCredit + ' · © <a href="https://carto.com/attributions">CARTO</a>'
const tilePresets = {
  default: { label: '默认底图', url: osmUrl, credit: osmCredit },
  osm: { label: 'OpenStreetMap 标准', url: osmUrl, credit: osmCredit },
  grayscale: { label: 'OpenStreetMap 灰阶', url: osmUrl, credit: osmCredit, filter: 'grayscale(1)' },
  voyager: {
    label: 'Carto Voyager · 浅色',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    credit: cartoCredit,
  },
  positron: {
    label: 'Carto Positron · 极简',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    credit: cartoCredit,
  },
}
function cartoTileUrl(template) {
  try {
    const url = new URL(template)
    if (
      url.protocol === 'https:' &&
      (url.hostname === 'basemaps.cartocdn.com' ||
        url.hostname.endsWith('.basemaps.cartocdn.com'))
    )
      return url
  } catch {
    /* A custom template can also be relative. */
  }
  return null
}
function escapeText(value) {
  const span = document.createElement('span')
  span.textContent = value
  return span.innerHTML
}
const pos = (p) => [p.lat, p.lon]
function icon(content, type, size) {
  return L.divIcon({
    className: 'pin ' + type,
    html: content,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  })
}
function fit(map, places, legs = []) {
  const coords = places
    .map(pos)
    .concat(legs.flatMap((leg) => leg.path.map(([x, y]) => [y, x])))
  if (!coords.length) return
  if (coords.length === 1) {
    map.setView(coords[0], 15)
    return
  }
  const h = map.getSize().y
  map.fitBounds(L.latLngBounds(coords), {
    paddingTopLeft: [42, Math.min(105, h * 0.23)],
    paddingBottomRight: [42, Math.min(86, h * 0.21)],
    maxZoom: 16,
    animate: false,
  })
}

function drawArrows(map, group, { paths, labels, stops }, color) {
  group.clearLayers()
  const { x: width, y: height } = map.getSize()
  for (const arrow of routeArrows(paths, { labels, stops, width, height })) {
    const html =
      '<svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="' +
      arrowGlyph +
      '" transform="rotate(' +
      arrow.angle +
      ')" fill="' +
      color +
      '" stroke="white" stroke-width="2.3" stroke-linejoin="round" paint-order="stroke fill"/></svg>'
    const loc = map.containerPointToLatLng([arrow.x, arrow.y])
    L.marker(loc, {
      icon: icon(html, 'arrow', Math.round(24 * arrow.scale)),
      interactive: false,
      keyboard: false,
      zIndexOffset: -500,
    }).addTo(group)
  }
}

export default function TripMap({
  day,
  config,
  route,
  status,
  onMode,
  onRetry,
  onPick,
  picking,
  cancelPick,
  selected,
  onSelect,
  shops,
  onShop,
  focus,
}) {
  const container = useRef(null),
    mapRef = useRef(null),
    latest = useRef(null)
  latest.current = { onSelect, onPick, onShop, picking, day, route, shops }
  const [tilesFailed, setTilesFailed] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const tileLayer = useRef(null)
  const [preset, setPreset] = useState(() => {
    try {
      const saved = localStorage.getItem(key + '.tile')
      return Object.hasOwn(tilePresets, saved) ? saved : 'default'
    } catch {
      return 'default'
    }
  })
  const tile = tilePresets[preset]
  const template = (preset === 'default' && config?.tileUrl) || tile.url
  const carto = cartoTileUrl(template)
  // CARTO serves a successful PNG watermark for anonymous raster requests.
  // Only reuse a public basemap key from a configured CARTO host.
  const cartoKey = cartoTileUrl(config?.tileUrl)?.searchParams.get('key')
  const needsCartoKey = carto && !cartoKey
  let tileUrl = template
  let credit =
    preset === 'default' && config?.tileAttribution
      ? escapeText(config.tileAttribution)
      : tile.credit
  if (needsCartoKey) {
    tileUrl = osmUrl
    credit = osmCredit
  } else if (carto) {
    if (preset !== 'default') tileUrl += '?key=' + encodeURIComponent(cartoKey)
    credit = cartoCredit
  }
  const ModeIcon = modeIcons[day.mode]
  const stroke = day.mode === 'line' ? '#a84b2a' : '#147759'
  const coordsKey = day.points.map((p) => p.lon + ',' + p.lat).join(';')
  useEffect(() => {
    const map = L.map(container.current, {
      zoomControl: false,
      zoomSnap: 0.25,
      scrollWheelZoom: true,
      attributionControl: true,
    }).setView([30.251, 120.14], 14)
    map.attributionControl.setPrefix(false)
    mapRef.current = map
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(container.current)
    map.on('click', (event) => {
      if (latest.current.picking)
        latest.current.onPick({ lon: event.latlng.lng, lat: event.latlng.lat })
    })
    L.control
      .scale({ imperial: false, position: 'bottomright', maxWidth: 80 })
      .addTo(map)
    return () => {
      observer.disconnect()
      map.remove()
      mapRef.current = null
    }
  }, [])
  useEffect(() => {
    setTilesFailed(false)
    let successes = 0,
      failures = 0
    const tiles = L.tileLayer(tileUrl, {
      maxZoom: 19,
      crossOrigin: true,
      attribution: credit,
    })
      .on('loading', () => {
        successes = failures = 0
      })
      .on('tileload', () => {
        successes++
      })
      .on('tileerror', () => {
        failures++
      })
      .on('load', () => setTilesFailed(failures > 0 && successes === 0))
      .addTo(mapRef.current)
    tiles.getContainer().style.filter = tile.filter || ''
    tileLayer.current = tiles
    return () => {
      tiles.remove()
      tiles.off()
    }
  }, [tileUrl, credit, tile.filter])
  useEffect(() => {
    fit(mapRef.current, day.points, latest.current.route?.legs)
  }, [coordsKey, day.id])
  useEffect(() => {
    const map = mapRef.current
    if (focus)
      map.setView(pos(focus), Math.max(map.getZoom(), 15), { animate: false })
  }, [focus])
  const previousShops = useRef(null)
  useEffect(() => {
    if (shops?.length) fit(mapRef.current, shops)
    else if (previousShops.current?.length)
      fit(mapRef.current, latest.current.day.points, latest.current.route?.legs)
    previousShops.current = shops
  }, [shops])
  useEffect(() => {
    const map = mapRef.current
    const layer = L.layerGroup().addTo(map)
    const labels = L.layerGroup().addTo(map)
    const arrows = L.layerGroup().addTo(map)
    const entries = [
      ...day.points.map((point, i) => ({
        point,
        type: i === 0 ? 'start' : 'stop',
        color: i === 0 ? '#884126' : '#174a3c',
        click: () =>
          latest.current.picking
            ? latest.current.onPick(point)
            : latest.current.onSelect(point),
      })),
      ...(shops || []).map((point) => ({
        point,
        type: 'shop',
        color: '#8b4b29',
        click: () => latest.current.onShop(point),
      })),
    ]
    for (const { point, type, click } of distinctMapPoints(entries)) {
      L.marker(pos(point), {
        title: point.name,
        alt: point.name,
        icon: icon('', type + (point.id === selected ? ' selected' : ''), 13),
        zIndexOffset: 1000,
      })
        .on('click', click)
        .addTo(layer)
    }
    const updateLabels = () => {
      const layout = drawMapNames(map, labels, entries, route?.legs || [])
      drawArrows(map, arrows, layout, stroke)
    }
    updateLabels()
    map.on('zoomend moveend resize', updateLabels)
    return () => {
      map.off('zoomend moveend resize', updateLabels)
      arrows.remove()
      labels.remove()
      layer.remove()
    }
  }, [day.points, selected, shops, route, stroke])
  useEffect(() => {
    const map = mapRef.current,
      lines = L.layerGroup().addTo(map)
    const attribution =
      route?.source && day.mode !== 'line'
        ? escapeText(modeLabels[day.mode] + '路线 · ' + route.source)
        : ''
    if (attribution) map.attributionControl.addAttribution(attribution)
    for (const leg of route?.legs || []) {
      const coords = leg.path.map(([x, y]) => [y, x])
      L.polyline(coords, {
        color: '#fff',
        opacity: 0.92,
        weight: 8,
        interactive: false,
      }).addTo(lines)
      L.polyline(coords, {
        color: stroke,
        weight: 4.8,
        interactive: false,
        dashArray: day.mode === 'line' ? '9 6' : undefined,
      }).addTo(lines)
    }
    return () => {
      lines.remove()
      if (attribution) map.attributionControl.removeAttribution(attribution)
    }
  }, [route, day.mode, stroke])

  async function exportImage(download) {
    setExportError('')
    setExporting(true)
    try {
      await download(mapRef.current, tileLayer.current, day, route, shops)
    } catch (error) {
      setExportError(
        error.name === 'SecurityError'
          ? '底图暂时无法导出，请刷新地图后重试。'
          : error.message,
      )
    } finally {
      setExporting(false)
    }
  }

  return (
    <section
      className={'map-frame' + (picking ? ' picking' : '')}
      aria-label="行程地图"
    >
      <div className="map-canvas" ref={container} />
      <div className="mode-switch floating">
        {Object.entries(modeIcons).map(([v, Icon]) => (
          <button
            key={v}
            aria-pressed={day.mode === v}
            onClick={() => onMode(v)}
          >
            <Icon size={16} />
            {modeLabels[v]}
          </button>
        ))}
        <label className="tile-picker" title="切换底图">
          <Layers size={16} aria-hidden="true" />
          <select
            aria-label="切换底图"
            value={preset}
            onChange={(e) => {
              setPreset(e.target.value)
              try {
                localStorage.setItem(key + '.tile', e.target.value)
              } catch {
                /* Session preference still applies. */
              }
            }}
          >
            {Object.entries(tilePresets).map(([value, item]) => (
              <option key={value} value={value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <button
        className="map-fit map-control floating"
        title="显示全程"
        aria-label="显示全程"
        onClick={() =>
          fit(mapRef.current, [...day.points, ...(shops || [])], route?.legs)
        }
      >
        <Maximize size={18} />
      </button>
      {[
        ['map-export', '保存高清地图图片', Download, downloadMapImage],
        ['guide-export', '保存当日攻略长图', BookOpen, downloadGuideImage],
      ].map(([className, label, Icon, download]) => (
        <button
          key={className}
          className={className + ' map-control floating'}
          title={label}
          aria-label={label}
          disabled={
            exporting || !day.points.length || (day.points.length > 1 && !route)
          }
          onClick={() => exportImage(download)}
        >
          <Icon size={18} />
        </button>
      ))}
      {needsCartoKey && !picking && (
        <div className="carto-notice floating" role="status">
          Carto 需要 Key，当前显示 OpenStreetMap。请在 TILE_URL 中配置带 key
          参数的 Carto 地址。
        </div>
      )}
      {exportError && (
        <div className="map-export-error floating" role="alert">
          {exportError}
          <button aria-label="关闭提示" onClick={() => setExportError('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {picking && (
        <div className="pick-tip floating">
          点击地图选择地点
          <button onClick={cancelPick} aria-label="取消选点">
            <X size={16} />
          </button>
        </div>
      )}
      {tilesFailed && (
        <button
          className="tile-error floating"
          onClick={() => tileLayer.current.redraw()}
        >
          底图加载失败 · 重试
        </button>
      )}
      <div className="map-zooms floating">
        {[
          [Plus, 1, '放大'],
          [Minus, -1, '缩小'],
        ].map(([Icon, n, label]) => (
          <button
            className="map-control"
            key={label}
            aria-label={label}
            onClick={() => mapRef.current.setZoom(mapRef.current.getZoom() + n)}
          >
            <Icon size={18} />
          </button>
        ))}
      </div>
      <div className="route-summary floating" role="status">
        <ModeIcon size={19} />
        {route ? (
          <>
            <span>
              {day.mode === 'line' ? '直线总长' : modeLabels[day.mode] + '全程'}{' '}
              <b>{distanceText(route.distance)}</b>
            </span>
            {day.mode !== 'line' && Number.isFinite(route.duration) && (
              <span className="duration">
                约 <b>{Math.round(route.duration / 60)}</b> 分钟
              </span>
            )}
            {route.source && <small>{route.source}</small>}
          </>
        ) : (
          <span>
            {status ||
              (day.points.length < 2
                ? '添加起点和途经点后绘制路线'
                : '正在规划' + modeLabels[day.mode] + '路线…')}
          </span>
        )}
        {status && day.points.length >= 2 && (
          <>
            <button title="重新规划" aria-label="重新规划" onClick={onRetry}>
              <RefreshCw size={15} /> 重试
            </button>
            {day.mode !== 'walk' && (
              <button onClick={() => onMode('walk')}>改用步行</button>
            )}
            <button onClick={() => onMode('line')}>改用直线</button>
          </>
        )}
      </div>
    </section>
  )
}
