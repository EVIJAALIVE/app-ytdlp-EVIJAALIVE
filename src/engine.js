import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const BITRATES = new Set(['128K', '192K', '320K'])
const FORMAT_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
const SECONDS = /^\d+(\.\d+)?$/

export class AppError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function here() {
  return path.dirname(fileURLToPath(import.meta.url))
}

export function findRoot() {
  const start = here()
  const candidates = [start, path.resolve(start, '..'), path.resolve(start, '../..')]
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'runtime/python/bin/python3'))) return candidate
  }
  throw new AppError('missing_runtime', 'Bundled Python is missing. Run bun install so scripts/prepare.mjs can fetch it.')
}

export function tools() {
  const root = findRoot()
  const pythonDir = path.join(root, 'runtime/python')
  const ffmpegBin = path.join(root, 'runtime/ffmpeg/bin')
  return {
    root,
    python: path.join(pythonDir, 'bin/python3'),
    ffmpegBin,
    ffmpeg: path.join(ffmpegBin, 'ffmpeg'),
    ffprobe: path.join(ffmpegBin, 'ffprobe'),
    deno: path.join(root, 'runtime/deno/deno'),
    fixtureDir: path.join(root, 'runtime/fixture'),
    certifi: findCertifi(pythonDir),
  }
}

function findCertifi(pythonDir) {
  const site = path.join(pythonDir, 'lib')
  if (!existsSync(site)) return ''
  const versions = readdirSync(site).filter((name) => name.startsWith('python'))
  for (const version of versions) {
    const file = path.join(site, version, 'site-packages/certifi/cacert.pem')
    if (existsSync(file)) return file
  }
  return ''
}

