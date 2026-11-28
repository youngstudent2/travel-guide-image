import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { configuredAmapKey, verifyAmapKey } from '../server/amap.js'
import { DEFAULT_ENV_PATH, readEnvValue } from '../server/env.js'
import { probePlanner, serverOrigin } from './open.js'
import { maskKey } from './setup.js'

const root = dirname(DEFAULT_ENV_PATH)

async function fileExists(path) {
  try { return (await stat(path)).isFile() } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function inspectTrips(dir) {
  // Older Node versions may not parse the schema module's JSON import attributes.
  // Load it inside this check so the version diagnostic can still be printed.
  const { validateTrip } = await import('../shared/trip-schema.js')
  const invalid = []
  let valid = 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const file = join(dir, entry.name, 'trip.json')
    try {
      const result = validateTrip(JSON.parse(await readFile(file, 'utf8')))
      if (!result.ok) invalid.push({ file, errors: result.errors })
      else if (result.trip.id !== entry.name) invalid.push({ file, errors: ['行程 ID 与目录名不一致。'] })
      else valid++
    } catch (error) {
      if (error.code !== 'ENOENT') invalid.push({ file, errors: [error.message] })
    }
  }
  return { valid, invalid }
}

export async function runDoctor({ offline = false, json = false, strict = false, envPath = DEFAULT_ENV_PATH,
  tripsDir = join(root, 'trips'), distDir = join(root, 'dist'), port, host, log = console.log } = {}) {
  const checks = []
  function add(name, status, message, details) { checks.push({ name, status, message, ...details }) }
  const [major, minor] = process.versions.node.split('.').map(Number)
  const supported = major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22
  add('node', supported ? 'ok' : 'fail', process.version + (supported ? '' : ' · 需要 Node ^20.19.0 或 >=22.12.0。'))

  let key
  try {
    const exists = await fileExists(envPath)
    key = configuredAmapKey({ envPath })
    add('env', !key && strict ? 'fail' : exists && key ? 'ok' : 'warn',
      (exists ? '.env 已存在' : '.env 缺失') + (key ? ' · Key ' + maskKey(key) : ' · 未设置 AMAP_MAPS_API_KEY。请运行 npm run setup。'))
  } catch (error) { add('env', 'fail', error.message) }
  if (offline || !key) add('amap', 'warn', offline ? '离线模式，已跳过高德验证。' : '缺少 Key，已跳过高德验证。')
  else {
    const result = await verifyAmapKey(key)
    add('amap', result.ok ? 'ok' : 'fail', result.ok ? '高德 MCP 可用。' : result.message,
      result.ok ? {} : { code: result.code })
  }

  try {
    const { valid, invalid } = await inspectTrips(tripsDir)
    add('trips', invalid.length ? 'fail' : 'ok', valid + ' 个有效行程，' + invalid.length + ' 个无效行程。', { valid, invalid })
  } catch (error) { add('trips', 'fail', error.message) }
  try {
    const built = await fileExists(join(distDir, 'index.html'))
    add('build', built ? 'ok' : 'warn', built ? 'dist/index.html 已就绪。' : '缺少 dist/index.html。请运行 npm run build。')
  } catch (error) { add('build', 'fail', error.message) }
  try {
    const origin = serverOrigin(host ?? (readEnvValue('HOST', { envPath }) || '127.0.0.1'),
      port ?? (readEnvValue('PORT', { envPath }) || 4178))
    const state = await probePlanner(origin)
    const messages = { ready: '行程服务可用。', closed: '服务未启动。运行 npm run open 即可启动。',
      occupied: '其他服务占用此端口。请更改 PORT。', unreachable: '无法连接，请检查 HOST 和 PORT。' }
    add('port', state === 'ready' ? 'ok' : 'warn', origin + ' · ' + messages[state], { state })
  } catch (error) { add('port', 'fail', error.message) }

  const ok = checks.every(check => check.status !== 'fail')
  const report = { ok, exitCode: ok ? 0 : 1, checks }
  if (json) log(JSON.stringify(report, null, 2))
  else for (const check of checks) {
    log('[' + check.status.toUpperCase() + '] ' + check.name + ' · ' + (check.code ? check.code + ' · ' : '') + check.message)
    for (const issue of check.invalid ?? []) log('  ' + issue.file + ' · ' + issue.errors.join('\n  '))
  }
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { offline: { type: 'boolean' }, json: { type: 'boolean' }, strict: { type: 'boolean' },
      'env-path': { type: 'string' }, 'trips-dir': { type: 'string' }, 'dist-dir': { type: 'string' },
      host: { type: 'string' }, port: { type: 'string' } } })
    const report = await runDoctor({ ...values, envPath: values['env-path'], tripsDir: values['trips-dir'], distDir: values['dist-dir'] })
    process.exitCode = report.exitCode
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
