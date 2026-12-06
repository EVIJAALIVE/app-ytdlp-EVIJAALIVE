import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = mkdtempSync(path.join(tmpdir(), 'ytdlp-verify-'))
const port = 45931
const base = `http://127.0.0.1:${port}`
process.env.ACDE_APP_DATA = data

const failures = []
function check(condition, message) {
  if (!condition) failures.push(message)
  else process.stdout.write(`ok  ${message}\n`)
}

const engine = await import('../src/engine.js')
check(engine.parseProgress('PROG  12.5%|1.00MiB/s|00:03')?.percent === 12.5, 'progress parser reads percent')
check(engine.parseProgress('not progress') == null, 'progress parser ignores other lines')

const ffprobe = path.join(root, 'runtime/ffmpeg/bin/ffprobe')
function probe(file) {
  const result = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,codec_type', '-of', 'json', file], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || 'ffprobe failed')
  const info = JSON.parse(result.stdout)
  return {
    duration: Number(info.format?.duration),
    codecs: (info.streams || []).map((stream) => stream.codec_name),
  }
}

let stderr = ''
function startServer() {
  stderr = ''
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, ACDE_APP_DATA: data, PORT: '', YTDLP_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => process.stdout.write(chunk))
  child.stderr.on('data', (chunk) => {
    stderr += chunk
    process.stderr.write(chunk)
  })
  return child
}

async function stopServer(child) {
  if (!child || child.killed) return
  child.kill('SIGTERM')
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 4000)
    child.on('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

async function api(pathname, options = {}) {
  const response = await fetch(base + pathname, options)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(body.error?.message || `${response.status} ${pathname}`)
    error.status = response.status
    error.body = body
    throw error
  }
  return body
}

async function waitHealth() {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < 20000) {
    try {
      const health = await api('/api/health')
      if (health.ok && health.fixtureUrl && health.secondFixtureUrl) return health
      last = JSON.stringify(health)
    } catch (error) {
      last = error.message
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`backend did not become ready: ${last}\n${stderr}`)
}

async function download(body) {
  const { jobId } = await api('/api/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const started = Date.now()
  while (Date.now() - started < 120000) {
    const job = await api(`/api/jobs/${jobId}`)
    if (job.state === 'done') return job.result
    if (job.state === 'error' || job.state === 'cancelled') throw new Error(job.error || job.state)
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error('download timed out')
}

let server = startServer()
try {
  const health = await waitHealth()
  check(health.ytdlp === '2026.12.06', `bundled yt-dlp version ${health.ytdlp}`)
  const listed = await api('/api/formats', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: health.fixtureUrl }),
  })
  check(String(listed.title).startsWith('Bundled test clip'), `title is ${listed.title}`)
  check(Array.isArray(listed.formats) && listed.formats.length >= 1, `formats listed: ${listed.formats?.length}`)
  process.stdout.write(`formats ${JSON.stringify(listed.formats)} subs ${JSON.stringify(listed.subtitles)}\n`)

  const fileUrl = await fetch(base + '/api/formats', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'file:///etc/passwd' }),
  })
  check(fileUrl.status === 400, 'file URLs are rejected')

  const video = await download({ url: health.fixtureUrl, mode: 'video' })
  const videoPath = path.join(data, 'downloads', video.filename)
  const videoInfo = probe(videoPath)
  check(video.bytes > 1000, `video bytes ${video.bytes}`)
  check(videoInfo.duration > 5, `full video duration ${videoInfo.duration}`)
  const media = await fetch(`${base}/api/history/${video.id}/media`, { headers: { range: 'bytes=0-16' } })
  check(media.status === 206, `history media range status ${media.status}`)
  check((media.headers.get('content-type') || '').includes('video'), `media type ${media.headers.get('content-type')}`)

  const audio = await download({ url: health.fixtureUrl, mode: 'audio', bitrate: '128K' })
  const audioInfo = probe(path.join(data, 'downloads', audio.filename))
  check(audio.filename.endsWith('.mp3'), `audio filename ${audio.filename}`)
  check(audioInfo.codecs.includes('mp3'), `audio codecs ${audioInfo.codecs.join(',')}`)

  const clip = await download({ url: health.fixtureUrl, mode: 'video', start: '1', end: '3' })
  const clipInfo = probe(path.join(data, 'downloads', clip.filename))
  check(clipInfo.duration > 0.4 && clipInfo.duration < videoInfo.duration - 1, `clip duration ${clipInfo.duration} vs full ${videoInfo.duration}`)

  await api('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mp3Bitrate: '128K' }),
  })
  await api('/api/queue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ urls: [health.fixtureUrl, health.secondFixtureUrl], mode: 'video' }),
  })
  await api('/api/queue/start', { method: 'POST' })
  const queueStarted = Date.now()
  let queue = await api('/api/queue')
  while (Date.now() - queueStarted < 120000) {
    queue = await api('/api/queue')
    if (!queue.running && queue.items.every((item) => item.state === 'done')) break
    if (queue.items.some((item) => item.state === 'error')) break
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  check(queue.items.length === 2 && queue.items.every((item) => item.state === 'done'), `queue states ${queue.items.map((item) => item.state).join(',')}`)

  const before = engine.loadHistory().length
  const slow = engine.startDownload({ url: health.fixtureUrl, mode: 'video', limitRate: '40K' }, {
    onProgress(progress) {
      if (progress.percent != null) slow.saw = true
    },
  })
  slow.saw = false
  const progressWait = Date.now()
  while (!slow.saw && Date.now() - progressWait < 20000) await new Promise((resolve) => setTimeout(resolve, 200))
  slow.cancel()
  let cancelled = false
  try {
    await slow.done
  } catch (error) {
    cancelled = error.code === 'cancelled'
  }
  check(slow.saw, 'live progress callback fired')
  check(cancelled, 'cancel stops the download')
  check(engine.loadHistory().length === before, 'cancelled download is not stored as a finished file')

  await stopServer(server)
  server = startServer()
  const again = await waitHealth()
  const history = await api('/api/history')
  const settings = await api('/api/settings')
  check(again.fixtureUrl.startsWith('http://127.0.0.1:'), 'fixture URL is served again after restart')
  check(history.items.some((item) => item.id === video.id && item.missing === false), 'history survived restart')
  check(settings.mp3Bitrate === '128K', `saved bitrate ${settings.mp3Bitrate}`)
  const reopened = await fetch(`${base}/api/history/${video.id}/media`)
  check(reopened.status === 200, `reopened file status ${reopened.status}`)
} catch (error) {
  failures.push(error instanceof Error ? error.stack || error.message : String(error))
} finally {
  await stopServer(server)
}

if (failures.length) {
  process.stderr.write(`\n${failures.length} failure(s)\n${failures.join('\n\n')}\n`)
  process.stderr.write(`data directory kept at ${data}\n`)
  process.exit(1)
}
rmSync(data, { recursive: true, force: true })
process.stdout.write('all core checks passed\n')
