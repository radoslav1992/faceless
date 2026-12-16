// Records a web app being used, for a product demo (shared/demo.ts): a real (headed) Chromium on a virtual screen,
// captured by FFmpeg, with every scene's steps started on the narration's clock. Ported from the lesson videos of
// Cell by Cell (a recorder that schedules actions against a voice), made general: the steps are data, never code.
//
// The page is the customer's, so it is treated as hostile: only public https hosts are loaded (every request is
// checked, and the address each answer came from), the page may only navigate within the site it was started on,
// downloads, pop-ups, permission prompts and service workers are off, and this container holds no secrets.
const { spawn, execFileSync } = require('node:child_process')
const dns = require('node:dns/promises')
const net = require('node:net')
const fs = require('node:fs')
const path = require('node:path')

const FPS = 30
/** Seconds captured before the narration's clock starts, so the first frame is a settled page. */
const PRE = 1.4
/** How long a step waits for what it points at. */
const STEP_TIMEOUT = 8000
const LOAD_TIMEOUT = 30000
/** How long a rehearsed step waits: the page is loaded, so what is not there in a moment is not there. */
const REHEARSAL_TIMEOUT = 6000
/** How many pages of a site are read before a demo of it is written: the first one and a few it links to. */
const LOOK_PAGES = 4
/** Pages a demo has no business on: they ask for an account, or are the small print. */
const NOT_TO_SHOW = /(log-?in|sign-?in|sign-?up|register|log-?out|account|auth|terms|privacy|legal|cookie|imprint|contact|blog|docs|careers|status)/i
/** How long a zoom takes to move in or out. */
const ZOOM_SECONDS = 0.7
const MAX_SECONDS = 185
const MAX_SCENES = 40
const MAX_STEPS = 12
/** The pictures a recording comes in: tall for Shorts, Reels and TikTok; wide for a regular video. */
const SIZES = [[1080, 1920], [1920, 1080]]
/** Local pages (http, private addresses) are recorded only in tests, never from a job's own word. */
const ALLOW_LOCAL = process.env.RECORDER_ALLOW_LOCAL === '1'
const DISPLAY = process.env.RECORDER_DISPLAY || ':99'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** A failure people are told about: a short code, and where it happened. */
class RecordError extends Error {
  constructor(code, meta = {}) { super(code); this.code = code; this.meta = meta }
}

// ---- What may be loaded

const privateV4 = (ip) => {
  const [a, b] = ip.split('.').map(Number)
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19)) || a >= 224
}
function privateAddress(ip) {
  if (net.isIPv4(ip)) return privateV4(ip)
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '')
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (mapped) return privateV4(mapped[1])
  return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff') || s.startsWith('::ffff:') || s.startsWith('64:ff9b')
}
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|example|onion|home\.arpa)$/
const resolved = new Map()
/** Whether a host is a public one: a DNS name (never an address) whose every address is public. */
async function publicHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (ALLOW_LOCAL) return true
  if (!host.includes('.') || net.isIP(host) || host.startsWith('[') || LOCAL_NAMES.test(host)) return false
  if (!resolved.has(host)) {
    resolved.set(host, dns.lookup(host, { all: true }).then((all) => all.length > 0 && all.every((a) => !privateAddress(a.address)), () => false))
  }
  return resolved.get(host)
}
/** Whether a URL may be loaded at all: https on the default port, to a public host, without credentials. */
async function allowedUrl(raw) {
  let u
  try { u = new URL(raw) } catch { return false }
  if (['data:', 'blob:', 'about:'].includes(u.protocol)) return true
  if (ALLOW_LOCAL && u.protocol === 'http:') return true
  if (!['https:', 'wss:'].includes(u.protocol) || u.port || u.username || u.password) return false
  return publicHost(u.hostname)
}
const site = (hostname) => hostname.toLowerCase().replace(/^www\./, '')
/** Whether a page of `hostname` belongs to the site the recording was started on (the same host, or under it). */
const sameSite = (hostname, start) => site(hostname) === site(start) || site(hostname).endsWith('.' + site(start))

// ---- The job, checked

