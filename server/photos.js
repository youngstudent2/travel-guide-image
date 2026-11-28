const source = 'Wikimedia Commons'
const rasterTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const graphicTitle = /\b(?:maps?|logos?|logotypes?|locator|elevation profiles?)\b|地图|地圖|标志图|標誌圖/i
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function metadataText(value = '') {
  return value.replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (match, entity) => {
    const key = entity.toLowerCase()
    if (Object.hasOwn(entities, key)) return entities[key]
    const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  }).replace(/\s+/g, ' ').trim()
}

export class PhotoSearchError extends Error {
  constructor() { super('维基共享资源图片查询失败，请稍后重试。') }
}

export async function searchPhotos(query, { limit = 5, fetchImpl = fetch } = {}) {
  const url = new URL('https://commons.wikimedia.org/w/api.php')
  url.search = new URLSearchParams({
    action: 'query', generator: 'search', gsrnamespace: '6', gsrsearch: query,
    gsrlimit: String(Math.min(12, limit * 2)), prop: 'imageinfo', iiprop: 'url|extmetadata|mime|size',
    iiurlwidth: '1200', format: 'json', origin: '*',
  })
  let data
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'TravelGuideWorkflow/1.0 (https://github.com/travel-guide-workflow)' },
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new PhotoSearchError()
    data = await response.json()
  } catch {
    throw new PhotoSearchError()
  }
  if (!data || data.error) throw new PhotoSearchError()
  const photos = []
  const pages = Object.values(data.query?.pages ?? {}).sort((a, b) => a.index - b.index)
  for (const page of pages) {
    const info = page.imageinfo?.[0]
    const title = (page.title ?? '').replace(/^File:/i, '').replaceAll('_', ' ')
    if (!info?.url || !rasterTypes.has(info.mime) || graphicTitle.test(title)) continue
    const { width, height, extmetadata = {} } = info
    if (!(width >= 400 && height >= 250 && width >= height)) continue
    const credit = [source, metadataText(extmetadata.Artist?.value), metadataText(extmetadata.LicenseShortName?.value)]
      .filter(Boolean).join(' · ')
    photos.push({ title, url: info.url, thumbUrl: info.thumburl || info.url, width, height, credit,
      pageUrl: info.descriptionurl || 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(page.title) })
    if (photos.length >= limit) break
  }
  return { source, photos }
}
