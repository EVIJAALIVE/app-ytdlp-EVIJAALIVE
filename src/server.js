import { createServer } from 'node:http'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  AppError,
  addToQueue,
  contentType,
  createReadStreamAt,
  fileSize,
  findRoot,
  historyItem,
  listFormats,
  loadHistory,
  loadQueue,
  loadSettings,
  mediaFile,
  reconcile,
  removePartial,
  removeQueueItem,
  runtimeInfo,
  saveSettings,
  startDownload,
  tools,
  updateQueueItem,
} from './engine.js'

function log(message) {
  process.stdout.write(`[yt-dlp] ${message}\n`)
}

let fixture = null
let active = null
let pumping = false
let stopQueue = false

function publicItem(item) {
  if (!item) return null
  return {
    id: item.id,
    url: item.url || '',
    title: item.title || '',
    filename: item.filename || '',
    bytes: item.bytes || 0,
    duration: item.duration ?? null,
    codec: item.codec || '',
    mode: item.mode || '',
    formatId: item.formatId || '',
    section: item.section || null,
    bitrate: item.bitrate || '',
    createdAt: item.createdAt || '',
    missing: !!item.missing,
  }
}

function snapshot(job = active) {
  if (!job) return null
  return {
    id: job.id,
    state: job.state,
    percent: job.percent,
    text: job.text,
    error: job.error,
    mode: job.spec?.mode || '',
    url: job.spec?.url || '',
    result: publicItem(job.result),
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function sendError(res, error) {
  const code = error instanceof AppError ? error.code : 'failed'
  const status = code === 'not_found' || code === 'missing' ? 404
    : code === 'busy' ? 409
      : code === 'bad_url' || code === 'bad_json' || code === 'bad_format' || code === 'bad_section' || code === 'bad_mode' || code === 'bad_bitrate' || code === 'bad_queue' || code === 'bad_id' || code === 'playlist' ? 400
        : 500
  sendJson(res, status, { error: { code, message: error instanceof Error ? error.message : String(error) } })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new AppError('bad_json', 'The request is too large.'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!chunks.length) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new AppError('bad_json', 'The request is not JSON.'))
      }
    })
    req.on('error', reject)
  })
}

function launch(spec) {
  if (active?.state === 'running') throw new AppError('busy', 'A download is already running.')
  let handle
  const job = {
    id: '',
    spec,
    state: 'running',
    percent: 0,
    text: 'Starting',
    error: '',
    result: null,
    cancel() { handle?.cancel() },
  }
  handle = startDownload(spec, {
    onProgress(progress) {
      if (active?.id !== job.id) return
      if (progress.percent != null) job.percent = progress.percent
      if (progress.text) job.text = progress.text
    },
  })
  job.id = handle.id
  active = job
  handle.done.then((result) => {
    if (active?.id !== job.id) return
    job.state = 'done'
    job.percent = 100
    job.text = 'Finished'
    job.result = result
  }).catch((error) => {
    if (active?.id !== job.id) return
    job.state = error.code === 'cancelled' ? 'cancelled' : 'error'
    job.error = error.message
    job.text = job.state === 'cancelled' ? 'Cancelled' : 'Failed'
    removePartial(job.id)
  })
  return job
}

function waitJob(job) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (job.state === 'done') {
        clearInterval(timer)
        resolve(job.result)
      } else if (job.state === 'error' || job.state === 'cancelled') {
        clearInterval(timer)
        reject(new AppError(job.state === 'cancelled' ? 'cancelled' : 'ytdlp', job.error || 'Download failed.'))
      }
    }, 200)
  })
}

async function pumpQueue() {
  if (pumping) return
  pumping = true
  stopQueue = false
  try {
    for (;;) {
      if (stopQueue) break
      if (active?.state === 'running') {
        await waitJob(active).catch(() => {})
        continue
      }
      const next = loadQueue().find((item) => item.state === 'pending')
      if (!next) break
      updateQueueItem(next.id, { state: 'running', error: '' })
      try {
        const job = launch({ url: next.url, mode: next.mode, bitrate: loadSettings().mp3Bitrate })
        const result = await waitJob(job)
        updateQueueItem(next.id, { state: 'done', historyId: result.id, error: '' })
      } catch (error) {
        updateQueueItem(next.id, {
          state: error.code === 'cancelled' ? 'interrupted' : 'error',
          error: error.message,
        })
        break
      }
    }
  } finally {
    pumping = false
  }
}

