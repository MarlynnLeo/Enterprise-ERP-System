const CHUNK_RELOAD_KEY = 'mobile_chunk_reload_attempted_v3'

/** Both route and component errors share one automatic recovery attempt. */
export function reloadForStaleResources() {
  if (typeof window === 'undefined') return false
  try {
    if (sessionStorage.getItem(CHUNK_RELOAD_KEY)) return false
    sessionStorage.setItem(CHUNK_RELOAD_KEY, 'true')
    window.location.reload()
    return true
  } catch {
    // Without persistent state a reload can loop, so keep the manual retry UI.
    return false
  }
}
