import { defineStore } from 'pinia'
import { watch } from 'vue'
import { systemApi } from '@/api/modules/system'
import { useAuthStore } from '@/stores/auth'

const sessionOwner = (auth) => JSON.stringify([
  auth.userId ?? auth.user?.id ?? auth.username ?? 'authenticated',
  auth.getSessionGeneration?.() ?? 0
])

export const useDictionaryStore = defineStore('dictionary', {
  state: () => ({
    groups: {},
    isLoaded: false,
    isLoading: false,
    owner: null,
    requestGeneration: 0
  }),

  actions: {
    clearSession() {
      this.requestGeneration++
      this.groups = {}
      this.isLoaded = false
      this.isLoading = false
      this.owner = null
    },

    async fetchDictionary(force = false) {
      const auth = useAuthStore()
      if (!auth.isAuthenticated || !auth.profileLoaded) return
      const owner = sessionOwner(auth)
      if (this.owner !== owner) {
        this.clearSession()
        this.owner = owner
      }
      if (this.isLoading || (this.isLoaded && !force)) return
      const request = ++this.requestGeneration
      const isCurrent = () => request === this.requestGeneration && this.owner === owner &&
        auth.isAuthenticated && auth.profileLoaded && sessionOwner(auth) === owner
      this.isLoading = true
      try {
        const response = await systemApi.getBusinessTypeDictionary()
        if (!isCurrent()) return
        const items = Array.isArray(response.data) ? response.data : []
        const groups = {}
        for (const item of items) {
          if (!item.groupCode) continue
          if (!groups[item.groupCode]) groups[item.groupCode] = []
          groups[item.groupCode].push(item)
        }
        this.groups = groups
        this.isLoaded = true
      } catch (error) {
        if (isCurrent()) throw error
      } finally {
        if (isCurrent()) this.isLoading = false
      }
    },

    getItem(groupCode, code) {
      return (this.groups[groupCode] || []).find((item) => item.code === code)
    }
  }
})

export const watchAuthenticatedDictionary = (pinia) => {
  const auth = useAuthStore(pinia)
  const dictionary = useDictionaryStore(pinia)
  return watch(
    () => [auth.isAuthenticated && auth.profileLoaded, sessionOwner(auth)],
    ([authenticated]) => {
      if (!authenticated) dictionary.clearSession()
      if (authenticated) dictionary.fetchDictionary(true).catch(() => {})
    },
    { immediate: true, flush: 'sync' }
  )
}
