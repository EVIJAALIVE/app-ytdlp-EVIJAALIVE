/// <reference types="@acde/api/app" />
import { t, translate } from './i18n.js'

translate()

const $ = (id) => document.getElementById(id)
const urlInput = $('url')
const formats = $('formats')
const title = $('media-title')
const meta = $('media-meta')
const status = $('status')
const error = $('error')
const progress = $('progress')
const progressFill = $('progress-fill')
const progressText = $('progress-text')
const video = $('player')
const audio = $('audio-player')
const history = $('history')
const queue = $('queue')
const bitrate = $('bitrate')
const cancel = $('cancel')

let fixtureUrl = ''
let seenJob = ''
let settledKey = ''
let applyingSettings = false

globalThis.__ytdlp = {
  openHistory,
  applyBitrate(value) {
    applyingSettings = true
    bitrate.value = value
    applyingSettings = false
  },
  activeJobId: () => seenJob || '',
}

function setStatus(text) {
  status.textContent = text || ''
}

function setError(text) {
  error.textContent = text || ''
}

async function api(path, options) {
  const response = await fetch(path, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = data.error?.message || t('failed')
    const failure = new Error(message)
    failure.code = data.error?.code || 'failed'
    throw failure
  }
  return data
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value <= 0) return ''
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return ''
  const total = Math.max(0, Math.round(Number(seconds)))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function selectedFormat() {
  const chosen = document.querySelector('input[name="format"]:checked')
  return chosen ? chosen.value : ''
}

function sectionValues() {
  const start = $('clip-start').value.trim()
  const end = $('clip-end').value.trim()
  if (!start && !end) return {}
  return { start, end }
}

function showProgress(percent, text) {
  progress.hidden = false
  const value = percent == null || !Number.isFinite(percent) ? 0 : Math.max(0, Math.min(100, percent))
  progress.setAttribute('aria-valuenow', String(Math.round(value)))
  progressFill.style.width = `${value}%`
  progressText.textContent = text || ''
}

function clearProgress() {
  progress.hidden = true
  progress.setAttribute('aria-valuenow', '0')
  progressFill.style.width = '0'
  progressText.textContent = ''
  cancel.disabled = true
}

async function refreshHistory() {
  const data = await api('/api/history')
  history.replaceChildren()
  if (!data.items.length) {
    const empty = document.createElement('li')
    empty.textContent = t('historyEmpty')
    history.append(empty)
    return
  }
  for (const item of data.items) {
    const row = document.createElement('li')
    const label = document.createElement('span')
    const bits = [item.title || item.filename, formatDuration(item.duration), formatBytes(item.bytes), item.codec].filter(Boolean)
    label.textContent = bits.join(' · ')
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = t('openItem', { title: item.title || item.filename })
    button.addEventListener('click', () => {
      openHistory(item.id).catch((reason) => setError(reason.message))
    })
    row.append(label, button)
    history.append(row)
  }
}

async function refreshQueue() {
  const data = await api('/api/queue')
  queue.replaceChildren()
  if (!data.items.length) {
    const empty = document.createElement('li')
    empty.textContent = t('queueEmpty')
    queue.append(empty)
    return
  }
  for (const item of data.items) {
    const row = document.createElement('li')
    const label = document.createElement('span')
    label.textContent = `${item.state} · ${item.mode} · ${item.url}`
    row.append(label)
    if (item.state === 'error' || item.state === 'interrupted') {
      const retry = document.createElement('button')
      retry.type = 'button'
      retry.textContent = t('retry')
      retry.addEventListener('click', async () => {
        await api(`/api/queue/${item.id}/retry`, { method: 'POST' })
        await refreshQueue()
      })
      row.append(retry)
    }
    if (item.state === 'pending' || item.state === 'error' || item.state === 'interrupted') {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = t('remove')
      button.addEventListener('click', async () => {
        await api(`/api/queue/${item.id}`, { method: 'DELETE' })
        await refreshQueue()
      })
      row.append(button)
    }
    queue.append(row)
  }
}

function renderFormats(info) {
  title.hidden = false
  title.textContent = info.title || ''
  meta.hidden = false
  const subs = (info.subtitles || []).map((track) => track.lang).filter(Boolean).join(', ')
  meta.textContent = [info.extractor, formatDuration(info.duration), subs && `subtitles ${subs}`, info.id].filter(Boolean).join(' · ')
  formats.replaceChildren()
  if (!info.formats?.length) {
    formats.textContent = t('noFormats')
    return
  }
  for (const format of info.formats) {
    const row = document.createElement('label')
    row.className = 'format'
    const input = document.createElement('input')
    input.type = 'radio'
    input.name = 'format'
    input.value = format.formatId
    const text = document.createElement('span')
    const kind = format.vcodec ? format.resolution || format.ext : t('audioOnly')
    text.textContent = [format.formatId, format.ext, kind, format.note, formatBytes(format.filesize), format.vcodec, format.acodec].filter(Boolean).join(' · ')
    row.append(input, text)
    formats.append(row)
  }
}

async function listFormats(event) {
  event?.preventDefault()
  setError('')
  const target = urlInput.value.trim()
  if (!target) {
    setError(t('needUrl'))
    return
  }
  setStatus(t('listing'))
  $('list').disabled = true
  try {
    const info = await api('/api/formats', { method: 'POST', body: JSON.stringify({ url: target }), headers: { 'content-type': 'application/json' } })
    renderFormats(info)
    setStatus(t('listed', { count: info.formats.length, title: info.title }))
  } catch (reason) {
    setStatus('')
    setError(reason.message)
  } finally {
    $('list').disabled = false
  }
}

