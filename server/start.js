import http from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mapApi } from './api.js'
import { loadEnv, readEnvValue } from './env.js'

loadEnv({ targetEnv: {} })
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const output = fileURLToPath(new URL('../output/', import.meta.url))
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
}

async function serveFile(req, res, distDir, outputDir) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { Allow: 'GET, HEAD' })
    return res.end()
  }
  try {
    const pathname = decodeURIComponent(req.url.split('?', 1)[0])
    if (!pathname.startsWith('/') || /[\\:\0]/.test(pathname) || pathname.split('/').includes('..'))
      throw new Error('Invalid path')
    const album = pathname.startsWith('/output/')
    const root = await realpath(album ? outputDir : distDir)
    let name = album ? pathname.slice('/output'.length) : pathname
    if (name.endsWith('/')) name += 'index.html'
    const filename = await realpath(path.join(root, name))
    const relative = path.relative(root, filename)
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new Error('Invalid path')
    const content = await readFile(filename)
    res.writeHead(200, { 'Content-Type': types[path.extname(filename).toLowerCase()] || 'application/octet-stream',
      'Content-Length': content.length, 'X-Content-Type-Options': 'nosniff' })
    res.end(req.method === 'HEAD' ? undefined : content)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
}

export function createHttpServer({ distDir = dist, outputDir = output, tripsDir } = {}) {
  return http.createServer((req, res) =>
    mapApi(req, res, () => serveFile(req, res, distDir, outputDir), { tripsDir }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = readEnvValue('HOST') || '127.0.0.1'
  const port = Number(readEnvValue('PORT') || 4178)
  const server = createHttpServer()
  server.listen(port, host, () => console.log('行程地图 http://' + host + ':' + server.address().port))
}
