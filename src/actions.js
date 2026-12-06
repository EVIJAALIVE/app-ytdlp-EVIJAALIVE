/// <reference types="@acde/api/app" />
import { actions } from 'acde:actions'

const handles = globalThis.__ytdlpActions || (globalThis.__ytdlpActions = new Set())

async function request(path, options = {}) {
  let response
  try {
    response = await fetch(path, {
      ...options,
      headers: { accept: 'application/json', ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
    })
  } catch (error) {
    return { error: { code: 'failed', message: error instanceof Error ? error.message : String(error) } }
  }
  let data = {}
  try {
    data = await response.json()
  } catch {
    data = {}
  }
  if (!response.ok) {
    return {
      error: {
        code: typeof data.error?.code === 'string' ? data.error.code : 'failed',
        message: typeof data.error?.message === 'string' ? data.error.message : `HTTP ${response.status}`,
      },
    }
  }
  return { ok: true, output: data }
}

function bad(message) {
  return { error: { code: 'bad_args', message } }
}

async function followJob(jobId, call) {
  const started = Date.now()
  while (!call.signal.aborted) {
    const job = await request(`/api/jobs/${jobId}`)
    if (job.error) return job
    const state = job.output
    if (typeof state.percent === 'number') call.progress(state.percent / 100, state.text || '')
    if (state.state === 'done') return { ok: true, output: state.result || { id: jobId } }
    if (state.state === 'error' || state.state === 'cancelled') {
      return { error: { code: state.state === 'cancelled' ? 'cancelled' : 'failed', message: state.error || state.text || 'Download failed.' } }
    }
    if (Date.now() - started > 60 * 60 * 1000) return { error: { code: 'timeout', message: 'The download ran for more than an hour.' } }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  await request(`/api/jobs/${jobId}/cancel`, { method: 'POST', body: '{}' })
  return { error: { code: 'cancelled', message: 'Cancelled.' } }
}

function once(name, handler) {
  if (handles.has(name)) return
  handles.add(name)
  actions.handle(name, handler)
}

once('list_formats', async (args) => {
  if (typeof args.url !== 'string' || !args.url) return bad('url 必须是非空字符串')
  return request('/api/formats', { method: 'POST', body: JSON.stringify({ url: args.url }) })
})

once('download_video', async (args, call) => {
  if (typeof args.url !== 'string' || !args.url) return bad('url 必须是非空字符串')
  const started = await request('/api/download', {
    method: 'POST',
    body: JSON.stringify({
      url: args.url,
      mode: 'video',
      formatId: args.formatId,
      start: args.startSeconds,
      end: args.endSeconds,
    }),
  })
  if (started.error) return started
  call.progress(0, 'Starting')
  return followJob(started.output.jobId, call)
})

once('download_audio', async (args, call) => {
  if (typeof args.url !== 'string' || !args.url) return bad('url 必须是非空字符串')
  const started = await request('/api/download', {
    method: 'POST',
    body: JSON.stringify({ url: args.url, mode: 'audio', bitrate: args.bitrate }),
  })
  if (started.error) return started
  call.progress(0, 'Starting')
  return followJob(started.output.jobId, call)
})

once('list_history', async () => request('/api/history'))

once('open_download', async (args) => {
  if (typeof args.id !== 'string' || !args.id) return bad('id 必须是历史记录里的 id')
  const api = globalThis.__ytdlp
  if (!api?.openHistory) return { error: { code: 'not_ready', message: '界面还没准备好。' } }
  return api.openHistory(args.id)
})

once('cancel_download', async (args) => {
  const id = typeof args.id === 'string' && args.id ? args.id : globalThis.__ytdlp?.activeJobId?.()
  if (!id) return bad('没有正在进行的下载。')
  return request(`/api/jobs/${id}/cancel`, { method: 'POST', body: '{}' })
})

once('add_to_queue', async (args) => {
  const urls = Array.isArray(args.urls) ? args.urls : (typeof args.url === 'string' ? [args.url] : [])
  if (!urls.length) return bad('需要 url 或 urls。')
  const mode = args.mode === 'audio' ? 'audio' : 'video'
  return request('/api/queue', { method: 'POST', body: JSON.stringify({ urls, mode }) })
})

once('list_queue', async () => request('/api/queue'))

once('start_queue', async (_args, call) => {
  const started = await request('/api/queue/start', { method: 'POST', body: '{}' })
  if (started.error) return started
  const began = Date.now()
  while (!call.signal.aborted) {
    const queue = await request('/api/queue')
    if (queue.error) return queue
    const items = queue.output.items || []
    const pending = items.filter((item) => item.state === 'pending' || item.state === 'running')
    const done = items.length - pending.length
    call.progress(items.length ? done / items.length : 1, pending.length ? `${pending.length} left` : 'Queue finished')
    if (!queue.output.running && pending.length === 0) return { ok: true, output: { items } }
    if (Date.now() - began > 2 * 60 * 60 * 1000) return { error: { code: 'timeout', message: '队列运行超过两小时。' } }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const id = globalThis.__ytdlp?.activeJobId?.()
  if (id) await request(`/api/jobs/${id}/cancel`, { method: 'POST', body: '{}' })
  return { error: { code: 'cancelled', message: 'Cancelled.' } }
})

once('set_mp3_bitrate', async (args) => {
  if (typeof args.bitrate !== 'string') return bad('bitrate 必须是 128K、192K 或 320K')
  const saved = await request('/api/settings', { method: 'PUT', body: JSON.stringify({ mp3Bitrate: args.bitrate }) })
  if (saved.ok && globalThis.__ytdlp?.applyBitrate) globalThis.__ytdlp.applyBitrate(saved.output.mp3Bitrate)
  return saved
})