async function beginDownload(extra) {
  setError('')
  const target = urlInput.value.trim()
  if (!target) {
    setError(t('needUrl'))
    return
  }
  setStatus(t('starting'))
  showProgress(0, t('starting'))
  cancel.disabled = false
  try {
    const job = await api('/api/download', {
      method: 'POST',
      body: JSON.stringify({ url: target, bitrate: bitrate.value, ...extra }),
      headers: { 'content-type': 'application/json' },
    })
    seenJob = job.jobId
  } catch (reason) {
    setStatus('')
    setError(reason.message)
    clearProgress()
  }
}

async function openHistory(id) {
  setError('')
  const item = await api(`/api/history/${id}`)
  if (item.missing) {
    setError(t('missing'))
    return { error: { code: 'missing', message: t('missing') } }
  }
  const media = `/api/history/${id}/media`
  const isAudio = item.mode === 'audio' || /\.mp3$/i.test(item.filename || '')
  const element = isAudio ? audio : video
  const other = isAudio ? video : audio
  other.pause()
  other.hidden = true
  other.removeAttribute('src')
  element.hidden = false
  element.src = media
  $('player-caption').textContent = item.title || item.filename
  try { await element.play() } catch { /* the controls stay usable if autoplay is blocked */ }
  setStatus(t('playing', { title: item.title || item.filename }))
  return { ok: true, output: { id: item.id, title: item.title, filename: item.filename, bytes: item.bytes, duration: item.duration } }
}

async function poll() {
  try {
    const data = await api('/api/active')
    const job = data.job
    if (!job) return
    if (job.state === 'running') {
      settledKey = ''
      seenJob = job.id
      cancel.disabled = false
      showProgress(job.percent, job.text || t('starting'))
      setStatus(job.text || t('starting'))
      return
    }
    const key = `${job.id}:${job.state}`
    if (settledKey === key) return
    settledKey = key
    seenJob = job.id
    clearProgress()
    if (job.state === 'done') {
      setStatus(t('finished', { title: job.result?.title || '' }))
      await refreshHistory()
    } else if (job.state === 'cancelled') setStatus(t('cancelled'))
    else if (job.state === 'error') setError(job.error || t('failed'))
    await refreshQueue()
  } catch {
    /* the next poll retries while the backend restarts */
  }
}

$('lookup').addEventListener('submit', listFormats)
$('download').addEventListener('click', () => beginDownload({ mode: 'video', formatId: selectedFormat() }))
$('download-audio').addEventListener('click', () => beginDownload({ mode: 'audio' }))
$('download-clip').addEventListener('click', () => {
  const section = sectionValues()
  if (!section.start || !section.end) {
    setError(t('needClip'))
    return
  }
  beginDownload({ mode: 'video', formatId: selectedFormat(), ...section })
})
$('cancel').addEventListener('click', async () => {
  if (!seenJob) return
  const id = seenJob.split(':')[0]
  try {
    await api(`/api/jobs/${id}/cancel`, { method: 'POST' })
  } catch (reason) {
    setError(reason.message)
  }
})
$('use-fixture').addEventListener('click', () => {
  if (!fixtureUrl) {
    setError(t('fixtureMissing'))
    return
  }
  urlInput.value = fixtureUrl
  urlInput.focus()
})
$('queue-add').addEventListener('click', async () => {
  const urls = $('queue-input').value.split(/\n+/).map((line) => line.trim()).filter(Boolean)
  if (!urls.length) {
    setError(t('needUrl'))
    return
  }
  try {
    await api('/api/queue', {
      method: 'POST',
      body: JSON.stringify({ urls, mode: $('queue-mode').value }),
      headers: { 'content-type': 'application/json' },
    })
    $('queue-input').value = ''
    setStatus(t('queued', { count: urls.length }))
    setError('')
    await refreshQueue()
  } catch (reason) {
    setError(reason.message)
  }
})
$('queue-start').addEventListener('click', async () => {
  try {
    await api('/api/queue/start', { method: 'POST' })
    setStatus(t('queueStarted'))
    setError('')
    await refreshQueue()
  } catch (reason) {
    setError(reason.message)
  }
})
bitrate.addEventListener('change', async () => {
  if (applyingSettings) return
  try {
    const saved = await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ mp3Bitrate: bitrate.value }),
      headers: { 'content-type': 'application/json' },
    })
    bitrate.value = saved.mp3Bitrate
    setStatus(t('bitrateSaved', { bitrate: saved.mp3Bitrate }))
  } catch (reason) {
    setError(reason.message)
  }
})

async function boot() {
  let health = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      health = await api('/api/health')
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  if (!health) {
    setError(t('backendDown'))
    return
  }
  fixtureUrl = health.fixtureUrl || ''
  $('fixture-line').textContent = fixtureUrl ? t('fixtureReady', { url: fixtureUrl }) : t('fixtureMissing')
  if (!$('use-fixture').disabled) $('use-fixture').disabled = !fixtureUrl
  $('version').textContent = t('versionLine', { version: health.ytdlp || '' })
  if (health.settings?.mp3Bitrate) {
    applyingSettings = true
    bitrate.value = health.settings.mp3Bitrate
    applyingSettings = false
  }
  await refreshHistory()
  await refreshQueue()
  setInterval(poll, 500)
  setInterval(() => { refreshQueue().catch(() => {}) }, 2000)
}

import('./actions.js').catch(() => {})
boot()