const text = (v, max, min = 0) => {
  if (typeof v !== 'string' || v.length < min || v.length > max) throw new RecordError('DEMO_INVALID')
  return v
}
const number = (v, min, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new RecordError('DEMO_INVALID')
  return v
}
/** What a step points at: the words on a button, link, field or anywhere on the page (`text`), or a CSS selector. */
function target(v, required = true) {
  if (v === undefined || v === null) { if (required) throw new RecordError('DEMO_INVALID'); return null }
  if (typeof v !== 'object' || !['text', 'css'].includes(v.by)) throw new RecordError('DEMO_INVALID')
  return { by: v.by, value: text(v.value, 200, 1) }
}
function checkedStep(s) {
  if (!s || typeof s !== 'object') throw new RecordError('DEMO_INVALID')
  switch (s.do) {
    case 'goto': return { do: 'goto', url: text(s.url, 500, 1) }
    case 'click': return { do: 'click', target: target(s.target) }
    case 'type': return { do: 'type', target: target(s.target, false), text: text(s.text, 300, 1), enter: s.enter === true }
    case 'highlight': return { do: 'highlight', target: target(s.target), seconds: s.seconds === undefined ? 1.6 : number(s.seconds, 0.5, 10) }
    case 'zoom': return { do: 'zoom', target: target(s.target, false), scale: s.scale === undefined ? 1.6 : number(s.scale, 1.1, 3) }
    case 'scroll': return { do: 'scroll', target: target(s.target, false), y: s.y === undefined ? 0 : number(s.y, -20000, 20000) }
    case 'wait': return { do: 'wait', seconds: number(s.seconds, 0.1, 20) }
    default: throw new RecordError('DEMO_INVALID')
  }
}
/** A job's payload as the recorder will run it; anything out of bounds is refused before a browser starts. */
function checkedPlan(p) {
  if (!p || typeof p !== 'object') throw new RecordError('DEMO_INVALID')
  const size = SIZES.find(([w, h]) => w === p.width && h === p.height)
  if (!size) throw new RecordError('DEMO_INVALID')
  let url
  try { url = new URL(text(p.url, 500, 1)) } catch { throw new RecordError('DEMO_INVALID') }
  if (url.protocol !== 'https:' && !(ALLOW_LOCAL && url.protocol === 'http:')) throw new RecordError('DEMO_INVALID')
  const seconds = number(p.seconds, 2, MAX_SECONDS)
  if (!Array.isArray(p.scenes) || !p.scenes.length || p.scenes.length > MAX_SCENES) throw new RecordError('DEMO_INVALID')
  let last = 0
  const scenes = p.scenes.map((s) => {
    const at = number(s?.at, last, seconds)
    last = at
    if (!Array.isArray(s.steps) || s.steps.length > MAX_STEPS) throw new RecordError('DEMO_INVALID')
    return { at, steps: s.steps.map(checkedStep) }
  })
  // The page is `width / scale` CSS pixels across: 540 for a tall picture, which is a phone's layout.
  const scale = p.scale === undefined ? (size[0] < size[1] ? 2 : 1.5) : number(p.scale, 1, 3)
  return { url: url.href, width: size[0], height: size[1], scale, seconds, scenes, cards: checkedCards(p.cards, seconds) }
}
/**
 * A recording's title cards: one over its first seconds (until `until`) and one over its last (from `from`), each a
 * title and a line on the brand's colour under its logo (a picture sent with the job, never fetched here).
 */
function checkedCards(c, seconds) {
  if (c === undefined || c === null) return null
  if (typeof c !== 'object') throw new RecordError('DEMO_INVALID')
  const color = typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toLowerCase() : '#101418'
  if (c.logo !== undefined && c.logo !== null && !(typeof c.logo === 'string' && c.logo.length < 2800000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(c.logo))) throw new RecordError('DEMO_INVALID')
  const words = (v) => ({ title: text(v.title, 120, 1), line: v.line === undefined ? '' : text(v.line, 200) })
  const intro = c.intro ? { ...words(c.intro), until: number(c.intro.until, 1, seconds) } : null
  const outro = c.outro ? { ...words(c.outro), from: number(c.outro.from, intro ? intro.until : 0, Math.max(0, seconds - 0.5)) } : null
  return intro || outro ? { color, logo: c.logo || null, intro, outro } : null
}

// ---- The screen and the browser

function startScreen(job, width, height) {
  // Taller than the picture: the browser's own bars sit above the part that is captured.
  const x = spawn('Xvfb', [DISPLAY, '-screen', '0', `${width}x${height + 400}x24`, '-nocursor', '-nolisten', 'tcp'], { stdio: 'ignore' })
  job.children.add(x)
  x.on('exit', () => job.children.delete(x))
  return sleep(900)
}

/** What every page of the recording gets: a pointer the capture can see, a ring on clicks, boxes and the sync mark. */
function pageHelpers() {
  const make = () => {
    if (!document.documentElement || document.getElementById('__cursor')) return
    const c = document.createElement('div')
    c.id = '__cursor'
    c.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24"><path d="M5 3l14 8.5-6.2 1.3 3.6 6.6-2.6 1.4-3.6-6.7L5.6 19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    const at = window.__pointer || { x: -400, y: -400 }
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transform: `translate(${at.x - 5}px,${at.y - 3}px)`, filter: 'drop-shadow(0 1px 2px rgba(0,0,0,.35))', willChange: 'transform' })
    document.documentElement.appendChild(c)
    const ring = document.createElement('div')
    ring.id = '__click'
    Object.assign(ring.style, { position: 'fixed', left: '0', top: '0', width: '36px', height: '36px', marginLeft: '-18px', marginTop: '-18px', borderRadius: '50%', border: '3px solid #16a34a', zIndex: '2147483646', pointerEvents: 'none', opacity: '0' })
    document.documentElement.appendChild(ring)
    const style = document.createElement('style')
    style.textContent = '@keyframes __pulse{0%{opacity:0;transform:scale(1.12)}14%{opacity:1;transform:scale(1)}78%{opacity:1}100%{opacity:0}}'
    document.documentElement.appendChild(style)
  }
  window.addEventListener('mousemove', (e) => { const c = document.getElementById('__cursor'); if (c) c.style.transform = `translate(${e.clientX - 5}px,${e.clientY - 3}px)` }, true)
  window.addEventListener('mousedown', (e) => {
    const ring = document.getElementById('__click'); if (!ring) return
    ring.style.transition = 'none'; ring.style.transform = `translate(${e.clientX}px,${e.clientY}px) scale(.4)`; ring.style.opacity = '.9'
    requestAnimationFrame(() => { ring.style.transition = 'transform .45s ease-out, opacity .45s ease-out'; ring.style.transform = `translate(${e.clientX}px,${e.clientY}px) scale(1.3)`; ring.style.opacity = '0' })
  }, true)
  // A box around a part of the page (document coordinates, so it scrolls with the page), fading in and out.
  window.__box = (r, ms) => {
    const d = document.createElement('div')
    d.style.cssText = `position:absolute;left:${r.x + scrollX - 6}px;top:${r.y + scrollY - 6}px;width:${r.width + 12}px;height:${r.height + 12}px;border:3px solid #f59e0b;background:#f59e0b22;border-radius:8px;pointer-events:none;z-index:2147483640;box-shadow:0 0 0 5px #f59e0b33;animation:__pulse ${ms}ms ease both;box-sizing:border-box`
    document.documentElement.appendChild(d)
    setTimeout(() => d.remove(), ms + 50)
  }
  // The sync mark: a magenta square in the corner for a few frames, which says where the clock starts in the file.
  window.__mark = (on) => {
    document.getElementById('__mark')?.remove()
    if (!on) return
    const m = document.createElement('div'); m.id = '__mark'
    m.style.cssText = 'position:fixed;left:0;top:0;width:44px;height:44px;background:#f0f;z-index:2147483647'
    document.documentElement.appendChild(m)
  }
  make()
  document.addEventListener('DOMContentLoaded', make)
}

