// The demo recorder's job server (recorder/record.cjs does the work). The same contract as the renderer's
// (shared/render.ts), reachable only through the Worker's Durable Object binding:
//   POST   /jobs              body: RecordPayload → 202 {status:"running"} | 200 {status} (already known) | 429 busy
//   GET    /jobs/:id          → {status:"running"|"completed"|"failed", duration?, error?, files?, meta?}
//   GET    /jobs/:id/file/0   → the recording (video/mp4)
//   DELETE /jobs/:id          → forgets the job (stops it if running)
// One job runs at a time. A machine that has opened a customer's page is not used again: once its job is forgotten
// the server exits, the container stops, and the next job starts on a fresh one.
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { record, inspect, rehearse, stop, RecordError, MAX_SECONDS } = require('./record.cjs')

const PORT = Number(process.env.PORT) || 8080
// A job can carry the logo of its title cards.
const MAX_BODY = 3 * 1024 * 1024
const ID = /^[a-f0-9-]{36}$/
/** Finished files wait this long for the Worker. */
const KEEP_MS = 30 * 60 * 1000
const jobs = new Map()
/**
 * Who this machine works for, once it has opened a page: the job, or the `session` its job named. Writing a demo is
 * two jobs on one site (a look at it, then a rehearsal of the steps written): they name one session and share the
 * machine. Nobody else's job is taken afterwards.
 */
let owner = null
/** A machine kept for a session's next job does not wait for it for ever. */
let idle = null
const SESSION_IDLE_MS = 4 * 60 * 1000

const log = (...a) => console.log(new Date().toISOString(), ...a)
const send = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
const view = (job) => ({
  status: job.status,
  ...(job.status === 'completed' && job.operation === 'record' && { duration: job.result.duration, files: 1, meta: { width: job.result.width, height: job.result.height, late: job.result.late, lateScene: job.result.lateScene } }),
  // A look at the site answers with its pages' outlines, a rehearsal with the steps that failed.
  ...(job.status === 'completed' && job.operation !== 'record' && { files: 0, meta: job.result }),
  ...(job.status === 'failed' && { error: job.code, meta: job.meta }),
})
const busy = () => [...jobs.values()].some((j) => j.status === 'running')

function start(id, payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'))
  const job = { id, operation: payload.operation, status: 'running', dir, children: new Set(), started: Date.now() }
  jobs.set(id, job)
  owner = typeof payload.session === 'string' && ID.test(payload.session) ? payload.session : id
  clearTimeout(idle)
  // Never longer than the recording itself plus loading, the edit and a margin.
  const deadline = setTimeout(() => job.fail?.(new RecordError('DEMO_TIMEOUT')), (Math.min(MAX_SECONDS, Number(payload.seconds) || MAX_SECONDS) + 240) * 1000)
  const work = payload.operation === 'inspect' ? inspect(job, payload) : payload.operation === 'rehearse' ? rehearse(job, payload) : record(job, payload, dir)
  work.then(
    (result) => { job.status = 'completed'; job.result = result; log(payload.operation, id, 'done', payload.operation === 'record' ? `late ${result.late} ms` : '') },
    (e) => {
      job.status = 'failed'
      job.code = e instanceof RecordError ? e.code : 'DEMO_FAILED'
      job.meta = e instanceof RecordError ? e.meta : {}
      // What went wrong goes to the logs by its kind only: nothing a page said is ever written down.
      if (!job.cancelled) log(payload.operation, id, 'failed', job.code, JSON.stringify(job.meta), e instanceof RecordError ? '' : e?.name || '')
    },
  ).finally(() => {
    clearTimeout(deadline)
    // A failed job has no file to wait for.
    setTimeout(() => forget(id), job.status === 'completed' ? KEEP_MS : 2 * 60 * 1000).unref()
  })
}
function forget(id, keep = false) {
  const job = jobs.get(id)
  if (!job) return
  job.cancelled = true
  if (job.status === 'running') { job.fail?.(new RecordError('DEMO_CANCELLED')); stop(job) }
  jobs.delete(id)
  fs.rm(job.dir, { recursive: true, force: true }, () => {})
  // A fresh machine for the next customer's page; a session's machine waits a little for its next job.
  if (owner && !jobs.size) {
    if (keep) { clearTimeout(idle); idle = setTimeout(() => process.exit(0), SESSION_IDLE_MS) }
    else setTimeout(() => process.exit(0), 300)
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://recorder')
  const parts = url.pathname.split('/').filter(Boolean)
  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true })
  // A session that has no more jobs lets its machine go at once.
  if (req.method === 'DELETE' && url.pathname === '/session') { if (owner && !busy()) setTimeout(() => process.exit(0), 300); return send(res, 200, {}) }
  if (parts[0] !== 'jobs') return send(res, 404, {})
  if (req.method === 'POST' && parts.length === 1) {
    const chunks = []
    let size = 0
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { send(res, 413, {}); req.destroy() } else chunks.push(c) })
    req.on('end', () => {
      if (res.writableEnded) return
      let payload
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return send(res, 400, {}) }
      if (typeof payload?.id !== 'string' || !ID.test(payload.id) || !['record', 'inspect', 'rehearse'].includes(payload.operation)) return send(res, 400, {})
      const known = jobs.get(payload.id)
      if (known) return send(res, 200, view(known))
      // One recording per machine: a machine that already ran one is on its way out.
      if (busy() || (owner && payload.session !== owner)) return send(res, 429, {})
      start(payload.id, payload)
      return send(res, 202, { status: 'running' })
    })
    return
  }
  const job = ID.test(parts[1] || '') ? jobs.get(parts[1]) : null
  if (!job) return send(res, 404, {})
  if (req.method === 'GET' && parts.length === 2) return send(res, 200, view(job))
  if (req.method === 'GET' && parts[2] === 'file' && parts[3] === '0' && job.status === 'completed' && job.result.file) {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(job.result.file).size })
    return fs.createReadStream(job.result.file).pipe(res)
  }
  if (req.method === 'DELETE' && parts.length === 2) { forget(job.id, url.searchParams.get('keep') === '1'); return send(res, 200, {}) }
  return send(res, 404, {})
})
server.listen(PORT, () => log(`recorder listening on ${PORT}`))
process.on('SIGTERM', () => { for (const job of jobs.values()) stop(job); process.exit(0) })
