// Download the pinned runtimes acdev copies next to the backend.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmodSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtime = path.join(root, 'runtime')
const cache = path.join(runtime, 'cache')
const pythonDir = path.join(runtime, 'python')
const ffmpegDir = path.join(runtime, 'ffmpeg')
const denoDir = path.join(runtime, 'deno')
const fixtureDir = path.join(runtime, 'fixture')
const stampPath = path.join(runtime, '.prepare-stamp')
const meta = JSON.parse(readFileSync(path.join(root, 'UPSTREAM.json'), 'utf8'))

const PYTHON_URL =
  'https://github.com/astral-sh/python-build-standalone/releases/download/20261201/cpython-3.13.18%2B20261201-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz'
const PYTHON_SHA256 = '6b9a3ca15bd1a14613d89ad374d7bd2e020e7a5ac7df2ad0159fd10d8605a182'
const FFMPEG_URL =
  'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-05-12-43/ffmpeg-n8.1.4-3-gdda796fddf-linux64-gpl-shared-8.1.tar.xz'
const FFMPEG_SHA256 = 'a01d098bb7885a75fe01afa596abe5c000cfb904cd9194955a1346f8cc0544b0'
const DENO_URL = 'https://github.com/denoland/deno/releases/download/v2.9.8/deno-x86_64-unknown-linux-gnu.zip'
const DENO_SHA256 = 'e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609'

