import { arrowGlyph, routeArrows } from '../shared/route-arrows.js'
import { distinctMapPoints } from './MapNames.js'
import { layoutMapLabels } from '../shared/map-labels.js'
import { categoryLabels, distanceText, legLabel } from './model.js'

const SANS_FONT = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif'
const SERIF_FONT = '"Noto Serif SC", "Songti SC", "SimSun", Georgia, serif'

const DARK_PINE = '#143d32'
const GOLD_ACCENT = '#df9e59'
const TERRACOTTA = '#b24a2b'
const PINE_GREEN = '#18664e'
const EXPORT_WIDTH = 3400

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function wrapText(ctx, text, maxWidth) {
  if (!text) return []
  const lines = ['']
  for (const ch of String(text)) {
    const last = lines.length - 1
    if (ch === '\n') {
      lines.push('')
      continue
    }
    if (lines[last] && ctx.measureText(lines[last] + ch).width > maxWidth) {
      lines.push(ch)
    } else {
      lines[last] += ch
    }
  }
  return lines.filter(Boolean)
}

function formatDateParts(dateStr) {
  if (!dateStr) return { md: '每日行程', week: '', year: '' }
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return { md: dateStr, week: '', year: '' }
  const d = new Date(`${dateStr}T12:00:00Z`)
  const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
  return {
    md: `${m[2]} / ${m[3]}`,
    week: weeks[d.getUTCDay()] || '',
    year: m[1],
  }
}

function defaultHeadline(day) {
  if (day.title) return day.title
  const pts = (day.points || []).map((p) => p.name).filter(Boolean)
  if (pts.length >= 3) return `从${pts[0]}逛到${pts[pts.length - 1]}`
  if (pts.length === 2) return `${pts[0]} → ${pts[1]}`
  return pts[0] || '当日行程路线攻略'
}

function defaultSubtitle(day, route) {
  if (day.subtitle) return day.subtitle
  const pts = (day.points || []).map((p) => p.name).filter(Boolean)
  const routeSummary = route
    ? day.mode !== 'line'
      ? `全程${legLabel(day.mode, route)}`
      : `直线串联 ${pts.length} 个点位，总长 ${distanceText(route.distance)}`
    : `共 ${pts.length} 个行程点位`
  return `${pts.slice(0, 4).join(' · ')}${pts.length > 4 ? ' 等' : ''} · ${routeSummary}`
}

function attribution(tileLayer, route) {
  const template = document.createElement('template')
  template.innerHTML = tileLayer.getAttribution() || ''
  return [template.content.textContent, route?.source].filter(Boolean).join(' · ')
}

async function captureViewport(map, tileLayer) {
  const originalCenter = map.getCenter(),
    originalZoom = map.getZoom()
  const size = map.getSize()

  const bounds = map.getContainer().getBoundingClientRect()
  const levels = [...tileLayer.getContainer().children].sort(
    (a, b) => Number(b.style.zIndex) - Number(a.style.zIndex),
  )
  const tiles = [...(levels[0]?.querySelectorAll('img.leaflet-tile') || [])]
    .map((image) => ({ image, box: image.getBoundingClientRect() }))
    .filter(
      ({ box }) =>
        box.right > bounds.left &&
        box.left < bounds.right &&
        box.bottom > bounds.top &&
        box.top < bounds.bottom,
    )
  if (!tiles.length) throw Error('请等底图出现后再保存。')
  let timeout
  try {
    await Promise.race([
      Promise.all(tiles.map(({ image }) => image.decode())),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error()), 18000)
      }),
    ])
  } catch {
    throw Error('底图暂未加载完整，请重试。')
  } finally {
    clearTimeout(timeout)
  }
  if (
    map.getZoom() !== originalZoom ||
    !map.getCenter().equals(originalCenter) ||
    !map.getSize().equals(size)
  )
    throw Error('地图视野已变化，请重新保存。')
  return { size, bounds, tiles, filter: tileLayer.getContainer().style.filter || 'none' }
}

