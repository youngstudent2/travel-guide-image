export function coordinate(lon, lat) {
  return (
    Number.isFinite(lon) &&
    Math.abs(lon) <= 180 &&
    Number.isFinite(lat) &&
    Math.abs(lat) <= 85.05112878
  )
}

export function meters(a, b) {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}

export function orderedCoords(points) {
  return points
    .map((p) => [p.lon.toFixed(6), p.lat.toFixed(6)].join(','))
    .join(';')
}