function log(message) {
  process.stdout.write(`[prepare] ${message}\n`)
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}`))
    })
  })
}

function capture(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    let out = ''
    let err = ''
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (chunk) => {
      out += chunk
    })
    child.stderr.on('data', (chunk) => {
      err += chunk
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve(out.trim())
      else reject(new Error(`${command} exited ${code}: ${err.trim() || out.trim()}`))
    })
  })
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function fileSha(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

async function download(url, dest, expected) {
  mkdirSync(path.dirname(dest), { recursive: true })
  if (existsSync(dest) && (await sha256(dest)) === expected) {
    log(`cached ${path.basename(dest)}`)
    return
  }
  log(`downloading ${url}`)
  await run('curl', ['-fL', '--retry', '5', '--retry-delay', '2', '-o', dest, url])
  const digest = await sha256(dest)
  if (digest !== expected) {
    rmSync(dest, { force: true })
    throw new Error(`${path.basename(dest)} sha256 ${digest} != ${expected}`)
  }
}

function stampValue() {
  return [
    meta.commit,
    meta.sourceSha256,
    PYTHON_SHA256,
    FFMPEG_SHA256,
    DENO_SHA256,
    fileSha(path.join(root, 'python/requirements.txt')),
    fileSha(path.join(root, 'fixtures/page.html')),
    fileSha(path.join(root, 'fixtures/page2.html')),
    fileSha(path.join(root, 'fixtures/clip.en.vtt')),
  ].join('\n')
}

function pythonBin() {
  return path.join(pythonDir, 'bin/python3')
}

async function ensurePython() {
  if (existsSync(pythonBin())) return
  const tarball = path.join(cache, 'cpython.tar.gz')
  await download(PYTHON_URL, tarball, PYTHON_SHA256)
  rmSync(pythonDir, { recursive: true, force: true })
  mkdirSync(runtime, { recursive: true })
  log('extracting CPython 3.13.18')
  await run('tar', ['-xzf', tarball, '-C', runtime])
  if (!existsSync(pythonBin())) throw new Error(`python missing at ${pythonBin()}`)
}

async function ensureYtDlp() {
  const py = pythonBin()
  const depsStamp = path.join(pythonDir, '.deps-stamp')
  const depsHash = fileSha(path.join(root, 'python/requirements.txt')) + '\n' + meta.sourceSha256
  const version = await capture(py, ['-m', 'yt_dlp', '--version']).catch(() => '')
  if (version === meta.tag && existsSync(depsStamp) && readFileSync(depsStamp, 'utf8') === depsHash) {
    log(`yt-dlp ${version} already installed`)
    return
  }
  const tarball = path.join(cache, 'yt-dlp.tar.gz')
  await download(meta.source, tarball, meta.sourceSha256)
  const src = path.join(cache, 'yt-dlp-src')
  rmSync(src, { recursive: true, force: true })
  mkdirSync(src, { recursive: true })
  log(`extracting yt-dlp ${meta.tag}`)
  await run('tar', ['-xzf', tarball, '-C', src])
  const project = path.join(src, 'yt-dlp')
  if (!existsSync(path.join(project, 'pyproject.toml'))) throw new Error('yt-dlp source has no pyproject.toml')
  log('installing pinned Python dependencies')
  await run(py, ['-m', 'pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '-r', path.join(root, 'python/requirements.txt')])
  log('installing yt-dlp from the release tarball')
  await run(py, ['-m', 'pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--no-deps', project])
  const installed = await capture(py, ['-m', 'yt_dlp', '--version'])
  if (installed !== meta.tag) throw new Error(`yt-dlp version ${installed} != ${meta.tag}`)
  const license = path.join(project, 'LICENSE')
  const doc = path.join(pythonDir, 'share/doc/yt-dlp')
  mkdirSync(doc, { recursive: true })
  if (existsSync(license)) cpSync(license, path.join(doc, 'LICENSE'))
  writeFileSync(path.join(doc, 'UPSTREAM.json'), JSON.stringify(meta, null, 2) + '\n')
  rmSync(src, { recursive: true, force: true })
  writeFileSync(depsStamp, depsHash)
  for (const dir of walkDirs(pythonDir)) {
    if (path.basename(dir) === '__pycache__') rmSync(dir, { recursive: true, force: true })
  }
}

function walkDirs(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) {
      out.push(full)
      walkDirs(full, out)
    }
  }
  return out
}

async function ensureFfmpeg() {
  const ffmpeg = path.join(ffmpegDir, 'bin/ffmpeg')
  const ffprobe = path.join(ffmpegDir, 'bin/ffprobe')
  if (existsSync(ffmpeg) && existsSync(ffprobe)) {
    try {
      await capture(ffmpeg, ['-version'])
      return
    } catch (error) {
      log(`ffmpeg is present but did not start (${error.message}); extracting again`)
      rmSync(ffmpegDir, { recursive: true, force: true })
    }
  }
  const tarball = path.join(cache, 'ffmpeg.tar.xz')
  await download(FFMPEG_URL, tarball, FFMPEG_SHA256)
  const unpacked = path.join(cache, 'ffmpeg-unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  log('extracting ffmpeg 8.1')
  await run('tar', ['-xJf', tarball, '-C', unpacked])
  const extracted = readdirSync(unpacked).map((name) => path.join(unpacked, name)).find((full) => statSync(full).isDirectory())
  if (!extracted) throw new Error('ffmpeg tarball had no directory')
  rmSync(ffmpegDir, { recursive: true, force: true })
  mkdirSync(path.join(ffmpegDir, 'bin'), { recursive: true })
  for (const name of ['ffmpeg', 'ffprobe']) {
    const dest = path.join(ffmpegDir, 'bin', name)
    await run('cp', ['-a', path.join(extracted, 'bin', name), dest])
    chmodSync(dest, 0o755)
  }
  await run('cp', ['-a', path.join(extracted, 'lib'), path.join(ffmpegDir, 'lib')])
  const license = path.join(extracted, 'LICENSE.txt')
  if (existsSync(license)) cpSync(license, path.join(ffmpegDir, 'LICENSE.txt'))
  rmSync(unpacked, { recursive: true, force: true })
  const version = await capture(ffmpeg, ['-version'])
  if (!version.includes('ffmpeg version')) throw new Error(`ffmpeg did not start: ${version}`)
  log(version.split('\n')[0])
}

async function ensureDeno() {
  const bin = path.join(denoDir, 'deno')
  if (!existsSync(bin)) {
    const zip = path.join(cache, 'deno.zip')
    await download(DENO_URL, zip, DENO_SHA256)
    rmSync(denoDir, { recursive: true, force: true })
    mkdirSync(denoDir, { recursive: true })
    log('extracting deno 2.9.8')
    await run('python3', ['-m', 'zipfile', '-e', zip, denoDir])
    chmodSync(bin, 0o755)
  }
  const version = await capture(bin, ['--version'], { env: { ...process.env, DENO_DIR: path.join(cache, 'deno-home') } })
  if (!version.includes('2.9.8')) throw new Error(`unexpected deno version: ${version}`)
  writeFileSync(
    path.join(denoDir, 'SOURCE.txt'),
    'Deno 2.9.8 for x86_64-unknown-linux-gnu\nMIT license\nhttps://github.com/denoland/deno/blob/v2.9.8/LICENSE.md\n',
  )
}

async function ensureFixture() {
  const clip = path.join(fixtureDir, 'clip.mp4')
  const clip2 = path.join(fixtureDir, 'clip2.mp4')
  mkdirSync(fixtureDir, { recursive: true })
  for (const name of ['page.html', 'page2.html', 'clip.en.vtt']) {
    cpSync(path.join(root, 'fixtures', name), path.join(fixtureDir, name))
  }
  if (existsSync(clip) && existsSync(clip2) && statSync(clip).size > 1000 && statSync(clip2).size > 1000) return
  const ffmpeg = path.join(ffmpegDir, 'bin/ffmpeg')
  log('generating bundled test videos')
  await run(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=8',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '900k',
    '-c:a', 'aac', '-b:a', '128k', '-shortest', clip,
  ])
  await run(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '500k',
    '-c:a', 'aac', '-b:a', '96k', '-shortest', clip2,
  ])
}

const wanted = stampValue()
if (existsSync(stampPath) && readFileSync(stampPath, 'utf8') === wanted && existsSync(pythonBin())) {
  log('runtime is up to date')
} else {
  mkdirSync(cache, { recursive: true })
  await ensurePython()
  await ensureYtDlp()
  await ensureFfmpeg()
  await ensureDeno()
  await ensureFixture()
  writeFileSync(stampPath, wanted)
}
const version = await capture(pythonBin(), ['-m', 'yt_dlp', '--version'])
log(`ready (yt-dlp ${version})`)