export function dataDir() {
  const dir = process.env.ACDE_APP_DATA || path.join(findRoot(), '.data')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function downloadsDir() {
  const dir = path.join(dataDir(), 'downloads')
  mkdirSync(dir, { recursive: true })
  return dir
}

function tmpDir() {
  const dir = path.join(dataDir(), 'tmp')
  mkdirSync(dir, { recursive: true })
  return dir
}

function cacheDir() {
  const dir = path.join(dataDir(), 'cache')
  mkdirSync(dir, { recursive: true })
  return dir
}

function configDir() {
  const dir = path.join(dataDir(), 'config')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function toolEnv() {
  const bin = tools()
  const parts = [path.dirname(bin.python), bin.ffmpegBin, path.dirname(bin.deno), process.env.PATH || ''].filter(Boolean)
  const env = {
    ...process.env,
    PATH: parts.join(path.delimiter),
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONSAFEPATH: '1',
    PYTHONPATH: '',
    XDG_CACHE_HOME: cacheDir(),
    XDG_CONFIG_HOME: configDir(),
    DENO_DIR: path.join(dataDir(), 'deno'),
  }
  if (bin.certifi) env.SSL_CERT_FILE = bin.certifi
  return env
}

export function assertHttpUrl(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 2000) {
    throw new AppError('bad_url', 'Enter an http or https URL.')
  }
  let url
  try {
    url = new URL(value)
  } catch {
    throw new AppError('bad_url', 'Enter an http or https URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError('bad_url', 'Only http and https URLs can be used.')
  }
  if (url.username || url.password) throw new AppError('bad_url', 'URLs with a username or password are not accepted.')
  return url.toString()
}

export function assertBitrate(value) {
  const bitrate = value || '192K'
  if (!BITRATES.has(bitrate)) throw new AppError('bad_bitrate', 'MP3 bitrate must be 128K, 192K, or 320K.')
  return bitrate
}

export function assertFormatId(value) {
  if (value == null || value === '') return ''
  if (typeof value !== 'string' || !FORMAT_ID.test(value)) throw new AppError('bad_format', 'That format id cannot be used.')
  return value
}

export function assertSection(start, end) {
  if (start == null && end == null) return null
  if (start == null || end == null) throw new AppError('bad_section', 'A clip needs both a start and an end, in seconds.')
  const startText = String(start)
  const endText = String(end)
  if (!SECONDS.test(startText) || !SECONDS.test(endText)) throw new AppError('bad_section', 'Clip times must be numbers of seconds.')
  const startN = Number(startText)
  const endN = Number(endText)
  if (!(startN >= 0) || !(endN > startN) || endN > 24 * 60 * 60) {
    throw new AppError('bad_section', 'Clip end must be after the start, and within 24 hours.')
  }
  return { start: startText, end: endText }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
  renameSync(tmp, file)
}

function historyFile() {
  return path.join(dataDir(), 'history.json')
}

function settingsFile() {
  return path.join(dataDir(), 'settings.json')
}

function queueFile() {
  return path.join(dataDir(), 'queue.json')
}

export function loadSettings() {
  const stored = readJson(settingsFile(), {})
  return { mp3Bitrate: BITRATES.has(stored.mp3Bitrate) ? stored.mp3Bitrate : '192K' }
}

export function saveSettings(next) {
  const current = loadSettings()
  const saved = { mp3Bitrate: assertBitrate(next.mp3Bitrate ?? current.mp3Bitrate) }
  writeJson(settingsFile(), saved)
  return saved
}

export function loadHistory() {
  const stored = readJson(historyFile(), { items: [] })
  return Array.isArray(stored.items) ? stored.items : []
}

function saveHistory(items) {
  writeJson(historyFile(), { version: 1, items })
}

export function loadQueue() {
  const stored = readJson(queueFile(), { items: [] })
  return Array.isArray(stored.items) ? stored.items : []
}

export function saveQueue(items) {
  writeJson(queueFile(), { version: 1, items })
}

function resolveDownloaded(file) {
  if (!file) return ''
  if (path.isAbsolute(file)) return file
  return path.resolve(downloadsDir(), file)
}

function inside(rootDir, file) {
  const rootResolved = path.resolve(rootDir)
  const resolved = path.resolve(file)
  return resolved === rootResolved || resolved.startsWith(rootResolved + path.sep)
}

export function reconcile() {
  const downloads = downloadsDir()
  tmpDir()
  for (const dir of [downloads, tmpDir()]) {
    for (const name of readdirSync(dir)) {
      if (name.endsWith('.part') || name.endsWith('.ytdl') || name.endsWith('.temp')) {
        rmSync(path.join(dir, name), { force: true })
      }
    }
  }
  const items = loadHistory()
  let changed = false
  const known = new Set()
  for (const item of items) {
    const file = path.join(downloads, item.filename || '')
    const missing = !item.filename || !inside(downloads, file) || !existsSync(file)
    if (item.missing !== missing) {
      item.missing = missing
      changed = true
    }
    if (!missing) known.add(item.filename)
  }
  for (const name of readdirSync(downloads)) {
    if (known.has(name) || name.startsWith('.')) continue
    const file = path.join(downloads, name)
    if (!statSync(file).isFile()) continue
    items.unshift({
      id: randomUUID(),
      url: '',
      title: name,
      filename: name,
      bytes: statSync(file).size,
      duration: null,
      codec: '',
      mode: name.endsWith('.mp3') ? 'audio' : 'video',
      formatId: '',
      section: null,
      createdAt: new Date(statSync(file).mtimeMs).toISOString(),
      missing: false,
      adopted: true,
    })
    changed = true
  }
  if (changed) saveHistory(items)
  const queue = loadQueue()
  let queueChanged = false
  for (const item of queue) {
    if (item.state === 'running') {
      item.state = 'interrupted'
      item.error = 'The app closed before this download finished.'
      queueChanged = true
    }
  }
  if (queueChanged) saveQueue(queue)
}

export function parseProgress(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed.startsWith('PROG ')) return null
  const [pct = '', speed = '', eta = ''] = trimmed.slice(5).split('|')
  const match = /([\d.]+)\s*%/.exec(pct)
  const percent = match ? Math.max(0, Math.min(100, Number(match[1]))) : null
  const bits = [pct.trim()]
  if (speed.trim() && speed.trim() !== 'NA' && speed.trim() !== 'Unknown') bits.push(speed.trim())
  if (eta.trim() && eta.trim() !== 'NA' && eta.trim() !== 'Unknown') bits.push(`ETA ${eta.trim()}`)
  return { percent: Number.isFinite(percent) ? percent : null, text: bits.filter(Boolean).join(' · ') || 'Downloading' }
}

function baseArgs() {
  const bin = tools()
  const args = [
    '-m', 'yt_dlp',
    '--ignore-config',
    '--no-colors',
    '--no-playlist',
    '--ffmpeg-location', bin.ffmpegBin,
    '--cache-dir', cacheDir(),
  ]
  if (existsSync(bin.deno)) args.push('--js-runtimes', `deno:${bin.deno}`)
  return args
}

function runCapture(args) {
  const bin = tools()
  return new Promise((resolve, reject) => {
    const child = spawn(bin.python, args, { env: toolEnv(), cwd: dataDir(), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > 8_000_000) stdout = stdout.slice(-4_000_000)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > 64_000) stderr = stderr.slice(-32_000)
    })
    child.on('error', (error) => reject(new AppError('spawn', error.message)))
    child.on('exit', (code) => {
      if (code === 0) resolve({ stdout, stderr })
      else {
        const tail = stderr.trim().split('\n').slice(-12).join('\n') || stdout.trim().slice(-800)
        reject(new AppError('ytdlp', tail || `yt-dlp exited ${code}`))
      }
    })
  })
}

