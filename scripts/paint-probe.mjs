/** Installed in the page by the live test. These observers forward every
 * draw to Chromium and retain the sources of the latest complete board frame.
 * They do not intercept any requests, decode operations or API responses. */
export function observePaint() {
  const ctx = CanvasRenderingContext2D.prototype
  const { drawImage, fillText } = ctx
  const qa = window.paintQA = { frames: 0, images: [], text: [] }
  qa.project = (x, y) => {
    const map = qa.catalog, board = document.getElementById('board'), rect = board.getBoundingClientRect()
    const point = qa.map.matrix.transformPoint({
      x: y * map.xMultiplier + map.xScalarToAdd,
      y: x * map.yMultiplier + map.yScalarToAdd,
    })
    return { x: point.x * rect.width / board.width, y: point.y * rect.height / board.height }
  }
  ctx.drawImage = function (source, ...args) {
    const result = drawImage.call(this, source, ...args)
    if (this.canvas.id === 'board') {
      if (source instanceof HTMLCanvasElement) {
        qa.frames++
        qa.text = []
        qa.images = []
        qa.marks = []
        qa.map = qa.layer?.canvas === source ? qa.layer : null
      } else if (source instanceof HTMLImageElement) {
        const [x, y, w, h] = args
        const rect = this.canvas.getBoundingClientRect()
        if (x < rect.width && y < rect.height && x + w > 0 && y + h > 0 && this.globalAlpha > 0) {
          qa.images.push(source)
          qa.marks.push({ x: x + w / 2, y: y + h / 2, width: w, alpha: this.globalAlpha, source })
        }
      }
    } else if (!this.canvas.id && source instanceof HTMLImageElement && args[2] === 1 && args[3] === 1) {
      qa.layer = { canvas: this.canvas, image: source, matrix: this.getTransform() }
    }
    return result
  }
  ctx.fillText = function (text, x, y, ...args) {
    const result = fillText.call(this, text, x, y, ...args)
    if (this.canvas.id === 'board') qa.text.push({ text, x, y, width: this.measureText(text).width })
    return result
  }
}

/** Verify the actual decoded pixels against freshly downloaded, locally cached
 * PNGs. No replay names, game asset identifiers or bitmaps leave the browser. */
export async function indexArtwork(cacheName, locale) {
  const qa = window.paintQA
  qa.catalog = null
  qa.minimapBytes = 0
  qa.item = false
  qa.credits = false
  qa.accountArt = false
  qa.seenOnCards = new Set()
  const cache = await caches.open(cacheName)
  const pixels = document.createElement('canvas')
  pixels.width = pixels.height = 32
  const paint = pixels.getContext('2d', { willReadFrequently: true })
  const signature = img => {
    paint.clearRect(0, 0, 32, 32)
    paint.drawImage(img, 0, 0, 32, 32)
    const bytes = paint.getImageData(0, 0, 32, 32).data
    if (!bytes.some((n, i) => i % 4 === 3 && n > 0)) throw Error('Fully transparent PNG')
    return img.naturalWidth + '/' + img.naturalHeight + '/' + bytes.join('.')
  }
  const art = new Map(), names = new Map()
  const label = (url, name) => {
    if (!url) return
    if (!names.has(url)) names.set(url, new Set())
    names.get(url).add(name)
  }
  const urls = (await cache.keys()).map(r => new URL(r.url))
  for (const url of urls.filter(u => u.searchParams.get('language') === locale)) {
    const { data } = await (await cache.match(url)).json()
    for (const entry of data) {
      if (url.pathname.endsWith('/equippables') && ['Spike', '스파이크'].includes(entry.displayName) &&
          (entry.displayIcon || entry.killStreamIcon)) qa.item = true
      if (url.pathname.endsWith('/currencies') && ['Creds', '크레드'].includes(entry.displayName) && entry.displayIcon) qa.credits = true
      label(entry.displayIcon, entry.displayName)
      label(entry.minimapPortrait, entry.displayName)
      label(entry.killStreamIcon, entry.displayName)
      label(entry.listViewIcon, entry.displayName)
      label(entry.role?.displayIcon, entry.role?.displayName)
      label(entry.passive?.displayIcon, entry.passive?.displayName)
      for (const a of entry.abilities ?? []) label(a.displayIcon, a.displayName)
      if (entry.displayName === document.getElementById('map-name').textContent && entry.callouts?.length) qa.catalog = entry
    }
  }
  for (const url of urls.filter(u => u.pathname.endsWith('.png'))) {
    const png = await (await cache.match(url)).blob()
    const img = new Image()
    img.src = URL.createObjectURL(png)
    await img.decode()
    URL.revokeObjectURL(img.src)
    const path = url.pathname
    if (path.endsWith('/minimapportrait.png')) {
      if (img.naturalWidth !== 64 || img.naturalHeight !== 64) throw Error('Unexpected minimap portrait dimensions')
      qa.minimapBytes += png.size
    }
    if (path.startsWith('/currencies/') && !qa.credits) qa.accountArt = true
    const kind = path.endsWith('/listviewicon.png') ? 'preview' : path.startsWith('/maps/') ? 'map' : path.startsWith('/gear/') ? 'gear' :
      path.startsWith('/currencies/') ? 'credits' :
      path.startsWith('/gamemodes/') || path.startsWith('/gamemodeequippables/') ? 'spike' : path.includes('/roles/') ? 'role' :
      path.includes('/abilities/ultimate/') ? 'ultimate' : path.includes('/abilities/') ? 'skill' :
      path.startsWith('/agents/') ? 'portrait' : path.endsWith('/killstreamicon.png') ? 'weapon' : 'weaponFallback'
    art.set(signature(img), { kind, names: names.get(url.href), miniature: path.endsWith('/minimapportrait.png') })
  }
  const decoded = new Map()
  qa.lookup = img => {
    if (!decoded.has(img.src)) decoded.set(img.src, art.get(signature(img)))
    return decoded.get(img.src)
  }
}

