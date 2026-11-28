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
  Route,
  RefreshCw,
  X,
} from 'lucide-react'
import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { distanceText } from './model'
import { drawMapNames } from './MapNames.js'
import { downloadMapImage, downloadGuideImage } from './exportMap.js'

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

function drawArrows(map, group, { paths, labels, stops }) {
  group.clearLayers()
  const { x: width, y: height } = map.getSize()
  for (const arrow of routeArrows(paths, { labels, stops, width, height })) {
    const html = '<svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="' +
      arrowGlyph + '" transform="rotate(' + arrow.angle +
      ')" fill="#086047" stroke="white" stroke-width="2.3" stroke-linejoin="round" paint-order="stroke fill"/></svg>'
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
  const coordsKey = day.points.map((p) => p.lon + ',' + p.lat).join(';')
  useEffect(() => {
    const map = L.map(container.current, {
      zoomControl: false,
      zoomSnap: 0.25,
      scrollWheelZoom: true,
      attributionControl: true,
    }).setView([30.251, 120.14], 14)
    map.attributionControl.setPrefix(false)
    const tiles = L.tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        crossOrigin: true,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      },
    ).addTo(map)
    let successes = 0,
      failures = 0
    tiles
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
    tileLayer.current = tiles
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
    for (const { point, type, click } of entries) {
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
      drawArrows(map, arrows, layout)
    }
    updateLabels()
    map.on('zoomend moveend resize', updateLabels)
    return () => {
      map.off('zoomend moveend resize', updateLabels)
      arrows.remove()
      labels.remove()
      layer.remove()
    }
  }, [day.points, selected, shops, route])
  useEffect(() => {
    const map = mapRef.current,
      lines = L.layerGroup().addTo(map)
    const attribution =
      '<a href="https://routing.openstreetmap.de/" target="_blank" rel="noreferrer">步行路线 OSRM</a>'
    if (route && day.mode === 'road')
      map.attributionControl.addAttribution(attribution)
    for (const leg of route?.legs || []) {
      const coords = leg.path.map(([x, y]) => [y, x])
      L.polyline(coords, {
        color: '#fff',
        opacity: 0.92,
        weight: 8,
        interactive: false,
      }).addTo(lines)
      L.polyline(coords, {
        color: '#147759',
        weight: 4.8,
        interactive: false,
        dashArray: day.mode === 'line' ? '9 6' : undefined,
      }).addTo(lines)
    }
    return () => {
      lines.remove()
      if (route && day.mode === 'road')
        map.attributionControl.removeAttribution(attribution)
    }
  }, [route, day.mode])

  async function exportImage(download) {
    setExportError('')
    setExporting(true)
    try {
      await download(
        mapRef.current,
        tileLayer.current,
        day,
        route,
        shops,
      )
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
        {[
          ['road', Route, '道路路线'],
          ['line', MoveUpRight, '直线箭头'],
        ].map(([v, Icon, label]) => (
          <button
            key={v}
            aria-pressed={day.mode === v}
            onClick={() => onMode(v)}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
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
          disabled={exporting || !day.points.length || (day.points.length > 1 && !route)}
          onClick={() => exportImage(download)}
        >
          <Icon size={18} />
        </button>
      ))}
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
        {day.mode === 'road' ? (
          <Footprints size={19} />
        ) : (
          <MoveUpRight size={19} />
        )}
        {route ? (
          <>
            <span>
              {day.mode === 'road' ? '步行全程' : '直线总长'}{' '}
              <b>{distanceText(route.distance)}</b>
            </span>
            {day.mode === 'road' && (
              <span className="duration">
                约 <b>{Math.round(route.duration / 60)}</b> 分钟
              </span>
            )}
          </>
        ) : (
          <span>
            {status ||
              (day.points.length < 2
                ? '添加起点和途经点后绘制路线'
                : '正在规划步行路线…')}
          </span>
        )}
        {status && day.points.length >= 2 && (
          <button title="重新规划" aria-label="重新规划" onClick={onRetry}>
            <RefreshCw size={15} />
          </button>
        )}
      </div>
    </section>
  )
}