function parseInfo(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new AppError('bad_json', 'yt-dlp did not return format information.')
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new AppError('bad_json', 'yt-dlp returned information that was not valid JSON.')
  }
}

function summarize(info) {
  if (info && info._type === 'playlist') {
    throw new AppError('playlist', 'Paste a single video URL. Playlist URLs are not downloaded as a batch.')
  }
  const formats = []
  for (const format of info.formats || []) {
    if (!format || !format.format_id) continue
    if (format.ext === 'mhtml') continue
    if (String(format.format_id).startsWith('sb')) continue
    const height = Number(format.height) || 0
    const width = Number(format.width) || 0
    formats.push({
      formatId: String(format.format_id),
      ext: format.ext || '',
      resolution: height ? `${width || '?'}x${height}` : (format.resolution && format.resolution !== 'audio only' ? String(format.resolution) : ''),
      note: format.format_note || '',
      filesize: format.filesize || format.filesize_approx || null,
      vcodec: format.vcodec && format.vcodec !== 'none' ? format.vcodec : '',
      acodec: format.acodec && format.acodec !== 'none' ? format.acodec : '',
    })
  }
  const subtitles = []
  const groups = { ...(info.subtitles || {}), ...(info.automatic_captions ? {} : {}) }
  for (const [lang, tracks] of Object.entries(info.subtitles || {})) {
    if (!Array.isArray(tracks) || tracks.length === 0) continue
    subtitles.push({ lang, ext: tracks[0].ext || '' })
  }
  void groups
  return {
    title: info.title || info.id || 'Untitled',
    id: info.id || '',
    extractor: info.extractor_key || info.extractor || '',
    duration: Number.isFinite(info.duration) ? info.duration : null,
    webpageUrl: info.webpage_url || info.original_url || '',
    formats,
    subtitles,
  }
}

export async function listFormats(url) {
  const target = assertHttpUrl(url)
  const { stdout } = await runCapture([
    ...baseArgs(),
    '--no-warnings',
    '--socket-timeout', '30',
    '-J',
    '--',
    target,
  ])
  return summarize(parseInfo(stdout))
}

function downloadArgs(spec, id) {
  const args = [
    ...baseArgs(),
    '--newline',
    '--progress',
    '--restrict-filenames',
    '--no-mtime',
    '--retries', '3',
    '--fragment-retries', '3',
    '--socket-timeout', '30',
    '-o', `${id}.%(ext)s`,
    '--paths', `home:${downloadsDir()}`,
    '--paths', `temp:${tmpDir()}`,
    '--progress-template', 'download:PROG %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print', 'before_dl:TITLE %(title)s',
    '--print', 'before_dl:DURATION %(duration)s',
    '--print', 'after_move:FILE %(filepath)s',
  ]
  if (spec.limitRate) args.push('--limit-rate', String(spec.limitRate))
  if (spec.mode === 'audio') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', assertBitrate(spec.bitrate))
  } else if (spec.formatId) {
    args.push('-f', spec.formatId)
  }
  if (spec.subtitles) args.push('--write-subs', '--write-auto-subs', '--sub-langs', 'en.*,en', '--convert-subs', 'vtt')
  args.push('--', spec.url)
  return args
}

