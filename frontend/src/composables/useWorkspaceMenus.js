import { watch } from 'vue'

/** Reload menus when the authenticated principal or its permissions change. */
export function useWorkspaceMenus({ auth, permissionStore, loadMenus, onError }) {
  return watch(
    [
      () => auth.user?.id ?? auth.user?.username,
      () => auth.isAuthenticated,
      () => auth.permissionsLoaded,
      () => JSON.stringify([...(auth.permissions || [])].sort())
    ],
    async (_current, _previous, onCleanup) => {
      let cancelled = false
      onCleanup(() => { cancelled = true })

      // Old permissions must not remain visible while the replacement loads.
      permissionStore.setMenuTree([])
      if (!auth.isAuthenticated || !auth.permissionsLoaded) return

      try {
        const menus = await loadMenus()
        if (cancelled) return
        if (!Array.isArray(menus)) throw new Error('Invalid workspace menu response')
        permissionStore.setMenuTree(menus)
      } catch (error) {
        if (!cancelled) onError(error)
      }
    },
    { immediate: true }
  )
}