export async function inspectPaint() {
  const qa = window.paintQA, map = qa.catalog
  const images = [...document.images].filter(img => img.checkVisibility({ visibilityProperty: true }))
  const metrics = { visible: images.length, broken: 0, unverified: 0, untranslated: 0, overlaps: 0,
    miniatures: 0, map: 0, labels: 0, projected: 0, canvas: {}, roster: {}, feed: {}, log: {}, icons: {} }
  const count = (group, kind) => { group[kind] = (group[kind] ?? 0) + 1 }
  for (const img of images) {
    try { await img.decode() } catch { metrics.broken++; continue }
    if (!img.naturalWidth || !img.naturalHeight || !img.width || !img.height) { metrics.broken++; continue }
    const entry = qa.lookup(img)
    if (!entry) { metrics.unverified++; continue }
    if (entry.kind !== 'spike' && !entry.names?.has(img.alt)) metrics.untranslated++
    count(metrics.icons, entry.kind)
    if (img.closest('.player')) {
      const equipped = img.closest('.player-line') && (entry.kind === 'ultimate' || entry.kind === 'skill')
      count(metrics.roster, equipped ? 'heldSkill' : entry.kind)
      qa.seenOnCards.add(entry)
    }
    if (img.closest('.feed-item')) count(metrics.feed, entry.kind)
    if (img.closest('.log-row')) count(metrics.log, entry.kind)
  }
  for (const img of qa.images) {
    const { kind, miniature } = qa.lookup(img) ?? {}
    if (miniature) metrics.miniatures++
    if (!kind) metrics.unverified++
    else count(metrics.canvas, kind)
  }
  if (qa.map && map && qa.lookup(qa.map.image)?.kind === 'map') {
    metrics.map = qa.map.image.naturalWidth
    const labels = []
    for (const c of map.callouts) {
      const title = [c.superRegionName, c.regionName].filter(Boolean).join(' ')
      const expected = qa.project(c.location.x, c.location.y)
      for (const label of qa.text.filter(v => v.text === title && !labels.includes(v))) {
        const distance = Math.hypot(label.x - expected.x, label.y - expected.y)
        if (distance > 1 && (!['Site', '지점', '스파이크 지점'].includes(c.regionName) || distance > 92)) continue
        if (distance <= 1) metrics.projected++
        if (labels.some(l => Math.abs(l.y - label.y) < 15 && Math.abs(l.x - label.x) * 2 < l.width + label.width)) {
          metrics.overlaps++
        }
        labels.push(label)
      }
    }
    metrics.labels = labels.length
  }
  metrics.equipment = {}
  for (const entry of qa.seenOnCards) count(metrics.equipment, entry.kind)
  return metrics
}

export function layoutIssues() {
  const issues = new Set()
  const nodes = ['body', '.match', '.player', '.player-top strong', '.gun-name', '.vitals', '.feed-item > span',
    '#objective', '#map-name', '#filters', '.log-row', '.panel', '#tools', '.dock', 'footer',
    '#following', '.focus-info', '.focus-info > *', '#heat-count', '#spotlight', '#spotlight > span']
  for (const selector of nodes) {
    for (const el of document.querySelectorAll(selector)) {
      if (el.clientWidth && el.scrollWidth > el.clientWidth + 1) issues.add(selector)
    }
  }
  for (const el of document.querySelectorAll('.players, .player, #objective')) {
    if (el.scrollHeight > el.clientHeight + 1) issues.add('clipped ' + (el.id || el.classList[0]))
  }
  const rect = s => document.querySelector(s).getBoundingClientRect()
  const feed = rect('#feed')
  for (const item of document.querySelectorAll('.feed-item')) {
    const { top, bottom } = item.getBoundingClientRect()
    if ([feed.top, feed.bottom].some(y => top < y - 1 && bottom > y + 1)) issues.add('partially visible kill')
  }
  const score = rect('.scoreboard'), actions = rect('.actions')
  if (score.top < actions.bottom && actions.top < score.bottom &&
      (score.right > actions.left || score.left < rect('.identity').right)) issues.add('scoreboard overlap')
  if (actions.right > innerWidth || rect('.dock').right > innerWidth || rect('#board').right > innerWidth) {
    issues.add('off-screen controls')
  }
  return [...issues]
}

export function ghostPoint(id, position) {
  const q = window.paintQA, board = document.getElementById('board'), rect = board.getBoundingClientRect()
  const photo = document.querySelector('.player[data-player="' + id + '"] .portrait-image')?.src
  // Opponents can have the same agent portrait. Check the recorded death position too.
  const point = q.project(...position)
  const ghost = q.marks.find(m => m.source.src === photo && m.alpha < 0.8 && m.width >= 14 &&
    Math.hypot(m.x - point.x, m.y - point.y) < 1)
  if (!ghost || !q.text.some(m => m.text === '×' && Math.hypot(m.x - ghost.x, m.y - ghost.y) < 23)) return
  return [rect.left + ghost.x, rect.top + ghost.y]
}

export function badgeDetails() {
  const card = document.querySelector('.player.selected')
  const name = card?.querySelector('.player-top strong')?.textContent
  const agent = card?.querySelector('.agent')?.textContent
  const pill = document.getElementById('following')
  return !!card && !!name && !!agent && !pill.hidden && [name, agent.trim(), 'K/D/A'].every(s => pill.textContent.includes(s))
}
