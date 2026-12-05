// App-shell cache so the editor can be opened with no network at all.
// Project data never goes through here: it lives in IndexedDB and syncs over the WebSocket.

// shortcut: one cache for every build, so chunks from old deploys are never evicted; bump the name to reset it.
const CACHE = 'nomad-shell-v1'

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key)
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== self.location.origin) return
  // Every page is the same static shell and the project is in the query string, so pages are keyed by path.
  const key = req.mode === 'navigate' ? url.pathname : req
  event.respondWith(networkFirst(event, req, key))
})

// Network first, so an online user always gets the current build; the cache only answers when the network can't.
async function networkFirst(event, req, key) {
  try {
    const res = await fetch(req)
    if (res.status === 200) event.waitUntil(put(key, res.clone()))
    return res
  } catch (err) {
    const hit = await caches.match(key, { ignoreSearch: req.mode === 'navigate' })
    if (hit) return hit
    throw err
  }
}

async function put(key, res) {
  try {
    await (await caches.open(CACHE)).put(key, res)
  } catch {
    // A full or unavailable cache must never break the response itself.
  }
}

// On a first visit everything loads before this worker controls the page, so the page
// reports the same-origin URLs it loaded and they are cached here.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'cache-urls' || !Array.isArray(event.data.urls)) return
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      await Promise.all(
        event.data.urls.map(async (u) => {
          const url = new URL(u, self.location.origin)
          if (url.origin !== self.location.origin || (await cache.match(url.href))) return
          try {
            await cache.add(url.href)
          } catch {}
        }),
      )
    })(),
  )
})
