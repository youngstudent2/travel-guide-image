import gcoord from 'gcoord'

export function amapCenter({ lon, lat }) {
  return gcoord
    .transform([lon, lat], gcoord.WGS84, gcoord.GCJ02)
    .map((value) => value.toFixed(6))
}

export function amapNearbyUrl(center, keyword) {
  const [lng, lat] = amapCenter(center)
  const url = new URL('https://www.amap.com/ssr/embed/search')
  url.search = new URLSearchParams({
    lng,
    lat,
    keyword,
    radius: '1500',
    platform: 'pc',
    src: 'travel-guide-planner',
  })
  return url.href
}
