import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

vi.mock('vant', () => ({ showToast: vi.fn() }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}
const successfulResponse = (config) => ({
  config,
  status: 200,
  statusText: 'OK',
  headers: {},
  data: { success: true, data: { ok: true } }
})

describe('mobile API session cleanup when browser storage is unavailable', () => {
  let api, axios, auth, resetCsrfToken, setActivePinia
  let restoreStorage

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules()
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/login')
    const piniaModule = await import('pinia')
    setActivePinia = piniaModule.setActivePinia
    setActivePinia(piniaModule.createPinia())
    axios = (await import('axios')).default
    ;({ default: api, resetCsrfToken } = await import('@/api/client'))
    const { useAuthStore } = await import('@/stores/auth')
    auth = useAuthStore()
    auth.user = { id: 1, username: 'current-user' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    api.defaults.adapter = vi.fn(async (config) => successfulResponse(config))
    vi.spyOn(axios, 'get').mockResolvedValue({ data: { csrfToken: 'current-csrf' } })
  })

  afterEach(() => {
    restoreStorage?.()
    restoreStorage = undefined
    setActivePinia?.(undefined)
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function denyStorage(mode) {
    if (mode === 'delete') {
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new DOMException('Storage deletion denied', 'SecurityError')
      })
      return
    }
    const descriptors = ['sessionStorage', 'localStorage'].map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name)
    ])
    restoreStorage = () =>
      descriptors.forEach(([name, descriptor]) => {
        Object.defineProperty(globalThis, name, descriptor)
      })
    for (const [name] of descriptors) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          throw new DOMException('Storage access denied', 'SecurityError')
        }
      })
    }
  }

  test.each(['access', 'delete'])(
    'sends logout with its Cookie and CSRF options when storage %s fails',
    async (mode) => {
      denyStorage(mode)
      await expect(api.post('/auth/logout', {})).resolves.toMatchObject({ data: { ok: true } })
      expect(api.defaults.adapter).toHaveBeenCalledTimes(1)
      const config = api.defaults.adapter.mock.calls[0][0]
      expect(config.url).toBe('/auth/logout')
      expect(config.withCredentials).toBe(true)
      expect(config.headers.get('X-CSRF-Token')).toBe('current-csrf')
      expect(axios.get).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/\/api\/csrf-token$/),
        {
          timeout: expect.any(Number),
          withCredentials: true
        }
      )
    }
  )

  test.each([true, false])(
    'clears both browser storages after a 401 with an existing auth store: %s',
    async (existingStore) => {
      const { createPinia } = await import('pinia')
      const pinia = existingStore ? undefined : createPinia()
      if (pinia) setActivePinia(pinia)
      const keys = [
        [sessionStorage, 'token'],
        [sessionStorage, 'user'],
        [sessionStorage, 'isLoggedIn'],
        [sessionStorage, 'user_permissions'],
        [localStorage, 'user'],
        [localStorage, 'isLoggedIn'],
        [localStorage, 'refreshToken'],
        [localStorage, 'user_permissions']
      ]
      for (const [storage, key] of keys) storage.setItem(key, 'legacy-auth-state')
      api.defaults.adapter.mockImplementationOnce(async (config) => {
        throw new axios.AxiosError(
          'Login rejected',
          'ERR_BAD_REQUEST',
          config,
          {},
          {
            config,
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            data: {}
          }
        )
      })
      await expect(api.post('/auth/login', {})).rejects.toMatchObject({ response: { status: 401 } })
      for (const [storage, key] of keys) expect(storage.getItem(key)).toBeNull()
      if (existingStore) {
        expect(auth.isAuthenticated).toBe(false)
        expect(auth.permissionsLoaded).toBe(false)
        expect(auth.permissions).toEqual([])
      } else {
        expect(pinia.state.value).toEqual({})
      }
    }
  )

  test.each(['access', 'delete'])(
    'revokes in-memory authentication and cached CSRF after 401 despite storage %s failure',
    async (mode) => {
      await api.post('/warm-csrf', {})
      const generation = auth.getSessionGeneration()
      denyStorage(mode)
      let unauthorized
      api.defaults.adapter.mockImplementationOnce(async (config) => {
        unauthorized = new axios.AxiosError(
          'Login rejected',
          'ERR_BAD_REQUEST',
          config,
          {},
          {
            config,
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            data: { message: '登录已失效' }
          }
        )
        throw unauthorized
      })
      const request = api.post('/auth/login', {})
      await expect(request).rejects.toMatchObject({ response: { status: 401 } })
      expect(await request.catch((error) => error)).toBe(unauthorized)
      expect(auth.user).toBeNull()
      expect(auth.permissions).toEqual([])
      expect(auth.permissionsLoaded).toBe(false)
      expect(auth.isAuthenticated).toBe(false)
      expect(auth.getSessionGeneration()).toBeGreaterThan(generation)
      axios.get.mockResolvedValueOnce({ data: { csrfToken: 'fresh-csrf' } })
      await api.post('/verify-fresh-csrf', {})
      expect(axios.get).toHaveBeenCalledTimes(2)
      expect(api.defaults.adapter.mock.calls.at(-1)[0].headers.get('X-CSRF-Token')).toBe(
        'fresh-csrf'
      )
    }
  )

  test('does not revoke a new account for a delayed 401 from its former session', async () => {
    const oldResponse = deferred()
    api.defaults.adapter.mockReturnValueOnce(oldResponse.promise)
    const oldRequest = api.get('/auth/login')
    const cancelled = expect(oldRequest).rejects.toMatchObject({ code: 'ERR_CANCELED' })
    await flushPromises()
    const config = api.defaults.adapter.mock.calls[0][0]
    resetCsrfToken()
    auth.user = { id: 2, username: 'new-user' }
    auth.permissions = ['inventory:stock:view']
    const generation = auth.getSessionGeneration()
    oldResponse.reject(
      new axios.AxiosError(
        'Old login rejected',
        'ERR_BAD_REQUEST',
        config,
        {},
        {
          config,
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          data: {}
        }
      )
    )
    await cancelled
    expect(auth.user.id).toBe(2)
    expect(auth.permissions).toEqual(['inventory:stock:view'])
    expect(auth.getSessionGeneration()).toBe(generation)
  })

  test('does not create an auth store just to clear a failed request before the app session exists', async () => {
    const { createPinia } = await import('pinia')
    const pinia = createPinia()
    setActivePinia(pinia)
    denyStorage('access')
    api.defaults.adapter.mockImplementationOnce(async (config) => {
      throw new axios.AxiosError(
        'Login rejected',
        'ERR_BAD_REQUEST',
        config,
        {},
        {
          config,
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          data: {}
        }
      )
    })
    await expect(api.post('/auth/login', {})).rejects.toMatchObject({ response: { status: 401 } })
    expect(pinia.state.value).toEqual({})
  })
})