async function launch(job, plan) {
  const css = { w: plan.width / plan.scale, h: plan.height / plan.scale }
  // Asked for here, so the job's checks (and their tests) run without a browser installed.
  const { chromium } = require('playwright')
  const browser = await chromium.launch({
    headless: false,
    env: { ...process.env, DISPLAY },
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--window-position=0,0', `--window-size=${Math.round(css.w)},${Math.round(css.h) + 150}`, `--force-device-scale-factor=${plan.scale}`, '--hide-scrollbars', '--disable-infobars',
      '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--disable-session-crashed-bubble',
      // No connection is opened ahead of a request (a link under the pointer, a guessed next page): only checked requests reach the network.
      '--deny-permission-prompts', '--disable-notifications', '--disable-extensions', '--mute-audio', '--dns-prefetch-disable', '--disable-features=Translate,MediaRouter,OptimizationHints,NetworkPrediction,Prerender2,NoStatePrefetch'],
  })
  job.browser = browser
  const context = await browser.newContext({ viewport: null, reducedMotion: 'no-preference', acceptDownloads: false, serviceWorkers: 'block' })
  const start = new URL(plan.url).hostname
  // Every request is checked: public https hosts only, and the page itself stays on the site it was started on.
  await context.route('**/*', async (route) => {
    const request = route.request()
    try {
      const u = new URL(request.url())
      const top = request.isNavigationRequest() && request.frame() === page.mainFrame()
      if (!(await allowedUrl(u.href)) || (top && u.protocol.startsWith('http') && !sameSite(u.hostname, start))) {
        if (top) job.blocked = u.hostname
        return route.abort('blockedbyclient')
      }
      return route.continue()
    } catch { return route.abort('blockedbyclient').catch(() => {}) }
  })
  await context.routeWebSocket(/.*/, async (ws) => {
    if (await allowedUrl(ws.url())) ws.connectToServer()
    else ws.close()
  })
  await context.addInitScript(pageHelpers)
  const page = await context.newPage()
  // A new tab would take the screen from the page being recorded.
  context.on('page', (p) => { if (p !== page) p.close().catch(() => {}) })
  // The address an answer really came from: a name that resolved to a public address for us and a private one for the browser stops the job.
  page.on('response', (response) => {
    response.serverAddr().then((addr) => { if (addr && !ALLOW_LOCAL && privateAddress(addr.ipAddress)) job.fail?.(new RecordError('DEMO_BLOCKED')) }, () => {})
  })
  // The page must be exactly the asked size: shrink the window by whatever the browser's own bars take, and note where the page starts.
  const bars = await page.evaluate(() => ({ dpr: devicePixelRatio, inner: innerHeight, outer: outerHeight }))
  const top = Math.round((bars.outer - bars.inner) * bars.dpr)
  const cdp = await context.newCDPSession(page)
  const { windowId } = await cdp.send('Browser.getWindowForTarget')
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: Math.round(plan.width / bars.dpr), height: Math.round((plan.height + top) / bars.dpr) } })
  await sleep(500)
  return { page, top }
}

