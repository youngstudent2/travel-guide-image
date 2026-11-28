import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { verifyAmapKey } from '../server/amap.js'
import { DEFAULT_ENV_PATH, parseDotEnv } from '../server/env.js'

const root = dirname(DEFAULT_ENV_PATH)
const keyName = 'AMAP_MAPS_API_KEY'
const clients = ['claude', 'codex', 'cursor', 'qoder']

export function maskKey(key = '') {
  if (!key) return ''
  return key.length > 8 ? key.slice(0, 4) + '...' + key.slice(-4) : '****'
}

export function upsertEnvKey(content, key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /[\r\n\0]/.test(value))
    throw new Error('Invalid .env assignment.')
  const encoded = /^[\w.-]*$/.test(value) ? value : JSON.stringify(value)
  const assignment = new RegExp('^(\\uFEFF?[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[ \\t]*)')
  let found = false
  const updated = content.split(/(\r?\n)/).map(line => {
    const prefix = line.match(assignment)?.[0]
    if (!prefix) return line
    found = true
    const old = line.slice(prefix.length)
    const comment = old.match(/^(?:"(?:\\.|[^"\\])*"|'[^']*'|(?!["'])[^#]*?)([ \t]*#.*)$/)?.[1]
    return prefix + encoded + (comment ? (comment.startsWith('#') ? ' ' : '') + comment : '')
  }).join('')
  if (found) return updated
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  return content + (content && !content.endsWith('\n') ? newline : '') + key + '=' + encoded + newline
}

function serverConfig(projectRoot) {
  return { command: 'node', args: [projectRoot.replace(/\\/g, '/').replace(/\/$/, '') + '/server/mcp.js'] }
}

export function formatClientConfig(client, projectRoot = root) {
  const server = serverConfig(projectRoot)
  if (client === 'all') return clients.map(name => formatClientConfig(name, projectRoot)).join('\n\n')
  if (client === 'claude') return 'Claude Code 从仓库根目录启动即可，.mcp.json 已配置 node server/mcp.js。'
  if (client === 'codex')
    return '# ~/.codex/config.toml (或 .codex/config.toml)\n[mcp_servers.travel-guide-workflow]\ncommand = "node"\nargs = ' + JSON.stringify(server.args)
  if (!['cursor', 'qoder'].includes(client)) throw new Error('请选择 codex、claude、cursor、qoder 或 all。')
  const label = client === 'cursor' ? 'Cursor · .cursor/mcp.json' : 'Qoder / Antigravity / Windsurf / Cline · stdio MCP'
  return label + '\n' + JSON.stringify({ mcpServers: { 'travel-guide-workflow': server } }, null, 2)
}

async function readOptional(path) {
  try { return await readFile(path, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function writeConfig(path, content) {
  await mkdir(dirname(path), { recursive: true })
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, content, { mode: 0o600, flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

async function promptKey(current) {
  const prompt = current ? '高德 Web 服务 Key（回车保留 ' + maskKey(current) + '）' : '高德 Web 服务 Key（回车跳过）'
  // Suppress terminal echo while readline is editing the secret.
  const output = new Writable({ write(_chunk, _encoding, done) { done() } })
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  process.stdout.write(prompt + '：')
  try { return (await rl.question('')).trim() || current } finally {
    rl.close()
    process.stdout.write('\n')
  }
}

export async function runSetup({ key, client = 'all', noVerify = false, writeCursor = false,
  envPath = DEFAULT_ENV_PATH, projectRoot = root, interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
  log = console.log } = {}) {
  const config = formatClientConfig(client, projectRoot)
  const original = await readOptional(envPath)
  const template = original ?? await readOptional(join(projectRoot, '.env.example')) ?? ''
  const current = parseDotEnv(template)[keyName] || ''
  const inherited = process.env[keyName]?.trim()
  const entered = key !== undefined
  if (key === undefined && interactive) key = await promptKey(current || inherited || '')
  const value = (key ?? current).trim()
  const replacing = entered || value !== current
  const effective = replacing ? (value || inherited) : (inherited || value)
  log(effective ? '高德 Key：' + maskKey(effective) : '已跳过高德 Key，可稍后运行 npm run setup 配置。')
  if (inherited && value && inherited !== value) log('当前终端的同名环境变量优先于 .env；要使用新 Key，请更新或清除该变量。')
  let ok = true
  if (!noVerify && effective) {
    const result = await verifyAmapKey(effective)
    ok = result.ok
    log(ok ? '高德 MCP 验证成功。' : result.code + ' · ' + result.message)
  }
  const updated = upsertEnvKey(template, keyName, value)
  if (!ok && replacing && value) {
    log('验证未通过，已保留原有 .env 未覆盖。如需强制写入请添加 --no-verify。')
  } else if (updated !== original) {
    await writeConfig(envPath, updated)
  }
  log(config)
  if (writeCursor) {
    const path = join(projectRoot, '.cursor', 'mcp.json')
    const existing = JSON.parse((await readOptional(path)) ?? '{}')
    if (!existing || typeof existing !== 'object' || Array.isArray(existing))
      throw new Error('.cursor/mcp.json 需要包含 JSON 对象。')
    existing.mcpServers ??= {}
    if (typeof existing.mcpServers !== 'object' || Array.isArray(existing.mcpServers))
      throw new Error('.cursor/mcp.json 中的 mcpServers 需要是 JSON 对象。')
    existing.mcpServers['travel-guide-workflow'] = serverConfig(projectRoot)
    await writeConfig(path, JSON.stringify(existing, null, 2) + '\n')
    log('已写入 ' + path)
  }
  return { ok, envPath }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({ options: { key: { type: 'string' }, client: { type: 'string' },
      'no-verify': { type: 'boolean' }, 'write-cursor': { type: 'boolean' }, 'env-path': { type: 'string' } } })
    const result = await runSetup({ ...values, noVerify: values['no-verify'], writeCursor: values['write-cursor'],
      envPath: values['env-path'], interactive: process.argv.length === 2 && process.stdin.isTTY && process.stdout.isTTY })
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
