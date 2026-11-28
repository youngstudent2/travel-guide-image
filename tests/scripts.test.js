import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { parseDotEnv } from '../server/env.js'
import { runDoctor } from '../scripts/doctor.js'
import { serverOrigin } from '../scripts/open.js'
import { formatClientConfig, maskKey, runSetup, upsertEnvKey } from '../scripts/setup.js'

const exec = promisify(execFile)
const fixtureKey = 'abcd123456789wxyz'
async function tempDir(t) {
  const folder = await mkdtemp(join(tmpdir(), 'travel-scripts-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}

test('maskKey hides the middle and fully masks short keys', () => {
  assert.equal(maskKey(fixtureKey), 'abcd...wxyz')
  for (const short of ['a', '12345678']) assert.ok(!maskKey(short).includes(short))
  assert.equal(maskKey(''), '')
})

test('upsertEnvKey creates or updates only the assignment, preserving comments and CRLF', () => {
  assert.equal(upsertEnvKey('', 'KEY', 'abc'), 'KEY=abc\n')
  assert.equal(upsertEnvKey('A=1\r\n# commented', 'KEY', 'abc'), 'A=1\r\n# commented\r\nKEY=abc\r\n')
  const input = '# KEY=comment\r\nexport KEY = "old#value"  # local\r\nPORT=8080\r\n'
  assert.equal(upsertEnvKey(input, 'KEY', 'new'), input.replace('"old#value"', 'new'))
  const quoted = 'key "#value"'
  assert.equal(parseDotEnv(upsertEnvKey('KEY=a\nKEY=b', 'KEY', quoted)).KEY, quoted)
  assert.equal(upsertEnvKey('\uFEFFKEY="old#key"', 'KEY', 'new'), '\uFEFFKEY=new')
  assert.throws(() => upsertEnvKey('', 'KEY', 'a\nPORT=123'))
})

test('client snippets use the absolute forward-slash stdio path', () => {
  const root = 'D:\\Travel Guides\\planner'
  const script = 'D:/Travel Guides/planner/server/mcp.js'
  const all = formatClientConfig('all', root)
  assert.doesNotMatch(all, /--use-env-proxy|\\/)
  assert.match(formatClientConfig('claude', root), /\.mcp\.json.*node server\/mcp\.js/)
  assert.ok(formatClientConfig('codex', root).endsWith(
    '[mcp_servers.travel-guide-workflow]\ncommand = "node"\nargs = ["' + script + '"]'))
  for (const client of ['cursor', 'qoder']) {
    const snippet = formatClientConfig(client, root)
    assert.ok(all.includes(snippet))
    const config = JSON.parse(snippet.slice(snippet.indexOf('\n') + 1))
    assert.deepEqual(config.mcpServers['travel-guide-workflow'], { command: 'node', args: [script] })
  }
})

test('non-interactive setup uses the example, masks output, and merges opt-in Cursor config', async t => {
  const root = await tempDir(t)
  const envPath = join(root, 'custom.env')
  const logs = []
  await writeFile(join(root, '.env.example'), '# template\nAMAP_MAPS_API_KEY=\nPORT=4179\n')
  await mkdir(join(root, '.cursor'))
  const cursorPath = join(root, '.cursor', 'mcp.json')
  await writeFile(cursorPath, '{"mcpServers":{"other":{"command":"other"}}}')
  const options = { projectRoot: root, envPath, key: fixtureKey, noVerify: true, interactive: false, log: line => logs.push(line) }
  assert.equal((await runSetup(options)).ok, true)
  assert.equal(await readFile(envPath, 'utf8'), '# template\nAMAP_MAPS_API_KEY=' + fixtureKey + '\nPORT=4179\n')
  assert.deepEqual(Object.keys(JSON.parse(await readFile(cursorPath)).mcpServers), ['other'])
  await runSetup({ ...options, writeCursor: true })
  const { mcpServers } = JSON.parse(await readFile(cursorPath))
  assert.deepEqual(mcpServers.other, { command: 'other' })
  assert.equal(mcpServers['travel-guide-workflow'].args[0], root.replace(/\\/g, '/') + '/server/mcp.js')
  assert.ok(logs.some(line => line.includes(maskKey(fixtureKey))))
  assert.ok(logs.every(line => !line.includes(fixtureKey)))
})

test('setup preserves existing .env on rejected key and doctor reports rejected MCP keys cleanly', async t => {
  const dir = await tempDir(t)
  const envPath = join(dir, '.env')
  await writeFile(envPath, 'AMAP_MAPS_API_KEY=existing-working-key\n')
  const messages = []
  const log = line => messages.push(line)
  const connect = t.mock.method(Client.prototype, 'connect', async () => {
    throw Object.assign(new Error(fixtureKey), { status: 401 })
  })
  const setup = await runSetup({ key: fixtureKey, envPath, interactive: false, log })
  assert.equal(setup.ok, false)
  assert.equal(await readFile(envPath, 'utf8'), 'AMAP_MAPS_API_KEY=existing-working-key\n')
  await writeFile(envPath, 'AMAP_MAPS_API_KEY=' + fixtureKey + '\n')
  const doctor = await runDoctor({ envPath, tripsDir: dir, distDir: dir, host: '127.0.0.1', port: 1, log })
  assert.equal(doctor.exitCode, 1)
  assert.equal(doctor.checks.find(c => c.name === 'amap').code, 'AMAP_KEY_INVALID')
  assert.equal(connect.mock.callCount(), 2)
  assert.equal(messages.filter(line => line.includes('AMAP_KEY_INVALID') && line.includes('Web 服务')).length, 2)
  assert.ok(messages.every(line => !line.includes(fixtureKey)))
  assert.equal(serverOrigin('0.0.0.0', '4178'), 'http://127.0.0.1:4178')
  assert.equal(serverOrigin('::', '4178'), 'http://[::1]:4178')
})

test('offline doctor checks all trips, reports individual problems and checks a live local port', async t => {
  const dir = await tempDir(t)
  const envPath = join(dir, '.env')
  const tripsDir = join(dir, 'trips')
  const distDir = join(dir, 'dist')
  const server = createServer((req, res) => {
    if (req.url === '/api/config') return res.end(JSON.stringify({ amapConfigured: false }))
    if (req.url === '/') return res.end('<!doctype html><title>ok</title>')
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(done => server.close(done)))
  const port = server.address().port
  await writeFile(envPath, 'AMAP_MAPS_API_KEY=' + fixtureKey)
  await mkdir(join(tripsDir, 'lake'), { recursive: true })
  await writeFile(join(tripsDir, 'lake', 'trip.json'), JSON.stringify({ id: 'lake', title: 'Lake', days: [{ points: [] }] }))
  const options = { offline: true, json: true, envPath, tripsDir, distDir, host: '127.0.0.1', port }
  let output
  const inspect = () => runDoctor({ ...options, log: line => { output = line } })
  const report = await inspect()
  assert.deepEqual(JSON.parse(output), report)
  assert.equal(report.exitCode, 0)
  assert.ok(!output.includes(fixtureKey))
  assert.deepEqual(Object.fromEntries(report.checks.map(c => [c.name, c.status])),
    { node: 'ok', env: 'ok', amap: 'warn', trips: 'ok', build: 'warn', port: 'ok' })
  await mkdir(distDir)
  await writeFile(join(distDir, 'index.html'), '')
  for (const [id, contents] of [['bad-json', '{'], ['bad-schema', '{"id":"bad-schema","days":[]}']]) {
    await mkdir(join(tripsDir, id))
    await writeFile(join(tripsDir, id, 'trip.json'), contents)
  }
  const broken = await inspect()
  assert.equal(broken.exitCode, 1)
  assert.equal(broken.checks.find(c => c.name === 'build').status, 'ok')
  const trips = broken.checks.find(c => c.name === 'trips')
  assert.equal(trips.status, 'fail')
  assert.equal(trips.valid, 1)
  assert.equal(trips.invalid.length, 2)
  assert.ok(trips.invalid.every(issue => issue.errors.length && issue.file.endsWith('trip.json')))
  assert.match(trips.invalid[1].errors.join(' '), /trip\.days/)

  const launcher = fileURLToPath(new URL('../scripts/open.js', import.meta.url))
  const { stdout } = await exec(process.execPath, [launcher, '--port', String(port), '--trip', '湖 & 山', '--no-browser'],
    { env: { ...process.env, HOST: '127.0.0.1' } })
  assert.equal(stdout.trim(), 'http://127.0.0.1:' + port + '/?trip=' + encodeURIComponent('湖 & 山'))
})

test('doctor CLI exits successfully without a key unless strict mode is set', async t => {
  const dir = await tempDir(t)
  const cli = fileURLToPath(new URL('../scripts/doctor.js', import.meta.url))
  const args = [cli, '--offline', '--json', '--env-path', join(dir, '.env'), '--trips-dir', join(dir, 'trips'),
    '--dist-dir', dir, '--host', '127.0.0.1', '--port', '1']
  const env = { ...process.env, AMAP_MAPS_API_KEY: '' }
  const { stdout } = await exec(process.execPath, args, { env })
  assert.equal(JSON.parse(stdout).checks.find(c => c.name === 'env').status, 'warn')
  await assert.rejects(exec(process.execPath, [...args, '--strict'], { env }), error =>
    error.code === 1 && JSON.parse(error.stdout).checks.find(c => c.name === 'env').status === 'fail')
})
