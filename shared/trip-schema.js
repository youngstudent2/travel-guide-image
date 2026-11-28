import { z } from 'zod'
import schema from '../schemas/trip.schema.json' with { type: 'json' }
import { coordinate } from './geo.js'

const trip = schema.properties
const day = schema.$defs.day.properties
const point = schema.$defs.point.properties
const safeId = new RegExp(trip.id.pattern)
export const VALID_MODES = Object.freeze([...schema.$defs.mode.enum])
export const ROUTE_MODES = Object.freeze(['walk', 'drive', 'transit', 'line'])
export const VALID_CATEGORIES = Object.freeze([...point.category.enum])

export function isValidTripId(id) {
  return typeof id === 'string' && safeId.test(id)
}

export function slugifyTripId(text) {
  const slug = String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-|-$/g, '')
  return slug || `trip-${Date.now().toString(36)}`
}

export function normalizeMode(mode) {
  return mode === undefined || ['road', 'drive', 'transit'].includes(mode) ? day.mode.default : mode
}

function textField({ minLength = 0, maxLength, pattern, default: fallback }) {
  let field = z.string()
  if (pattern) field = field.regex(new RegExp(pattern))
  if (maxLength !== undefined) {
    // JSON Schema measures Unicode code points, including supplementary characters.
    field = field.refine(value => {
      const length = Array.from(value).length
      return length >= minLength && length <= maxLength
    }, `Expected ${minLength}–${maxLength} characters`)
  }
  return fallback === undefined ? field : field.default(fallback)
}

const pointInput = z.object({
  id: z.string().optional(),
  name: textField(point.name),
  address: textField(point.address),
  lon: z.number(),
  lat: z.number(),
  time: textField(point.time),
  budget: textField(point.budget),
  transport: textField(point.transport),
  note: textField(point.note),
  highlight: z.boolean().default(point.highlight.default),
  category: z.enum(VALID_CATEGORIES).default(point.category.default),
}).superRefine(({ lon, lat }, ctx) => {
  if (!coordinate(lon, 0)) ctx.addIssue({ code: 'custom', path: ['lon'], message: 'Longitude outside map bounds' })
  if (!coordinate(0, lat)) ctx.addIssue({ code: 'custom', path: ['lat'], message: 'Latitude outside map bounds' })
})

const dayInput = z.object({
  id: z.string().optional(),
  date: textField(day.date),
  title: textField(day.title),
  subtitle: textField(day.subtitle),
  mode: z.preprocess(normalizeMode, z.enum(VALID_MODES)),
  morningTitle: textField(day.morningTitle),
  morningNote: textField(day.morningNote),
  points: z.array(pointInput).max(day.points.maxItems),
})

const tripInput = z.object({
  version: z.number().refine(Number.isInteger, 'Expected an integer').default(trip.version.default),
  id: z.string().refine(isValidTripId, 'Expected a safe trip slug'),
  title: textField(trip.title),
  destination: textField(trip.destination),
  summary: textField(trip.summary),
  active: z.string().optional(),
  days: z.array(dayInput).min(trip.days.minItems).max(trip.days.maxItems),
})

export function validateTrip(raw) {
  const result = tripInput.safeParse(raw)
  if (!result.success) {
    const errors = result.error.issues.map(({ path, message }) => {
      const location = path.reduce((prefix, key) =>
        typeof key === 'number' ? `${prefix}[${key}]` : `${prefix}.${key}`, 'trip')
      return `${location}: ${message}`
    })
    return { ok: false, errors }
  }
  const normalized = result.data
  for (const [dayIndex, entry] of normalized.days.entries()) {
    entry.id ??= `day-${dayIndex + 1}`
    for (const [index, stop] of entry.points.entries()) stop.id ??= `${entry.id}-p${index}`
  }
  if (!normalized.days.some(entry => entry.id === normalized.active)) {
    normalized.active = normalized.days[0].id
  }
  return { ok: true, trip: normalized }
}

export function normalizeTrip(raw) {
  const result = validateTrip(raw)
  if (!result.ok) throw new Error(result.errors.join('\n'))
  return result.trip
}