function cancelActive() {
  stopQueue = true
  if (active?.state === 'running') {
    active.cancel()
    return true
  }
  return false
}

function startFixture() {
  const dir = tools().fixtureDir
  if (!existsSync(path.join(dir, 'page.html'))) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const fixtureServer = createServer((req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const rel = decodeURIComponent(url.pathname)
        const name = rel === '/' ? 'page.html' : rel.replace(/^\/+/, '')
        if (!name || name.split('/').includes('..')) {
          res.writeHead(403)
          res.end('no')
          return
        }
        const file = path.resolve(dir, name)
        const root = path.resolve(dir)
        if (!(file === root || file.startsWith(root + path.sep)) || !existsSync(file) || !statSync(file).isFile()) {
          res.writeHead(404)
          res.end('not found')
          return
        }
        res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-store', 'content-length': fileSize(file) })
        createReadStreamAt(file).pipe(res)
      } catch {
        res.writeHead(500)
        res.end('error')
      }
    })
    fixtureServer.once('error', reject)
    fixtureServer.listen(0, '127.0.0.1', () => {
      const address = fixtureServer.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/page.html`,
        secondUrl: `http://127.0.0.1:${port}/page2.html`,
        close() { fixtureServer.close() },
      })
    })
  })
}

function staticFile(urlPath) {
  const root = findRoot()
  let rel = ''
  if (urlPath === '/' || urlPath === '/index.html') rel = 'index.html'
  else if (urlPath === '/icon.svg') rel = 'icon.svg'
  else if (urlPath.startsWith('/src/')) rel = urlPath.slice(1)
  else return null
  if (rel.split('/').includes('..')) return null
  const file = path.resolve(root, rel)
  const srcRoot = path.resolve(root, 'src')
  const allowed = rel === 'index.html' || rel === 'icon.svg' || file === srcRoot || file.startsWith(srcRoot + path.sep)
  if (!allowed || !existsSync(file) || !statSync(file).isFile()) return null
  return file
}