function drawViewport(ctx, map, { size, bounds, tiles, filter }, day, route) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, size.x, size.y)
  ctx.clip()
  ctx.save()
  ctx.filter = filter
  for (const { image, box } of tiles) {
    ctx.drawImage(
      image,
      box.left - bounds.left,
      box.top - bounds.top,
      box.width,
      box.height,
    )
  }

  ctx.restore()

  const pos = ([lon, lat]) => map.latLngToContainerPoint([lat, lon])
  const paths = (route?.legs || []).map((leg) => leg.path.map(pos))
  for (const path of paths) {
    if (path.length < 2) continue
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(path[0].x, path[0].y)
    for (const p of path.slice(1)) ctx.lineTo(p.x, p.y)
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.94)'
    ctx.lineWidth = 7.5
    ctx.stroke()
    ctx.strokeStyle = day.mode === 'line' ? TERRACOTTA : PINE_GREEN
    ctx.lineWidth = 4
    ctx.setLineDash(day.mode === 'line' ? [9, 6] : [])
    ctx.stroke()
    ctx.setLineDash([])
  }

  ctx.font = `600 12px ${SANS_FONT}`
  const entries = day.points.map((point, i) => ({
    point,
    order: i,
    color: i === 0 ? TERRACOTTA : day.mode === 'line' ? TERRACOTTA : PINE_GREEN,
  }))
  const points = distinctMapPoints(entries)
    .map((entry) => {
      const { x, y } = pos([entry.point.lon, entry.point.lat])
      const lines = wrapText(ctx, entry.name, Math.min(200, size.x * 0.42))
      return {
        ...entry,
        x,
        y,
        lines,
        w:
          Math.ceil(
            Math.max(...lines.map((line) => ctx.measureText(line).width)),
          ) + 10,
        h: lines.length * 16 + 5,
      }
    })
    .filter((p) => p.x >= 0 && p.y >= 0 && p.x <= size.x && p.y <= size.y)

  const boxes = layoutMapLabels(points, size.x, size.y, 6, paths)
  for (const [i, p] of points.entries()) {
    const b = boxes[i]
    ctx.strokeStyle = p.color
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    ctx.lineTo(b.ax, b.ay)
    ctx.stroke()
  }

  const glyph = new Path2D(arrowGlyph)
  const arrows = routeArrows(paths, {
    labels: boxes,
    stops: points,
    width: size.x,
    height: size.y,
  })
  for (const { x, y, angle, scale: arrowScale } of arrows) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate((angle * Math.PI) / 180)
    ctx.scale(arrowScale, arrowScale)
    ctx.lineJoin = 'round'
    ctx.lineWidth = 2.2
    ctx.strokeStyle = '#fffdf8'
    ctx.fillStyle = day.mode === 'line' ? TERRACOTTA : PINE_GREEN
    ctx.stroke(glyph)
    ctx.fill(glyph)
    ctx.restore()
  }

  for (const p of points) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, 8, 0, 2 * Math.PI)
    ctx.fillStyle = p.color
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#fffdf8'
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = `700 9.5px ${SANS_FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(p.order === 0 ? '起' : String(p.order), p.x, p.y + 0.5)
  }

  ctx.font = `600 12px ${SANS_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const [i, p] of points.entries()) {
    const b = boxes[i]
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.96)'
    ctx.lineWidth = 3.2
    ctx.lineJoin = 'round'
    ctx.fillStyle = p.color
    p.lines.forEach((line, j) => {
      const x = b.x + b.w / 2,
        y = b.y + 10 + j * 16
      ctx.strokeText(line, x, y)
      ctx.fillText(line, x, y)
    })
  }
  ctx.restore()
}

