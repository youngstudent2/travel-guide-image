import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { statSync } from 'node:fs'
import { isIP } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DEFAULT_ENV_PATH, readEnvValue } from '../server/env.js'

const root = dirname(DEFAULT_ENV_PATH)

export function serverOrigin(host, port) {
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535) throw new Error('PORT 必须为 1–65535 之间的整数。')
  const raw = host.replace(/^\[(.*)\]$/, '$1')
  const name = raw === '0.0.0.0' ? '127.0.0.1' : raw === '::' ? '::1' : raw
  if (!isIP(name) && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(name)) throw new Error('HOST 必须是主机名或 IP 地址。')
  const url = new URL('http://' + (isIP(name) === 6 ? '[' + name + ']' : name))
  return 'http://' + url.hostname + ':' + Number(port)
}

export async function probePlanner(origin, timeout = 1000) {
  try {
    const response = await fetch(origin + '/api/config', { signal: AbortSignal.timeout(timeout), redirect: 'error' })
    const config = response.ok && await response.json().catch(() => null)
    if (typeof config?.amapConfigured !== 'boolean') return 'occupied'
    const page = await fetch(origin + '/', { signal: AbortSignal.timeout(timeout), redirect: 'error' })
    return page.ok ? 'ready' : 'needs-build'
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED' ? 'closed' : 'unreachable'
  }
}

function ensureBuilt() {
  if (statSync(join(root, 'dist/index.html'), { throwIfNoEntry: false })?.isFile()) return
  const win = process.platform === 'win32'
  const build = spawnSync(win ? 'cmd.exe' : 'npm', win ? ['/d', '/c', 'npm run build'] : ['run', 'build'],
    { cwd: root, stdio: 'inherit' })
  if (build.error) throw build.error
  if (build.status !== 0) throw new Error('npm run build 失败。')
}

async function launch(command, args, options) {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', ...options })
  await once(child, 'spawn')
  child.unref()
}

export async function runOpen({ trip, port = readEnvValue('PORT') || 4178, noBrowser = false } = {}) {
  const host = readEnvValue('HOST') || '127.0.0.1'
  const origin = serverOrigin(host, port)
  const state = await probePlanner(origin)
  if (state === 'occupied') throw new Error(origin + ' 已被其他 HTTP 服务占用。请在 .env 中修改 PORT 后重试。')
  if (state === 'needs-build') {
    ensureBuilt()
    if (await probePlanner(origin) !== 'ready')
      throw new Error(origin + ' 前端页面暂不可用，请检查运行中的服务或重启 npm start。')
  } else if (state !== 'ready') {
    ensureBuilt()
    await launch(process.execPath, ['server/start.js'], { cwd: root, windowsHide: true,
      env: { ...process.env, HOST: host.replace(/^\[(.*)\]$/, '$1'), PORT: String(port) } })
    const deadline = Date.now() + 15000
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('等待服务超时：' + origin + '。请检查端口或运行 npm start 查看日志。')
      if (await probePlanner(origin, Math.min(remaining, 1000)) === 'ready') break
      await delay(Math.min(300, Math.max(0, deadline - Date.now())))
    }
  }
  const url = origin + '/' + (trip ? '?trip=' + encodeURIComponent(trip) : '')
  console.log(url)
  if (!noBrowser) {
    if (process.platform === 'win32') {
      // Expand the URL once, inside quotes, so cmd does not reinterpret percent-encoded text.
      await launch('cmd.exe', ['/d', '/v:off', '/c', 'start "" "%PLANNER_OPEN_URL%"'], {
        windowsVerbatimArguments: true, windowsHide: true, env: { ...process.env, PLANNER_OPEN_URL: url },
      })
    } else await launch(process.platform === 'darwin' ? 'open' : 'xdg-open', [url])
  }
  return url
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { 'no-browser': { type: 'boolean' }, trip: { type: 'string' }, port: { type: 'string' } } })
    await runOpen({ ...values, noBrowser: values['no-browser'] })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
