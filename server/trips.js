import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isValidTripId, normalizeTrip, validateTrip } from '../shared/trip-schema.js'

const defaultDir = fileURLToPath(new URL('../trips/', import.meta.url))
function tripDirectory(root, id) {
  if (!isValidTripId(id)) throw Object.assign(new Error('行程 ID 格式无效。'), { status: 400 })
  return path.resolve(root, id)
}

async function checkDirectory(dir) {
  // A junction can have a valid slug but point outside the trips root.
  if (!(await lstat(dir)).isDirectory())
    throw Object.assign(new Error('行程目录无效。'), { status: 400 })
}

async function readTrip(dir, id) {
  await checkDirectory(dir)
  const filename = path.join(dir, 'trip.json')
  const stat = await lstat(filename)
  if (!stat.isFile()) throw new Error('行程文件无效。')
  const result = validateTrip(JSON.parse(await readFile(filename, 'utf8')))
  if (!result.ok || result.trip.id !== id) throw new Error('行程文件内容无效。')
  return { trip: result.trip, mtime: stat.mtimeMs }
}

export async function listTrips({ tripsDir = defaultDir } = {}) {
  let entries
  try { entries = await readdir(tripsDir, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const trips = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidTripId(entry.name)) continue
    try { trips.push(await readTrip(path.join(tripsDir, entry.name), entry.name)) } catch {
      // A partial, removed or hand-edited itinerary must not hide the others.
    }
  }
  return trips.sort((a, b) => b.mtime - a.mtime || a.trip.id.localeCompare(b.trip.id)).map(item => item.trip)
}

export async function getTrip(tripId, { tripsDir = defaultDir } = {}) {
  const dir = tripDirectory(tripsDir, tripId)
  try { return (await readTrip(dir, tripId)).trip } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function saveTrip(rawTrip, { tripsDir = defaultDir, tripId } = {}) {
  let trip
  try {
    trip = normalizeTrip(tripId === undefined ? rawTrip : { ...rawTrip, id: tripId })
  } catch (error) {
    throw Object.assign(new Error('行程数据校验失败。'), { status: 400, details: error.message.split('\n') })
  }
  const dir = tripDirectory(tripsDir, trip.id)
  await mkdir(dir, { recursive: true })
  await checkDirectory(dir)
  const filePath = path.join(dir, 'trip.json')
  // REST and stdio can run in separate processes. Each writer owns its temp file.
  const temp = path.join(dir, 'trip.json.tmp-' + randomUUID())
  const file = await open(temp, 'wx')
  try {
    try { await file.writeFile(JSON.stringify(trip, null, 2) + '\n', 'utf8') } finally { await file.close() }
    // Windows can briefly deny replacement while another process is renaming the same file.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, filePath)
        break
      } catch (error) {
        if (process.platform !== 'win32' || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= 5) throw error
        await delay(20 * 2 ** attempt)
      }
    }
  } finally {
    await rm(temp, { force: true })
  }
  return { trip, filePath }
}

export async function deleteTrip(tripId, { tripsDir = defaultDir } = {}) {
  const dir = tripDirectory(tripsDir, tripId)
  const removed = path.resolve(tripsDir, '.removed-' + randomUUID())
  try {
    await checkDirectory(dir)
    await rename(dir, removed)
  } catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('行程不存在。'), { status: 404 })
    throw error
  }
  await rm(removed, { recursive: true, force: true })
  return { ok: true, id: tripId }
}
