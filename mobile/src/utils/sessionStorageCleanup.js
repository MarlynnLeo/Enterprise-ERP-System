/** Clear one session namespace without allowing browser storage failures to block logout. */
export function clearSessionStorageNamespace(sessionKey, pendingPrefix) {
  try {
    const storage = globalThis.sessionStorage
    const keys = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (key === sessionKey || key?.startsWith(pendingPrefix)) keys.push(key)
    }
    for (const key of keys) {
      try {
        storage.removeItem(key)
      } catch {
        /* Continue revoking the remaining records. */
      }
    }
  } catch {
    // In-memory session revocation is independent of browser storage access.
  }
}
