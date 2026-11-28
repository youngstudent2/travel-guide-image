import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ENV_PATH = fileURLToPath(new URL('../.env', import.meta.url))

export function parseDotEnv(text) {
  const entries = []
  for (const line of text.split(/\r?\n/)) {
    const assignment = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim())
    if (!assignment) continue
    const [, key, raw] = assignment
    let value
    if (raw.startsWith('"')) {
      const match = /^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/.exec(raw)
      if (!match) continue
      value = match[1].replace(/\\([n"\\])/g, (_, char) => char === 'n' ? '\n' : char)
    } else if (raw.startsWith("'")) {
      const match = /^'([^']*)'\s*(?:#.*)?$/.exec(raw)
      if (!match) continue
      value = match[1]
    } else {
      value = raw.split('#', 1)[0].trim()
    }
    entries.push([key, value])
  }
  return Object.fromEntries(entries)
}

function readEnvFile(envPath) {
  try {
    return parseDotEnv(readFileSync(envPath, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}

export function loadEnv({ envPath = DEFAULT_ENV_PATH, targetEnv = process.env } = {}) {
  const loaded = readEnvFile(envPath)
  for (const [key, value] of Object.entries(loaded)) {
    if (targetEnv[key] === undefined || targetEnv[key] === '') targetEnv[key] = value
  }
  return loaded
}

export function readEnvValue(key, { envPath = DEFAULT_ENV_PATH, env = process.env } = {}) {
  const override = Object.hasOwn(env, key) && env[key]?.trim()
  if (override) return override
  const file = readEnvFile(envPath)
  return Object.hasOwn(file, key) ? file[key].trim() : ''
}
