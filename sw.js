const CACHE = 'harmoni-v2'

// Skip Firebase/Google API requests — those have their own caching
const SKIP = ['gstatic.com', 'googleapis.com', 'firebaseio.com', 'firebase']

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return
  if (SKIP.some(s => e.request.url.includes(s))) return

  const url = e.request.url
  // CSS only — cache-first (safe, changes rarely)
  const isCSS = url.endsWith('.css')

  if (isCSS) {
    e.respondWith(
      caches.open(CACHE).then(async cache => {
        const cached = await cache.match(e.request)
        if (cached) return cached
        const res = await fetch(e.request)
        if (res && res.ok) cache.put(e.request, res.clone())
        return res
      })
    )
  } else {
    // Network-first for HTML + JS: always fresh, fallback to cache if offline
    e.respondWith(
      fetch(e.request).then(res => {
        if (res && res.ok) {
          const clone = res.clone()  // clone sync sebelum res dikonsumsi browser
          caches.open(CACHE).then(c => c.put(e.request, clone))
        }
        return res
      }).catch(() => caches.match(e.request))
    )
  }
})

// ── Notifikasi push chat customer (FCM, pesan data) ──
self.addEventListener('push', e => {
  let d = {}
  try { const j = e.data ? e.data.json() : {}; d = j.data || j } catch { d = { body: e.data ? e.data.text() : '' } }
  const judul = d.title || 'Harmoni Custom Order'
  e.waitUntil(self.registration.showNotification(judul, {
    body: d.body || 'Ada pesan baru', tag: d.tag || undefined, renotify: !!d.tag,
    icon: '/custom-order-harmoni/img/icon-192.png', badge: '/custom-order-harmoni/img/icon-192.png',
    data: { url: d.url || '/custom-order-harmoni/dashboard.html' }, requireInteraction: false,
  }))
})
self.addEventListener('notificationclick', e => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || '/custom-order-harmoni/dashboard.html'
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if (c.url === url && 'focus' in c) return c.focus() }
    for (const c of list) { if (c.url.includes('/custom-order-harmoni/') && 'navigate' in c) return c.focus().then(() => c.navigate(url)) }
    return self.clients.openWindow(url)
  }))
})