function sendFile(req, res, file, downloadName) {
  const size = fileSize(file)
  const type = contentType(file)
  const range = !downloadName && req.headers.range
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (!match) {
      res.writeHead(416, { 'content-range': `bytes */${size}` })
      res.end()
      return
    }
    let start = match[1] ? Number(match[1]) : 0
    let end = match[2] ? Number(match[2]) : size - 1
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416, { 'content-range': `bytes */${size}` })
      res.end()
      return
    }
    end = Math.min(end, size - 1)
    res.writeHead(206, {
      'content-type': type,
      'content-length': end - start + 1,
      'content-range': `bytes ${start}-${end}/${size}`,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    })
    createReadStreamAt(file, { start, end }).pipe(res)
    return
  }
  const headers = {
    'content-type': type,
    'content-length': size,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  }
  if (downloadName) headers['content-disposition'] = `attachment; filename="${downloadName.replace(/"/g, '')}"`
  res.writeHead(200, headers)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  createReadStreamAt(file).pipe(res)
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    if (req.method === 'GET' && pathname === '/api/health') {
      const info = runtimeInfo()
      sendJson(res, 200, {
        ok: !!(info.python && info.ffmpeg && info.ytdlp),
        ytdlp: info.ytdlp,
        ffmpeg: info.ffmpeg,
        deno: info.deno,
        fixtureUrl: fixture?.url || '',
        secondFixtureUrl: fixture?.secondUrl || '',
        settings: loadSettings(),
      })
      return
    }
    if (req.method === 'GET' && pathname === '/api/settings') {
      sendJson(res, 200, loadSettings())
      return
    }
    if (req.method === 'PUT' && pathname === '/api/settings') {
      sendJson(res, 200, saveSettings(await readBody(req)))
      return
    }
    if (req.method === 'GET' && pathname === '/api/history') {
      sendJson(res, 200, { items: loadHistory().map(publicItem) })
      return
    }
    if (req.method === 'GET' && pathname === '/api/queue') {
      sendJson(res, 200, { items: loadQueue(), running: pumping })
      return
    }
    if (req.method === 'GET' && pathname === '/api/active') {
      sendJson(res, 200, { job: snapshot() })
      return
    }
    const historyMedia = pathname.match(/^\/api\/history\/([0-9a-f-]{36})\/media$/i)
    if (historyMedia && (req.method === 'GET' || req.method === 'HEAD')) {
      const { item, file } = mediaFile(historyMedia[1])
      sendFile(req, res, file, url.searchParams.get('download') ? item.filename : '')
      return
    }
    const historyOne = pathname.match(/^\/api\/history\/([0-9a-f-]{36})$/i)
    if (historyOne && req.method === 'GET') {
      const item = historyItem(historyOne[1])
      if (!item) throw new AppError('not_found', 'That download is not in the history.')
      sendJson(res, 200, publicItem(item))
      return
    }
    const jobOne = pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})$/i)
    if (jobOne && req.method === 'GET') {
      if (!active || active.id !== jobOne[1]) throw new AppError('not_found', 'That download is not running.')
      sendJson(res, 200, snapshot())
      return
    }
    const cancel = pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})\/cancel$/i)
    if (cancel && req.method === 'POST') {
      if (!active || active.id !== cancel[1]) throw new AppError('not_found', 'That download is not running.')
      cancelActive()
      sendJson(res, 200, { ok: true })
      return
    }
    const retry = pathname.match(/^\/api\/queue\/([0-9a-f-]{36})\/retry$/i)
    if (retry && req.method === 'POST') {
      const current = loadQueue().find((item) => item.id === retry[1])
      if (!current) throw new AppError('not_found', 'That queue item does not exist.')
      if (current.state === 'running') throw new AppError('busy', 'That download is already running.')
      sendJson(res, 200, { item: updateQueueItem(retry[1], { state: 'pending', error: '' }) })
      return
    }
    const queueItem = pathname.match(/^\/api\/queue\/([0-9a-f-]{36})$/i)
    if (queueItem && req.method === 'DELETE') {
      sendJson(res, 200, { ok: removeQueueItem(queueItem[1]) })
      return
    }
    if (req.method === 'POST' && pathname === '/api/formats') {
      const body = await readBody(req)
      sendJson(res, 200, await listFormats(body.url))
      return
    }
    if (req.method === 'POST' && pathname === '/api/download') {
      const body = await readBody(req)
      delete body.limitRate
      const job = launch(body)
      sendJson(res, 200, { jobId: job.id })
      return
    }
    if (req.method === 'POST' && pathname === '/api/queue') {
      const body = await readBody(req)
      const urls = Array.isArray(body.urls) ? body.urls : (body.url ? [body.url] : [])
      sendJson(res, 200, { items: addToQueue(urls, body.mode || 'video') })
      return
    }
    if (req.method === 'POST' && pathname === '/api/queue/start') {
      const pending = loadQueue().filter((item) => item.state === 'pending').length
      pumpQueue().catch((error) => log(error instanceof Error ? error.message : String(error)))
      sendJson(res, 200, { started: true, pending })
      return
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const file = staticFile(pathname)
      if (file) {
        sendFile(req, res, file, '')
        return
      }
    }
    sendJson(res, 404, { error: { code: 'not_found', message: 'Not found.' } })
  } catch (error) {
    if (!res.headersSent) sendError(res, error)
    else res.end()
  }
})

function shutdown() {
  stopQueue = true
  if (active?.state === 'running') active.cancel()
  try { fixture?.close() } catch { /* already closed */ }
  server.close()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

reconcile()
const port = Number(process.env.PORT || process.env.YTDLP_PORT || 3000)
startFixture().then((started) => {
  fixture = started
  if (fixture) log(`fixture ${fixture.url}`)
  server.listen(port, '127.0.0.1', () => {
    log(`listening on ${port}`)
    log(`data directory ${process.env.ACDE_APP_DATA || '(project .data)'}`)
  })
}).catch((error) => {
  log(`fixture failed: ${error instanceof Error ? error.message : String(error)}`)
  server.listen(port, '127.0.0.1', () => log(`listening on ${port}`))
})
