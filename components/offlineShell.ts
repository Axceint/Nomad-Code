/**
 * Registers the app-shell service worker (public/sw.js) so the editor opens with no network.
 * Call once the workspace has mounted: by then every chunk the editor needs has been loaded,
 * and the list sent to the worker covers them all.
 */
export function registerOfflineShell() {
  if (!('serviceWorker' in navigator)) return
  if (process.env.NODE_ENV !== 'production') {
    // Dev chunks change on every save; a worker left over from a production run would serve stale code.
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()))
    return
  }
  navigator.serviceWorker
    .register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      const urls = [
        location.pathname,
        ...performance
          .getEntriesByType('resource')
          .map((e) => e.name)
          .filter((u) => new URL(u).origin === location.origin),
      ]
      reg.active?.postMessage({ type: 'cache-urls', urls })
    })
    .catch(() => {
      // Best effort: without the worker the editor still works, it just can't cold-start offline.
    })
}