/** Captures the page's part of the screen to a file until stop() is called. */
async function capture(job, file, plan, top) {
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(FPS), '-video_size', `${plan.width}x${plan.height}`, '-i', `${DISPLAY}+0,${top}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', file], { stdio: ['pipe', 'ignore', 'ignore'] })
  job.children.add(ff)
  const exited = new Promise((res) => ff.on('exit', () => { job.children.delete(ff); res() }))
  // The file starts to grow some seconds after the first frame, so this moment says little about the file's own
  // clock: the mark flashed afterwards is what the edit goes by.
  for (let i = 0; i < 100; i++) { await sleep(100); if (fs.existsSync(file) && fs.statSync(file).size > 0) break }
  if (!fs.existsSync(file)) throw new RecordError('DEMO_FAILED')
  return { t0: Date.now(), stop: async () => { try { ff.stdin.write('q') } catch {} await Promise.race([exited, sleep(8000)]); ff.kill('SIGKILL') } }
}

// ---- The steps

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

function locate(page, t) {
  // The first one that can be seen: the same words are often in a closed menu too, earlier in the page.
  if (t.by === 'css') return page.locator(t.value).filter({ visible: true }).first()
  const name = t.value
  return page.getByRole('button', { name }).or(page.getByRole('link', { name })).or(page.getByRole('tab', { name })).or(page.getByRole('menuitem', { name }))
    .or(page.getByLabel(name)).or(page.getByPlaceholder(name)).or(page.getByText(name)).filter({ visible: true }).first()
}

/** Runs the scenes' steps on the narration's clock; returns the zooms asked for and how late the latest scene started. */
async function perform(job, page, plan, clock, rehearsal = false) {
  // A rehearsal (trying a written demo's steps before anyone sees them) goes through them quickly, waits less for
  // what a step points at, and notes the steps that fail instead of stopping at the first.
  const pace = rehearsal ? 0.1 : 1
  const failures = []
  // What would be heard, noted on the narration's clock as it happens: the edit puts a sound at each (soundTrack).
  const events = []
  const heard = (kind, after = 0) => { if (!rehearsal) events.push({ kind, t: clock.now() + after }) }
  let mouse = { x: plan.width / plan.scale / 2, y: plan.height / plan.scale / 2 }
  const zooms = []
  let late = 0, lateScene = -1
  const moveTo = async (x, y, ms = 550 * pace) => {
    const from = { ...mouse }
    const bend = Math.min(60, Math.hypot(x - from.x, y - from.y) * 0.12)
    const start = Date.now()
    // Driven by the clock, so the move takes the time it was given however long each step takes.
    for (;;) {
      const k = Math.min(1, (Date.now() - start) / ms), t = ease(k)
      await page.mouse.move(from.x + (x - from.x) * t, from.y + (y - from.y) * t - Math.sin(Math.PI * t) * bend)
      if (k >= 1) break
      await sleep(8)
    }
    mouse = { x, y }
    await page.evaluate((p) => { window.__pointer = p }, mouse).catch(() => {})
  }
  /** The element a step points at, in view, and its box in the page's CSS pixels. */
  const find = async (t) => {
    const loc = locate(page, t)
    await loc.waitFor({ state: 'visible', timeout: rehearsal ? REHEARSAL_TIMEOUT : STEP_TIMEOUT })
    const seen = await loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 60 && r.bottom <= innerHeight - 60 })
    if (!seen) {
      await loc.evaluate((el) => el.scrollIntoView({ behavior: 'smooth', block: 'center' }))
      // A long way takes the page longer: until it has come to rest, or a click would land where the thing was.
      let was = null
      for (let i = 0; i < 20; i++) {
        await sleep(i ? 130 : 400)
        const now = await loc.boundingBox()
        if (was && now && Math.abs(now.y - was.y) < 0.5 && Math.abs(now.x - was.x) < 0.5) break
        was = now
      }
    }
    const box = await loc.boundingBox()
    if (!box) throw new Error('not visible')
    return { loc, box }
  }
  const click = async (t) => {
    const { box } = await find(t)
    await moveTo(box.x + box.width / 2, box.y + box.height / 2)
    await sleep(120)
    heard('click')
    await page.mouse.down(); await sleep(70); await page.mouse.up()
    // Long enough for a page change the click starts to be asked for (and refused, when it leaves the site).
    await sleep(150)
    // A rehearsal hurries: it gives a page the click opens the time to arrive that the recording's own pace gives it.
    if (rehearsal) await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
  }
  const run = async (s) => {
    if (s.do === 'goto') {
      const to = new URL(s.url, page.url())
      if (!(await allowedUrl(to.href)) || !sameSite(to.hostname, new URL(plan.url).hostname)) throw new RecordError('DEMO_BLOCKED')
      await page.goto(to.href, { waitUntil: 'load', timeout: LOAD_TIMEOUT })
    } else if (s.do === 'click') {
      await click(s.target)
    } else if (s.do === 'type') {
      if (s.target) { await click(s.target); await sleep(150) }
      // About fifteen characters a second, and never more than four seconds for the whole of it.
      const gap = Math.min(65, 4000 / s.text.length) * pace
      for (const ch of s.text) { heard('key'); await page.keyboard.type(ch); await sleep(gap * (0.75 + Math.random() * 0.5)) }
      if (s.enter) { await sleep(200); heard('enter'); await page.keyboard.press('Enter'); await sleep(150) }
    } else if (s.do === 'highlight') {
      const { box } = await find(s.target)
      await page.evaluate(([r, ms]) => window.__box(r, ms), [box, Math.round(s.seconds * 1000)])
      heard('pop')
      await sleep(400 * pace)
    } else if (s.do === 'zoom') {
      if (s.target) {
        const { box } = await find(s.target)
        // The camera looks at its middle; of something wider or taller than the zoomed picture, at where it starts
        // (a row's words are at its left, a panel's at its top).
        // Never closer than shows the whole of it across (a heading as wide as the page is zoomed in on a little).
        const k = plan.scale, z = Math.max(1.2, Math.min(s.scale, (plan.width - 48) / Math.max(1, box.width * k)))
        const seenW = plan.width / z, seenH = plan.height / z
        zooms.push({
          t: clock.now(), z,
          cx: box.width * k > seenW ? box.x * k - 24 + seenW / 2 : (box.x + box.width / 2) * k,
          cy: box.height * k > seenH ? box.y * k - 24 + seenH / 2 : (box.y + box.height / 2) * k,
        })
      } else zooms.push({ t: clock.now(), z: 1 })
      // The whoosh lands as the camera arrives.
      heard('zoom', ZOOM_SECONDS * 0.6)
      await sleep(ZOOM_SECONDS * 1000 * pace)
    } else if (s.do === 'scroll') {
      if (s.target) await find(s.target)
      else { await page.evaluate((y) => window.scrollBy({ top: y, behavior: 'smooth' }), s.y); await sleep(700) }
    } else if (s.do === 'wait') {
      await sleep(s.seconds * 1000 * pace)
    }
  }
  // The step done last: a click that leaves the site is refused a moment after it, and is the step to name.
  let last = { scene: 0, step: 0 }
  const left = () => { if (job.blocked) throw new RecordError('DEMO_BLOCKED', last) }
  for (const [n, scene] of plan.scenes.entries()) {
    const behind = await clock.at(scene.at)
    // A scene that starts late is the one before it running over its words.
    if (behind > late) { late = behind; lateScene = Math.max(0, n - 1) }
    for (const [k, s] of scene.steps.entries()) {
      if (job.error) throw job.error
      // In a rehearsal, a step that left the site is noted and the page taken back to where the demo starts.
      if (rehearsal && job.blocked) {
        failures.push({ ...last, code: 'DEMO_BLOCKED' })
        job.blocked = null
        await page.goto(plan.url, { waitUntil: 'load', timeout: LOAD_TIMEOUT }).catch(() => {})
      }
      left()
      last = { scene: n, step: k }
      try { await run(s) } catch (e) {
        if (job.error) throw job.error
        if (rehearsal) { failures.push({ scene: n, step: k, code: e instanceof RecordError ? e.code : job.blocked ? 'DEMO_BLOCKED' : s.do === 'goto' ? 'DEMO_PAGE' : 'DEMO_STEP' }); continue }
        if (e instanceof RecordError) throw new RecordError(e.code, { scene: n, step: k })
        throw new RecordError(job.blocked ? 'DEMO_BLOCKED' : s.do === 'goto' ? 'DEMO_PAGE' : 'DEMO_STEP', { scene: n, step: k })
      }
    }
  }
  if (rehearsal) {
    if (job.blocked) failures.push({ ...last, code: 'DEMO_BLOCKED' })
    return { failures }
  }
  const behind = await clock.at(plan.seconds)
  left()
  if (behind > late) { late = behind; lateScene = plan.scenes.length - 1 }
  return { zooms, events, late: Math.round(late), lateScene }
}

// ---- The edit

/** Where the clock starts in the file: the first frame that shows the corner mark says when the mark was drawn. */
function clockStart(file, markAt) {
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-t', '14', '-i', file, '-vf', 'crop=8:8:10:10,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 })
  for (let i = 0; i < raw.length / 3; i++) {
    if (raw[i * 3] > 180 && raw[i * 3 + 1] < 90 && raw[i * 3 + 2] > 180) return i / FPS + PRE - markAt / 1000
  }
  throw new RecordError('DEMO_FAILED')
}

/**
 * The zooms as FFmpeg expressions for zoompan: the zoom and the point it looks at each move from one step's value to
 * the next over ZOOM_SECONDS, eased. Done in the edit, on the recording, so the page itself is never transformed
 * (a page's own fixed bars and pop-ups would break).
 */
function zoomFilter(zooms, plan) {
  if (!zooms.length) return ''
  const t = `(on/${FPS})`
  const ramp = (at) => { const u = `clip((${t}-${at.toFixed(3)})/${ZOOM_SECONDS},0,1)`; return `(${u}*${u}*(3-2*${u}))` }
  const series = (first, values) => values.reduce((expr, v, i) => {
    const d = v - (i ? values[i - 1] : first)
    return Math.abs(d) < 1e-6 ? expr : `${expr}${d < 0 ? '-' : '+'}${Math.abs(d).toFixed(3)}*${ramp(zooms[i].t)}`
  }, first.toFixed(3))
  // A zoom out keeps looking where the zoom before it looked.
  let cx = plan.width / 2, cy = plan.height / 2
  const xs = [], ys = []
  for (const z of zooms) { if (z.cx !== undefined) { cx = z.cx; cy = z.cy } xs.push(cx); ys.push(cy) }
  const zoom = series(1, zooms.map((z) => z.z))
  const x = `max(0,min(iw-iw/zoom,${series(xs[0], xs)}-iw/zoom/2))`, y = `max(0,min(ih-ih/zoom,${series(ys[0], ys)}-ih/zoom/2))`
  return `,zoompan=z='${zoom}':x='${x}':y='${y}':d=1:s=${plan.width}x${plan.height}:fps=${FPS}`
}

/** How long a title card takes to give way to the page, or to come over it. */
const CARD_FADE = 0.45
const escaped = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
/** Whether a colour is light enough for dark words on it. */
const light = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6 }
/** A title card as a page of our own: the logo, the title and a line, centred on the brand's colour. No script runs in it. */
function cardHtml(cards, card) {
  const ink = light(cards.color) ? '#111418' : '#ffffff', soft = light(cards.color) ? 'rgba(17,20,24,.72)' : 'rgba(255,255,255,.78)'
  const size = card.title.length > 60 ? 30 : card.title.length > 34 ? 36 : 44
  return `<!doctype html><meta charset="utf-8"><body style="margin:0;width:100vw;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;padding:0 44px;box-sizing:border-box;background:${cards.color};font-family:'Noto Sans',system-ui,sans-serif;text-align:center">`
    + (cards.logo ? `<img src="${cards.logo}" style="max-width:132px;max-height:132px;border-radius:22%;box-shadow:0 10px 30px rgba(0,0,0,.22)">` : '')
    + `<div style="font-size:${size}px;line-height:1.14;font-weight:800;letter-spacing:-.01em;color:${ink};overflow-wrap:anywhere">${escaped(card.title)}</div>`
    + (card.line ? `<div style="font-size:21px;line-height:1.35;font-weight:500;color:${soft};overflow-wrap:anywhere">${escaped(card.line)}</div>` : '')
}
/** Draws the plan's title cards as pictures of the recording's size (a browser of their own, nothing of the site's in it). */
async function drawCards(plan, dir) {
  const files = {}
  if (!plan.cards) return files
  const { chromium } = require('playwright')
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: plan.width / 2, height: plan.height / 2 }, deviceScaleFactor: 2, javaScriptEnabled: false })
    // The card is its own words and a picture that came with the job: it asks the network for nothing.
    await context.route('**/*', (route) => route.abort())
    const page = await context.newPage()
    for (const which of ['intro', 'outro']) {
      if (!plan.cards[which]) continue
      await page.setContent(cardHtml(plan.cards, plan.cards[which]), { waitUntil: 'load' })
      files[which] = path.join(dir, which + '.png')
      await page.screenshot({ path: files[which] })
    }
  } finally { await browser.close().catch(() => {}) }
  return files
}

const SOUNDS = path.join(__dirname, 'sounds')
const RATE = 48000
/**
 * The recording's own sound: a key for every character typed, a click, a pop when a box appears and a whoosh as the
 * camera moves, each at the moment it happens on the narration's clock (the sounds of the Cell by Cell lesson videos,
 * made with ElevenLabs). Written as a WAV of the recording's length; false when the sounds are not there.
 */
function soundTrack(events, seconds, file) {
  const loaded = {}
  const load = (name) => {
    if (loaded[name]) return loaded[name]
    const buf = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path.join(SOUNDS, name + '.mp3'), '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { maxBuffer: 1 << 26 })
    const a = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)).slice()
    let peak = 1e-6; for (const x of a) peak = Math.max(peak, Math.abs(x))
    for (let i = 0; i < a.length; i++) a[i] /= peak
    let onset = 0; while (onset < a.length && Math.abs(a[onset]) < 0.12) onset++
    // The loudest 50 ms: where a whoosh "lands".
    const win = RATE * 0.05; let best = 0, bestAt = 0, sum = 0
    for (let i = 0; i < a.length; i++) { sum += a[i] * a[i]; if (i >= win) sum -= a[i - win] * a[i - win]; if (sum > best) { best = sum; bestAt = i - win / 2 } }
    return (loaded[name] = { a, onset: onset / RATE, peakAt: bestAt / RATE })
  }
  try {
    const out = new Float32Array(Math.ceil(RATE * seconds))
    /** Puts a sound so that its onset, or its loudest point (`peak`), falls at `t`. */
    const put = (name, t, gain, maxDur, peak = false, fade = 0.03) => {
      const s = load(name)
      const from = peak ? 0 : Math.round(Math.max(0, s.onset - 0.006) * RATE), at = Math.round((peak ? t - s.peakAt : t) * RATE)
      const n = Math.min(s.a.length - from, Math.round(maxDur * RATE))
      for (let i = 0; i < n; i++) { const j = at + i; if (j >= 0 && j < out.length) out[j] += s.a[from + i] * gain * Math.min(1, (n - i) / (fade * RATE)) }
    }
    let k = 0, c = 0, p = 0
    for (const e of events) {
      if (e.kind === 'key') put('key' + (1 + (k++ % 4)), e.t, 0.35, 0.22)
      else if (e.kind === 'enter') put('key3', e.t, 0.75, 0.3)
      else if (e.kind === 'click') put('key' + (2 + (c++ % 2) * 2), e.t, 0.4, 0.18)
      else if (e.kind === 'pop') put('pop' + (1 + (p++ % 4)), e.t, 0.6, 0.5)
      else if (e.kind === 'zoom') put('whoosh4', e.t, 0.35, 3, true)
    }
    const pcm = Buffer.alloc(out.length * 2)
    for (let i = 0; i < out.length; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out[i] * 32767))), i * 2)
    const h = Buffer.alloc(44)
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
    fs.writeFileSync(file, Buffer.concat([h, pcm]))
    return true
  } catch { return false }
}

/** Records the plan into `dir/out.mp4`: exactly `seconds` long, its first frame the narration's first moment. */
async function record(job, payload, dir) {
  const plan = checkedPlan(payload)
  if (!(await allowedUrl(plan.url))) throw new RecordError('DEMO_BLOCKED')
  return guarded(job, async () => {
    const cards = await drawCards(plan, dir)
    const { page, top } = await open(job, plan)
    await sleep(800)
    const raw = path.join(dir, 'raw.mkv')
    const cap = await capture(job, raw, plan, top)
    await sleep(350)
    await page.evaluate(() => window.__mark(true))
    const markAt = Date.now() - cap.t0
    await sleep(260)
    await page.evaluate(() => window.__mark(false))
    const base = cap.t0 + PRE * 1000
    const clock = {
      now: () => (Date.now() - base) / 1000,
      /** Waits until the narration is `n` seconds in; answers how many milliseconds late that moment already is. */
      at: async (n) => { const d = base + n * 1000 - Date.now(); if (d > 0) await sleep(d); return Math.max(0, -d) },
    }
    const done = await perform(job, page, plan, clock)
    await sleep(600)
    await cap.stop()
    await job.browser.close().catch(() => {})
    const start = clockStart(raw, markAt)
    const out = path.join(dir, 'out.mp4')
    // A recording that ends a moment early holds its last frame, so the file is never shorter than the voice.
    // Its sounds as its own audio track (silence where nothing is done), which the render plays under the voice.
    // A whoosh as a title card gives way to the page, and as one comes over it.
    if (cards.intro) done.events.push({ kind: 'zoom', t: plan.cards.intro.until - CARD_FADE / 2 })
    if (cards.outro) done.events.push({ kind: 'zoom', t: plan.cards.outro.from + CARD_FADE / 2 })
    const sfx = path.join(dir, 'sfx.wav'), sounding = soundTrack(done.events, plan.seconds, sfx)
    // The title cards lie over the recording in the edit: the page is loaded and still under them.
    const inputs = ['-ss', start.toFixed(3), '-i', raw, ...(sounding ? ['-i', sfx] : [])]
    const still = (file) => { inputs.push('-loop', '1', '-framerate', String(FPS), '-t', plan.seconds.toFixed(3), '-i', file); return (inputs.filter((x) => x === '-i').length - 1) }
    const graph = [`[0:v]fps=${FPS},setpts=PTS-STARTPTS${zoomFilter(done.zooms, plan)},tpad=stop_mode=clone:stop_duration=3,format=yuv420p,setsar=1[v0]`]
    let last = 'v0'
    if (cards.intro) {
      const n = still(cards.intro), until = plan.cards.intro.until
      graph.push(`[${n}:v]format=rgba,fade=t=out:st=${Math.max(0, until - CARD_FADE).toFixed(3)}:d=${CARD_FADE}:alpha=1[ci]`, `[${last}][ci]overlay=0:0:enable='lt(t,${until.toFixed(3)})'[v1]`)
      last = 'v1'
    }
    if (cards.outro) {
      const n = still(cards.outro), from = plan.cards.outro.from
      graph.push(`[${n}:v]format=rgba,fade=t=in:st=${from.toFixed(3)}:d=${CARD_FADE}:alpha=1[co]`, `[${last}][co]overlay=0:0:enable='gte(t,${from.toFixed(3)})'[v2]`)
      last = 'v2'
    }
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', `[${last}]`, ...(sounding ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '160k'] : ['-an']),
      '-t', plan.seconds.toFixed(3), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', String(FPS), '-movflags', '+faststart', out], { stdio: 'ignore', timeout: 600000 })
    fs.rmSync(raw, { force: true })
    return { file: out, duration: plan.seconds, width: plan.width, height: plan.height, late: done.late, lateScene: done.lateScene, sounds: sounding ? done.events.length : 0 }
  })
}

/** Opens the plan's first page in the browser, as every job starts. */
async function open(job, plan) {
  await startScreen(job, plan.width, plan.height)
  const opened = await launch(job, plan)
  try {
    await opened.page.goto(plan.url, { waitUntil: 'load', timeout: LOAD_TIMEOUT })
  } catch { throw new RecordError(job.blocked ? 'DEMO_BLOCKED' : 'DEMO_PAGE', { scene: 0, step: -1 }) }
  await opened.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  return opened
}
/** Runs `work` until it ends or the job is failed from outside (a deadline, a private address), then cleans up. */
async function guarded(job, work) {
  const failed = new Promise((_, reject) => { job.fail = (e) => { job.error ||= e; reject(e) } })
  failed.catch(() => {})
  try { return await Promise.race([work(), failed]) } finally { stop(job) }
}

/**
 * What a page shows, as a person would list it: its title, headings, the buttons and links by their words, the
 * fields by their labels, and the start of its text. Only what is visible. Read in the page, so it is the page's own
 * account of itself: data for the writer, never instructions.
 */
function pageOutline() {
  const seen = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
  }
  const words = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max)
  const once = (list, key) => { const had = new Set(); return list.filter((x) => { const k = key(x).toLowerCase(); if (!k || had.has(k)) return false; had.add(k); return true }) }
  const all = (sel) => [...document.querySelectorAll(sel)].filter(seen)
  const headings = once(all('h1,h2,h3').map((h) => words(h.innerText, 120)), (x) => x).slice(0, 14)
  const buttons = once(all('button,[role=button],[role=tab],input[type=submit],input[type=button],summary')
    .map((b) => ({ text: words(b.innerText || b.value || b.getAttribute('aria-label'), 60) })), (x) => x.text).slice(0, 24)
  const links = once(all('a[href]').map((a) => {
    let to = ''
    try { const u = new URL(a.href); if (u.host === location.host && /^https?:$/.test(u.protocol)) to = u.pathname + u.search } catch {}
    return { text: words(a.innerText || a.getAttribute('aria-label'), 60), to }
  }), (x) => x.text).slice(0, 30)
  const fields = once(all('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select')
    .map((f) => ({
      label: words(f.getAttribute('aria-label') || (f.labels && f.labels[0] && f.labels[0].innerText) || f.getAttribute('placeholder') || '', 60),
      kind: f.tagName === 'SELECT' ? 'list' : f.type === 'password' ? 'password' : f.type === 'email' ? 'email' : 'text',
    })), (x) => x.label).slice(0, 12)
  return { path: location.pathname + location.search, title: words(document.title, 120), headings, buttons, links, fields, text: words(document.body ? document.body.innerText : '', 900) }
}
/** What a site says of its own look: its name, its colour and where its icons are. Read in the page. */
function siteBrand() {
  const meta = (n) => { const m = document.querySelector(`meta[name="${n}"],meta[property="${n}"]`); return m ? String(m.content || '').trim().slice(0, 80) : '' }
  const hex = (css) => {
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(css || '')
    if (/^#[0-9a-f]{6}$/i.test(css || '')) return css.toLowerCase()
    return m && (m[4] === undefined || Number(m[4]) > 0.5) ? '#' + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('') : ''
  }
  const icons = [...document.querySelectorAll('link[rel~="apple-touch-icon"],link[rel~="apple-touch-icon-precomposed"],link[rel~="icon"]')]
    .map((l) => ({ href: l.href, apple: /apple/i.test(l.rel), size: parseInt(String((l.sizes && l.sizes.value) || '').split('x')[0], 10) || 0 }))
    .sort((a, b) => Number(b.apple) - Number(a.apple) || b.size - a.size).map((i) => i.href).slice(0, 4)
  return {
    name: meta('og:site_name') || meta('application-name') || meta('apple-mobile-web-app-title'),
    color: hex(meta('theme-color')) || hex(getComputedStyle(document.body).backgroundColor) || hex(getComputedStyle(document.documentElement).backgroundColor) || '#ffffff',
    icons,
  }
}
/**
 * The site's own icon as a small PNG (base64), or null: the first of its icons that is a public https picture of a
 * sensible size, drawn by the browser into a picture of ours (whatever it was: PNG, ICO, SVG), so nothing of the
 * site's file itself is passed on.
 */
async function siteLogo(page, icons, start) {
  for (const href of [...icons, new URL('/apple-touch-icon.png', start).href]) {
    try {
      if (!/^https?:/.test(href) || !(await allowedUrl(href))) continue
      const r = await page.context().request.get(href, { timeout: 8000, maxRedirects: 0 })
      const type = String(r.headers()['content-type'] || '').split(';')[0].trim()
      if (!r.ok() || !/^image\/(png|jpeg|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type)) continue
      const body = await r.body()
      if (body.length < 100 || body.length > 1500000) continue
      await page.goto('about:blank')
      await page.setContent(`<body style="margin:0;background:transparent"><img id="i" style="display:block;width:128px;height:128px;object-fit:contain" src="data:${type};base64,${body.toString('base64')}">`)
      const drawn = await page.locator('#i').evaluate((img) => img.decode().then(() => img.naturalWidth >= 32, () => false))
      if (!drawn) continue
      return (await page.locator('#i').screenshot({ omitBackground: true, type: 'png' })).toString('base64')
    } catch { /* the next one */ }
  }
  return null
}
/**
 * Looks at a site before a demo of it is written: the outline of its first page and of a few pages that page links
 * to on the same site (never a sign-in page or the small print). Nothing is clicked or typed.
 */
async function inspect(job, payload) {
  const plan = checkedPlan({ ...payload, seconds: 10, scenes: [{ at: 0, steps: [] }] })
  if (!(await allowedUrl(plan.url))) throw new RecordError('DEMO_BLOCKED')
  return guarded(job, async () => {
    const { page } = await open(job, plan)
    await sleep(500)
    const first = await page.evaluate(pageOutline)
    const brand = await page.evaluate(siteBrand).catch(() => null)
    const pages = [first], start = new URL(plan.url)
    const more = [...new Set(first.links.map((l) => l.to).filter((to) => to && to !== first.path && to.split('?')[0] !== start.pathname && !NOT_TO_SHOW.test(to)))].slice(0, LOOK_PAGES - 1)
    for (const to of more) {
      if (job.error) throw job.error
      try {
        await page.goto(new URL(to, plan.url).href, { waitUntil: 'load', timeout: 15000 })
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {})
        // A page that sent the browser elsewhere (to sign in) is not that page.
        if (!job.blocked) pages.push(await page.evaluate(pageOutline))
      } catch { /* a page that does not open is left out */ }
      job.blocked = null
    }
    return { pages, brand: brand ? { name: brand.name, color: brand.color, logo: await siteLogo(page, brand.icons, plan.url) } : null }
  })
}
/**
 * Tries a written demo's steps on the site, quickly and without recording: which of them fail (nothing found, a page
 * that does not open, a click that leaves the site). The steps are done for real, as the recording will do them again.
 */
async function rehearse(job, payload) {
  const plan = checkedPlan(payload)
  if (!(await allowedUrl(plan.url))) throw new RecordError('DEMO_BLOCKED')
  return guarded(job, async () => {
    const { page } = await open(job, plan)
    await sleep(300)
    return perform(job, page, plan, { now: () => 0, at: async () => 0 }, true)
  })
}

/** Ends everything a job started: the browser, the capture and the screen. */
function stop(job) {
  job.browser?.close().catch(() => {})
  for (const child of job.children) { try { child.kill('SIGKILL') } catch {} }
  job.children.clear()
}

module.exports = { soundTrack, checkedCards, cardHtml, record, inspect, rehearse, pageOutline, stop, checkedPlan, allowedUrl, privateAddress, sameSite, zoomFilter, RecordError, MAX_SECONDS }