export function normalizeSpec(input) {
  const url = assertHttpUrl(input.url)
  const mode = input.mode === 'audio' ? 'audio' : 'video'
  if (input.mode != null && input.mode !== 'audio' && input.mode !== 'video') {
    throw new AppError('bad_mode', 'Mode must be video or audio.')
  }
  const formatId = mode === 'audio' ? '' : assertFormatId(input.formatId)
  const section = assertSection(input.start ?? input.startSeconds, input.end ?? input.endSeconds)
  const bitrate = assertBitrate(input.bitrate || loadSettings().mp3Bitrate)
  const limitRate = input.limitRate ? String(input.limitRate) : ''
  if (limitRate && !/^\d+[KMG]?$/.test(limitRate)) throw new AppError('bad_rate', 'The rate limit is not valid.')
  return {
    url,
    mode,
    formatId,
    section,
    bitrate,
    limitRate,
    subtitles: input.subtitles === true,
    titleHint: typeof input.title === 'string' ? input.title.slice(0, 300) : '',
  }
}

function killGroup(child) {
  if (!child.pid) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    try { child.kill('SIGTERM') } catch { /* already gone */ }
  }
  const timer = setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
  }, 2000)
  timer.unref?.()
}

function cutSection(file, section, id) {
  const bin = tools()
  const dest = path.join(downloadsDir(), `${id}-clip.mp4`)
  return new Promise((resolve, reject) => {
    const child = spawn(bin.ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', section.start,
      '-to', section.end,
      '-i', file,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-movflags', '+faststart',
      dest,
    ], { env: toolEnv(), stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    child.stderr.on('data', (chunk) => {
      err += chunk
    })
    child.on('error', (error) => reject(new AppError('clip', error.message)))
    child.on('exit', (code) => {
      if (code === 0 && existsSync(dest) && statSync(dest).size > 0) {
        rmSync(file, { force: true })
        resolve(dest)
        return
      }
      rmSync(dest, { force: true })
      reject(new AppError('clip', err.trim() || `ffmpeg exited ${code}`))
    })
  })
}

async function probe(file) {
  const bin = tools()
  if (!existsSync(bin.ffprobe)) return { duration: null, codec: '' }
  try {
    const text = await new Promise((resolve, reject) => {
      const child = spawn(bin.ffprobe, [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_name,codec_type',
        '-of', 'json',
        file,
      ], { env: toolEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.on('error', reject)
      child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error('ffprobe failed'))))
    })
    const info = JSON.parse(text)
    const duration = Number(info.format?.duration)
    const streams = Array.isArray(info.streams) ? info.streams : []
    const audio = streams.find((stream) => stream.codec_type === 'audio')
    const video = streams.find((stream) => stream.codec_type === 'video')
    return {
      duration: Number.isFinite(duration) ? duration : null,
      codec: (audio && audio.codec_name) || (video && video.codec_name) || '',
    }
  } catch {
    return { duration: null, codec: '' }
  }
}

function remember(item) {
  const items = loadHistory().filter((entry) => entry.id !== item.id)
  items.unshift(item)
  saveHistory(items.slice(0, 500))
  return item
}

export function historyItem(id) {
  return loadHistory().find((item) => item.id === id) || null
}

export function mediaFile(id) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new AppError('bad_id', 'Unknown download.')
  const item = historyItem(id)
  if (!item) throw new AppError('not_found', 'That download is not in the history.')
  if (item.missing || !item.filename) throw new AppError('missing', 'This file is no longer in the download directory.')
  const file = path.join(downloadsDir(), item.filename)
  if (!inside(downloadsDir(), file) || !existsSync(file)) {
    throw new AppError('missing', 'This file is no longer in the download directory.')
  }
  return { item, file }
}

export function contentType(file) {
  const ext = path.extname(file).toLowerCase()
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.mp4': 'video/mp4',
    '.m4a': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.vtt': 'text/vtt; charset=utf-8',
    '.srt': 'text/plain; charset=utf-8',
  }
  return types[ext] || 'application/octet-stream'
}

