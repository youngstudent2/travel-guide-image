import { useEffect, useMemo, useRef, useState } from 'react'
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
  Layers,
  RefreshCw,
  X,
} from 'lucide-react'
import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { legTransports, usedTransportStyles } from '../shared/transport.js'
import { distanceText } from './model.js'
import { distinctMapPoints, drawMapNames, mixedLegCounts, transportPills } from './MapNames.js'
import { downloadMapImage, downloadGuideImage } from './exportMap.js'

const modes = [
  { value: 'walk', label: '步行路线', Icon: Footprints },
  { value: 'line', label: '直线箭头', Icon: MoveUpRight },
]
const tileKey = 'travel-guide-planner.v1.tile'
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
    label: 'Carto Voyager',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    credit: cartoCredit,
  },
  positron: {
    label: 'Carto Positron',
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

function drawRouteMarkers(map, group, { paths, labels, stops }, styles) {
  group.clearLayers()
  const { x: width, y: height } = map.getSize()
  const pills = transportPills(paths, styles, labels, stops, width, height, 72)
  for (const { x, y, w, h, style } of pills) {
    const badge = document.createElement('span')
    badge.textContent = style.shortLabel
    badge.dataset.transport = style.kind
    Object.assign(badge.style, {
      background: style.pillBg, color: style.pillText, borderColor: style.pillBorder,
    })
    L.marker(map.containerPointToLatLng([x, y]), {
      icon: L.divIcon({ className: 'map-leg-pill', html: badge, iconSize: [w, h], iconAnchor: [0, 0] }),
      interactive: false, keyboard: false, zIndexOffset: 1200,
    }).addTo(group)
  }
  for (const arrow of routeArrows(paths, { labels: [...labels, ...pills], stops, width, height })) {
    const html =
      '<svg viewBox="-12 -12 24 24" aria-hidden="true"><path d="' +
      arrowGlyph +
      '" transform="rotate(' +
      arrow.angle +
      ')" fill="' +
      (styles[arrow.leg]?.arrowColor || '#0b5842') +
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
  mode,
  selected,
  onSelect,
  focus,
}) {
  const container = useRef(null),
    mapRef = useRef(null),
    latest = useRef(null)
  latest.current = { onSelect, route }
  const [tilesFailed, setTilesFailed] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const tileLayer = useRef(null)
  const [preset, setPreset] = useState(() => {
    try {
      const saved = localStorage.getItem(tileKey)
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
  const legStyles = useMemo(() => legTransports(day.points), [day.points])
  const mixedCounts = mixedLegCounts(legStyles)
  const ModeIcon = mode === 'line' ? MoveUpRight : mixedCounts ? Route : Footprints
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
  useEffect(() => {
    const map = mapRef.current
    const layer = L.layerGroup().addTo(map)
    const labels = L.layerGroup().addTo(map)
    const arrows = L.layerGroup().addTo(map)
    const entries = day.points.map((point, i) => ({
      point,
      index: i,
      selected: point.id === selected,
      type: i === 0 ? 'start' : 'stop',
      color: i === 0 ? '#884126' : '#174a3c',
      click: () => latest.current.onSelect(point),
    }))
    for (const { point, index, type, selected: active, click } of distinctMapPoints(entries)) {
      L.marker(pos(point), {
        title: point.name,
        alt: point.name,
        icon: icon(index ? String(index) : '起',
          [type, point.highlight && 'highlighted', active && 'selected'].filter(Boolean).join(' '),
          active ? 25 : 22),
        zIndexOffset: active ? 1600 : 1000,
      })
        .on('click', click)
        .addTo(layer)
    }
    const updateLabels = () => {
      const layout = drawMapNames(map, labels, entries, route?.legs || [])
      drawRouteMarkers(map, arrows, layout, legStyles)
    }
    updateLabels()
    map.on('zoomend moveend resize', updateLabels)
    return () => {
      map.off('zoomend moveend resize', updateLabels)
      arrows.remove()
      labels.remove()
      layer.remove()
    }
  }, [day.points, selected, route, legStyles])
  useEffect(() => {
    const map = mapRef.current,
      lines = L.layerGroup().addTo(map)
    const attribution =
      route?.source && mode !== 'line'
        ? escapeText('步行路线 · ' + route.source)
        : ''
    if (attribution) map.attributionControl.addAttribution(attribution)
    const activeLayers = []
    for (const [i, leg] of (route?.legs || []).entries()) {
      const arrival = day.points[i + 1]
      const style = legStyles[i]
      const active = arrival.id === selected
      const coords = leg.path.map(([x, y]) => [y, x])
      const halo = L.polyline(coords, {
        color: 'rgba(255, 253, 248, 0.94)',
        opacity: 1,
        weight: active ? 11 : 8.5,
        interactive: false,
      }).addTo(lines)
      const stroke = L.polyline(coords, {
        className: 'route-leg' + (active ? ' selected' : ''),
        color: style.color,
        weight: active ? 7 : style.weight,
        opacity: 1,
        interactive: true,
        dashArray: mode === 'line' ? style.lineDashArray : style.dashArray,
      }).addTo(lines)
      const hit = L.polyline(coords, {
        className: 'leg-hit', color: 'transparent', weight: 16, interactive: true,
      }).addTo(lines)
      const departure = day.points[i]
      const tooltip = document.createElement('div')
      tooltip.className = 'leg-tooltip-body'
      const head = document.createElement('div')
      head.className = 'leg-tooltip-head'
      const badge = document.createElement('span')
      badge.className = 'leg-tooltip-tag'
      badge.textContent = style.shortLabel
      Object.assign(badge.style, {
        background: style.pillBg,
        color: style.pillText,
        borderColor: style.pillBorder,
      })
      const routeTitle = document.createElement('strong')
      routeTitle.textContent = `${i === 0 ? '起点' : `第 ${i} 站`} → 第 ${i + 1} 站`
      head.append(badge, routeTitle)
      const detail = document.createElement('div')
      detail.className = 'leg-tooltip-detail'
      if (arrival.transport) {
        detail.textContent = arrival.transport
      } else {
        const parts = [style.label]
        if (Number.isFinite(leg.distance)) parts.push(distanceText(leg.distance))
        if (mode !== 'line' && style.kind === 'walk' && Number.isFinite(leg.duration))
          parts.push('约 ' + Math.round(leg.duration / 60) + ' 分钟')
        detail.textContent = parts.join(' · ')
      }
      const stopsLine = document.createElement('div')
      stopsLine.className = 'leg-tooltip-stops'
      stopsLine.textContent = `${departure.name} → ${arrival.name}`
      tooltip.append(head, stopsLine, detail)
      hit.bindTooltip(tooltip, {
        sticky: true,
        direction: 'top',
        offset: [0, -10],
        opacity: 1,
        className: 'leg-tooltip',
      })
        .on('mouseover', () => stroke.setStyle({ weight: 7 }))
        .on('mouseout', () => stroke.setStyle({ weight: active ? 7 : style.weight }))
        .on('click', () => latest.current.onSelect(arrival))
      if (active) activeLayers.push(halo, stroke, hit)
    }
    activeLayers.forEach(layer => layer.bringToFront())
    return () => {
      lines.remove()
      if (attribution) map.attributionControl.removeAttribution(attribution)
    }
  }, [route, mode, legStyles, day.points, selected])

  async function exportImage(download) {
    setExportError('')
    setExporting(true)
    try {
      await download(mapRef.current, tileLayer.current, { ...day, mode }, route)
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
    <section className="map-frame" aria-label="行程地图">
      <div className="map-canvas" ref={container} />
      <div className="mode-switch floating">
        {modes.map(({ value, label, Icon }) => (
          <button
            key={value}
            aria-pressed={mode === value}
            onClick={() => onMode(value)}
          >
            <Icon size={16} />
            {label}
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
                localStorage.setItem(tileKey, e.target.value)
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
          fit(mapRef.current, day.points, route?.legs)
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
      {needsCartoKey && (
        <div className="carto-notice floating" role="status">
          Carto 需要 Key，当前显示 OpenStreetMap。请在 TILE_URL 中配置带 key
          参数的 Carto 地址。
        </div>
      )}
      <div className="map-readout">
        {exportError && (
          <div className="map-export-error floating" role="alert">
            {exportError}
            <button aria-label="关闭提示" onClick={() => setExportError('')}>
              <X size={14} />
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
        {legStyles.length > 0 && <div className="map-legend floating" role="group" aria-label="交通图例">
          {usedTransportStyles(day.points).map(style => (
            <span key={style.kind} data-transport={style.kind}>
              <svg width="30" height="10" aria-hidden="true">
                <path d="M2 5H28" stroke={style.color} strokeWidth="3" strokeLinecap="round"
                  strokeDasharray={mode === 'line' ? style.lineDashArray : style.dashArray} />
              </svg>{style.label}
            </span>
          ))}
        </div>}
        <div className="route-summary floating" role="status">
          <ModeIcon size={18} />
          {route ? <>
            {mixedCounts && <span>{mixedCounts} ·</span>}
            <span>{mode === 'line' ? '直线总长' : mixedCounts ? '路线总长' : '步行全程'}{' '}
              <b>{distanceText(route.distance)}</b></span>
            {!mixedCounts && mode !== 'line' && Number.isFinite(route.duration) &&
              <span>· 约 <b>{Math.round(route.duration / 60)}</b> 分钟</span>}
            {route.source && <small>{route.source}</small>}
          </> : <span>{status || (day.points.length < 2 ? '当天不足两个地点' : '正在读取步行路线…')}</span>}
          {status && day.points.length >= 2 && <>
            <button title="重新规划" aria-label="重新规划" onClick={onRetry}><RefreshCw size={15} /> 重试</button>
            <span>可切换至直线箭头</span>
          </>}
        </div>
      </div>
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
    </section>
  )
}