async function savePng(canvas, filename) {
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, 'image/png'),
  )
  if (!blob) throw Error('生成图片失败，请再试一次。')
  const url = URL.createObjectURL(blob),
    link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export async function downloadMapImage(map, tileLayer, day, route) {
  const viewport = await captureViewport(map, tileLayer)
  const { size } = viewport
  const scale = EXPORT_WIDTH / size.x
  const canvas = document.createElement('canvas')
  canvas.width = EXPORT_WIDTH
  canvas.height = Math.round((size.y + 50) * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  ctx.fillStyle = '#fffdf8'
  ctx.fillRect(0, 0, size.x, size.y + 50)
  drawViewport(ctx, map, viewport, day, route)
  ctx.textAlign = 'left'
  ctx.fillStyle = '#173e31'
  ctx.font = 'bold 15px "Microsoft YaHei", sans-serif'
  ctx.fillText(
    [day.date, day.mode === 'line' ? '直线路线' : '步行路网']
      .filter(Boolean)
      .join(' · '),
    10,
    size.y + 20,
  )
  ctx.font = '11px sans-serif'
  ctx.fillStyle = '#455d50'
  ctx.fillText(
    attribution(tileLayer, route),
    10,
    size.y + 38,
    size.x - 20,
  )
  await savePng(canvas, (day.date || '当天') + '-行程地图.png')
}

export async function downloadGuideImage(map, tileLayer, day, route) {
  const viewport = await captureViewport(map, tileLayer)
  const { size } = viewport
  const W = 680
  const PAD = 28
  const CONTENT_W = W - PAD * 2
  const mapDisplayW = CONTENT_W
  const mapFitScale = mapDisplayW / size.x
  const mapDisplayH = size.y * mapFitScale

  // Measure text blocks up front so total poster height is exact.
  const mctx = document.createElement('canvas').getContext('2d')
  const headline = defaultHeadline(day)
  const subtitle = defaultSubtitle(day, route)

  mctx.font = `700 30px ${SERIF_FONT}`
  const headlineLines = wrapText(mctx, headline, CONTENT_W - 60)
  mctx.font = `400 13.5px ${SANS_FONT}`
  const subtitleLines = wrapText(mctx, subtitle, CONTENT_W - 20)

  const headerH = 44 + headlineLines.length * 38 + subtitleLines.length * 20 + 24
  const mapSectionH = 18 + mapDisplayH + 34
  mctx.font = `400 12.5px ${SANS_FONT}`
  const morningLines = wrapText(mctx, day.morningNote, CONTENT_W - 32)
  mctx.font = `700 15px ${SERIF_FONT}`
  const morningTitles = wrapText(mctx, day.morningTitle || (morningLines.length ? '出发提示' : ''), CONTENT_W - 32)
  const calloutH = morningTitles.length ? 38 + morningTitles.length * 19 + morningLines.length * 18 : 0

  const stopBlocks = (day.points || []).map((pt, idx) => {
    const leg = idx > 0 ? route?.legs?.[idx - 1] : null
    mctx.font = `500 12px ${SANS_FONT}`
    const legLines = leg ? wrapText(mctx, ['↳ ' + legLabel(day.mode, leg), leg.summary].filter(Boolean).join(' · '), CONTENT_W) : []
    mctx.font = `700 18px ${SANS_FONT}`
    const timeLines = wrapText(mctx, pt.time || (idx === 0 ? '起点' : `第 ${idx} 站`), 78)
    mctx.font = `400 13.5px ${SANS_FONT}`
    const addrLines = wrapText(mctx, pt.address || (idx === 0 ? '行程起点' : ''), CONTENT_W - 24)
    const noteLines = pt.note ? wrapText(mctx, pt.note, CONTENT_W - 24) : []
    const isHighlight = Boolean(pt.highlight)
    mctx.font = `700 20px ${SERIF_FONT}`
    const titleLines = wrapText(mctx, pt.name, CONTENT_W - 88)
    mctx.font = `600 13px ${SANS_FONT}`
    const budgetLines = wrapText(mctx, [categoryLabels[pt.category], pt.budget].filter(Boolean).join(' · '), CONTENT_W)
    const transportLines = pt.transport
      ? wrapText(mctx, '交通建议：' + pt.transport, CONTENT_W - 24)
      : []
    const transportH = transportLines.length ? 18 + transportLines.length * 20 : 0
    const h =
      (isHighlight ? 22 : 18) +
      Math.max(timeLines.length, titleLines.length) * 26 + budgetLines.length * 19 + 2 +
      (addrLines.length ? addrLines.length * 19 + 4 : 0) +
      (noteLines.length ? noteLines.length * 20 + 6 : 0) +
      transportH + legLines.length * 20 +
      (isHighlight ? 22 : 18)
    return { transportLines, transportH, titleLines, timeLines, budgetLines, legLines, addrLines, noteLines, isHighlight, h }
  })

  const timelineH = stopBlocks.reduce((acc, b) => acc + b.h, 0)
  const footerH = 48
  const totalH = headerH + mapSectionH + calloutH + timelineH + footerH

  const scale = EXPORT_WIDTH / W
  const canvas = document.createElement('canvas')
  canvas.width = EXPORT_WIDTH
  canvas.height = Math.round(totalH * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)

  // Warm archival ivory paper base
  ctx.fillStyle = '#f8f4ec'
  ctx.fillRect(0, 0, W, totalH)

  // 1. Dark Forest-Green Editorial Masthead
  ctx.fillStyle = DARK_PINE
  ctx.fillRect(0, 0, W, headerH)

  // Subtle decorative botanical arc in top-right of masthead
  ctx.save()
  ctx.strokeStyle = 'rgba(218, 233, 224, 0.14)'
  ctx.lineWidth = 1
  for (let r = 18; r <= 48; r += 10) {
    ctx.beginPath()
    ctx.arc(W - 46, headerH - 36, r, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.restore()

  const { md, week, year } = formatDateParts(day.date)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = GOLD_ACCENT
  ctx.font = `700 17px ${SANS_FONT}`
  ctx.fillText(md, PAD, 28)
  const mdW = ctx.measureText(md).width
  if (week) {
    ctx.fillStyle = 'rgba(248, 244, 236, 0.84)'
    ctx.font = `500 13px ${SANS_FONT}`
    ctx.fillText(week, PAD + mdW + 12, 28)
  }

  ctx.textAlign = 'right'
  ctx.fillStyle = 'rgba(218, 233, 224, 0.78)'
  ctx.font = `500 12.5px ${SANS_FONT}`
  const metaRight = [
    year,
    day.mode === 'line' ? '直线路线' : '步行路网',
    `${day.points?.length || 0} 站`,
  ]
    .filter(Boolean)
    .join('  |  ')
  ctx.fillText(metaRight, W - PAD, 28)

  // Editorial Serif Headline
  ctx.textAlign = 'left'
  ctx.fillStyle = '#fcfaf4'
  ctx.font = `700 30px ${SERIF_FONT}`
  headlineLines.forEach((line, i) => {
    ctx.fillText(line, PAD, 62 + i * 38)
  })

  // Subtitle
  const subStartY = 62 + headlineLines.length * 38 + 6
  ctx.fillStyle = 'rgba(232, 241, 236, 0.85)'
  ctx.font = `400 13.5px ${SANS_FONT}`
  subtitleLines.forEach((line, i) => {
    ctx.fillText(line, PAD, subStartY + i * 20)
  })

  // 2. Live map at the same aspect ratio as the Leaflet viewport
  let cursorY = headerH + 18
  const mapX = PAD
  const mapY = cursorY
  ctx.save()
  ctx.translate(mapX, mapY)
  ctx.scale(mapFitScale, mapFitScale)
  drawViewport(ctx, map, viewport, day, route)
  ctx.restore()

  // Crisp map frame
  ctx.strokeStyle = '#cfc6b2'
  ctx.lineWidth = 1
  ctx.strokeRect(mapX - 0.5, mapY - 0.5, mapDisplayW + 1, mapDisplayH + 1)

  // Map legend strip directly below map
  const legY = mapY + mapDisplayH + 17
  ctx.textBaseline = 'middle'
  ctx.strokeStyle = day.mode === 'line' ? TERRACOTTA : PINE_GREEN
  ctx.lineWidth = 2.5
  ctx.setLineDash(day.mode === 'line' ? [5, 3] : [])
  ctx.beginPath()
  ctx.moveTo(PAD, legY)
  ctx.lineTo(PAD + 22, legY)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.textAlign = 'left'
  ctx.fillStyle = '#384a41'
  ctx.font = `500 11.5px ${SANS_FONT}`
  ctx.fillText(day.mode === 'line' ? '直线路线' : '步行路网', PAD + 28, legY + 0.5)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#6c7a72'
  ctx.font = `400 11px ${SANS_FONT}`
  ctx.fillText(
    attribution(tileLayer, route),
    W - PAD,
    legY + 0.5,
    CONTENT_W - 110,
  )

  cursorY = mapY + mapDisplayH + 34

  // 3. Optional Morning Callout Banner
  if (calloutH) {
    drawRoundedRect(ctx, PAD, cursorY, CONTENT_W, calloutH - 16, 6)
    ctx.fillStyle = '#e5efe9'
    ctx.fill()
    ctx.textAlign = 'left'
    ctx.fillStyle = DARK_PINE
    ctx.font = `700 15px ${SERIF_FONT}`
    morningTitles.forEach((line, i) => ctx.fillText(line, PAD + 16, cursorY + 21 + i * 19))
    ctx.fillStyle = '#3e564c'
    ctx.font = `400 12.5px ${SANS_FONT}`
    morningLines.forEach((line, i) => ctx.fillText(line, PAD + 16, cursorY + 23 + morningTitles.length * 19 + i * 18))
    cursorY += calloutH
  }

  // 4. Chronological Editorial Stop-by-Stop Itinerary Timeline
  for (let bIdx = 0; bIdx < stopBlocks.length; bIdx++) {
    const b = stopBlocks[bIdx]
    const topY = cursorY

    if (b.isHighlight) {
      ctx.fillStyle = DARK_PINE
      ctx.fillRect(0, topY, W, b.h)
    } else if (bIdx > 0 && !stopBlocks[bIdx - 1].isHighlight) {
      ctx.strokeStyle = '#dfd7c7'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(PAD, topY)
      ctx.lineTo(W - PAD, topY)
      ctx.stroke()
    }

    let y = topY + (b.isHighlight ? 32 : 28)

    // Left badge/time + Serif stop title
    ctx.textAlign = 'left'
    ctx.fillStyle = b.isHighlight ? GOLD_ACCENT : TERRACOTTA
    ctx.font = `700 18px ${SANS_FONT}`
    b.timeLines.forEach((line, i) => ctx.fillText(line, PAD, y + i * 26))

    ctx.fillStyle = b.isHighlight ? '#fcfaf4' : DARK_PINE
    ctx.font = `700 20px ${SERIF_FONT}`
    b.titleLines.forEach((line, i) => ctx.fillText(line, PAD + 88, y + i * 26))
    y += Math.max(b.timeLines.length, b.titleLines.length) * 26

    if (b.budgetLines.length) {
      ctx.fillStyle = b.isHighlight ? GOLD_ACCENT : '#586960'
      ctx.font = `600 13px ${SANS_FONT}`
      for (const line of b.budgetLines) {
        ctx.fillText(line, PAD, y)
        y += 19
      }
    }

    if (b.transportH) {
      drawRoundedRect(ctx, PAD, y - 8, CONTENT_W, b.transportH - 8, 5)
      ctx.fillStyle = b.isHighlight ? '#f3dfb9' : '#e4eee6'
      ctx.fill()
      ctx.fillStyle = DARK_PINE
      ctx.font = `600 13px ${SANS_FONT}`
      b.transportLines.forEach((line, i) => ctx.fillText(line, PAD + 12, y + 7 + i * 20))
      y += b.transportH
    }

    ctx.textAlign = 'left'
    if (b.addrLines.length) {
      ctx.fillStyle = b.isHighlight ? 'rgba(232, 241, 236, 0.85)' : '#3d4f46'
      ctx.font = `400 13.5px ${SANS_FONT}`
      b.addrLines.forEach((line) => {
        ctx.fillText(line, PAD, y)
        y += 19
      })
      y += 4
    }

    if (b.noteLines.length) {
      ctx.fillStyle = b.isHighlight ? 'rgba(248, 244, 236, 0.9)' : '#4e5f56'
      ctx.font = `400 13.5px ${SANS_FONT}`
      b.noteLines.forEach((line) => {
        ctx.fillText(line, PAD, y)
        y += 20
      })
      y += 6
    }

    if (b.legLines.length) {
      ctx.fillStyle = b.isHighlight ? 'rgba(223, 158, 89, 0.92)' : PINE_GREEN
      ctx.font = `500 12px ${SANS_FONT}`
      b.legLines.forEach((line, i) => ctx.fillText(line, PAD, y + 2 + i * 20))
    }

    cursorY += b.h
  }

  // 5. Colophon Footer
  ctx.strokeStyle = '#dfd7c7'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(PAD, cursorY)
  ctx.lineTo(W - PAD, cursorY)
  ctx.stroke()

  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#68776e'
  ctx.font = `400 11.5px ${SANS_FONT}`
  ctx.fillText('行程地图 · 每日旅行攻略长图', PAD, cursorY + footerH / 2)
  ctx.textAlign = 'right'
  ctx.fillText(day.date || '', W - PAD, cursorY + footerH / 2)

  await savePng(canvas, (day.date || '当天') + '-行程攻略长图.png')
}