export function startDownload(input, hooks = {}) {
  const spec = normalizeSpec(input)
  const id = randomUUID()
  const bin = tools()
  const child = spawn(bin.python, downloadArgs(spec, id), {
    env: toolEnv(),
    cwd: downloadsDir(),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  let stdoutRest = ''
  let stderr = ''
  let title = spec.titleHint
  let printedDuration = null
  const files = []
  let settled = false
  function handleLine(line) {
    const trimmed = line.trim()
    if (!trimmed) return
    const progress = parseProgress(trimmed)
    if (progress) {
      hooks.onProgress?.(progress)
      return
    }
    if (trimmed.startsWith('TITLE ')) title = trimmed.slice(6).trim() || title
    else if (trimmed.startsWith('DURATION ')) {
      const value = Number(trimmed.slice(9).trim())
      if (Number.isFinite(value)) printedDuration = value
    } else if (trimmed.startsWith('FILE ')) files.push(resolveDownloaded(trimmed.slice(5).trim()))
  }
  function takeLines(chunk, rest) {
    const text = rest + chunk.toString('utf8')
    const lines = text.split(/\r?\n/)
    return { lines: lines.slice(0, -1), rest: lines.at(-1) || '' }
  }
  const done = new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      const split = takeLines(chunk, stdoutRest)
      stdoutRest = split.rest
      for (const line of split.lines) handleLine(line)
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 64_000) stderr = stderr.slice(-32_000)
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      reject(new AppError('spawn', error.message))
    })
    child.on('exit', (code, signal) => {
      if (stdoutRest) handleLine(stdoutRest)
      if (settled) return
      settled = true
      if (signal || code !== 0) {
        const tail = stderr.trim().split('\n').slice(-12).join('\n')
        const cancelled = signal === 'SIGTERM' || signal === 'SIGKILL'
        reject(new AppError(cancelled ? 'cancelled' : 'ytdlp', tail || `yt-dlp exited ${code ?? signal}`))
        return
      }
      finish().then(resolve, reject)
    })
  })

  async function finish() {
    const existing = files.filter((file) => file && existsSync(file) && inside(downloadsDir(), file))
    let chosen = existing.at(-1) || ''
    if (spec.mode === 'audio') {
      const mp3 = existing.filter((file) => file.toLowerCase().endsWith('.mp3')).at(-1)
      if (mp3) chosen = mp3
    }
    if (!chosen) throw new AppError('no_file', 'yt-dlp finished without a file in the download directory.')
    if (spec.section) chosen = await cutSection(chosen, spec.section, id)
    const probed = await probe(chosen)
    const item = remember({
      id,
      url: spec.url,
      title: title || path.basename(chosen),
      filename: path.basename(chosen),
      bytes: statSync(chosen).size,
      duration: probed.duration ?? printedDuration,
      codec: probed.codec,
      mode: spec.mode,
      formatId: spec.formatId,
      section: spec.section,
      bitrate: spec.mode === 'audio' ? spec.bitrate : '',
      createdAt: new Date().toISOString(),
      missing: false,
    })
    return item
  }

  return {
    id,
    cancel() {
      if (!settled) killGroup(child)
    },
    done,
  }
}

export function removePartial(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return
  for (const dir of [downloadsDir(), tmpDir()]) {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(id)) rmSync(path.join(dir, name), { force: true })
    }
  }
}

export function addToQueue(urls, mode) {
  const list = Array.isArray(urls) ? urls : [urls]
  if (list.length < 1 || list.length > 20) throw new AppError('bad_queue', 'Add between 1 and 20 URLs.')
  const chosen = mode === 'audio' ? 'audio' : 'video'
  if (mode != null && mode !== 'audio' && mode !== 'video') throw new AppError('bad_mode', 'Mode must be video or audio.')
  const items = loadQueue()
  const added = []
  for (const value of list) {
    const url = assertHttpUrl(value)
    const item = { id: randomUUID(), url, mode: chosen, state: 'pending', error: '', historyId: '', addedAt: new Date().toISOString() }
    items.push(item)
    added.push(item)
  }
  saveQueue(items)
  return added
}

export function updateQueueItem(id, patch) {
  const items = loadQueue()
  const item = items.find((entry) => entry.id === id)
  if (!item) return null
  Object.assign(item, patch)
  saveQueue(items)
  return item
}

export function removeQueueItem(id) {
  const items = loadQueue()
  const next = items.filter((entry) => entry.id !== id || entry.state === 'running')
  if (next.length === items.length) return false
  saveQueue(next)
  return true
}

export function createReadStreamAt(file, options) {
  return createReadStream(file, options)
}

export function fileSize(file) {
  return statSync(file).size
}

export function runtimeInfo() {
  const bin = tools()
  let version = ''
  try {
    version = JSON.parse(readFileSync(path.join(bin.root, 'runtime/python/share/doc/yt-dlp/UPSTREAM.json'), 'utf8')).tag || ''
  } catch {
    version = ''
  }
  return {
    ytdlp: version,
    python: existsSync(bin.python),
    ffmpeg: existsSync(bin.ffmpeg) && existsSync(bin.ffprobe),
    deno: existsSync(bin.deno),
    fixtureDir: bin.fixtureDir,
  }
}
