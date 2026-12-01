import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const FULLSCREEN_ELEMENT_KEYS = [
  'fullscreenElement',
  'webkitFullscreenElement',
  'mozFullScreenElement',
  'msFullscreenElement'
]

const REQUEST_FULLSCREEN_METHODS = [
  'requestFullscreen',
  'webkitRequestFullscreen',
  'mozRequestFullScreen',
  'msRequestFullscreen'
]

const EXIT_FULLSCREEN_METHODS = [
  'exitFullscreen',
  'webkitExitFullscreen',
  'mozCancelFullScreen',
  'msExitFullscreen'
]

const FULLSCREEN_CHANGE_EVENTS = [
  'fullscreenchange',
  'webkitfullscreenchange',
  'mozfullscreenchange',
  'MSFullscreenChange'
]

const domFullscreen = ref(false)
const displayModeFullscreen = ref(false)
const boardFallbackFullscreen = ref(false)

let listenerRefCount = 0
let displayMediaQuery = null

const hasDomFullscreen = () => {
  if (typeof document === 'undefined') return false
  return FULLSCREEN_ELEMENT_KEYS.some((key) => Boolean(document[key]))
}

const hasDisplayModeFullscreen = () => {
  if (typeof window === 'undefined') return false
  if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: fullscreen)').matches) {
    return true
  }
  const screenWidth = Number(window.screen?.width || 0)
  const screenHeight = Number(window.screen?.height || 0)
  return (
    screenWidth > 0 &&
    screenHeight > 0 &&
    Math.abs(window.innerWidth - screenWidth) <= 2 &&
    Math.abs(window.innerHeight - screenHeight) <= 2
  )
}

export const syncOverviewFullscreenState = () => {
  domFullscreen.value = hasDomFullscreen()
  displayModeFullscreen.value = hasDisplayModeFullscreen()
}

const handleDisplayMediaChange = () => {
  syncOverviewFullscreenState()
}

const attachListeners = () => {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  if (listenerRefCount === 0) {
    for (const eventName of FULLSCREEN_CHANGE_EVENTS) {
      document.addEventListener(eventName, syncOverviewFullscreenState)
    }
    window.addEventListener('resize', syncOverviewFullscreenState, { passive: true })
    if (typeof window.matchMedia === 'function') {
      displayMediaQuery = window.matchMedia('(display-mode: fullscreen)')
      if (typeof displayMediaQuery.addEventListener === 'function') {
        displayMediaQuery.addEventListener('change', handleDisplayMediaChange)
      } else if (typeof displayMediaQuery.addListener === 'function') {
        displayMediaQuery.addListener(handleDisplayMediaChange)
      }
    }
    syncOverviewFullscreenState()
  }
  listenerRefCount += 1
}

const detachListeners = () => {
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  listenerRefCount = Math.max(0, listenerRefCount - 1)
  if (listenerRefCount === 0) {
    for (const eventName of FULLSCREEN_CHANGE_EVENTS) {
      document.removeEventListener(eventName, syncOverviewFullscreenState)
    }
    window.removeEventListener('resize', syncOverviewFullscreenState)
    if (displayMediaQuery) {
      if (typeof displayMediaQuery.removeEventListener === 'function') {
        displayMediaQuery.removeEventListener('change', handleDisplayMediaChange)
      } else if (typeof displayMediaQuery.removeListener === 'function') {
        displayMediaQuery.removeListener(handleDisplayMediaChange)
      }
      displayMediaQuery = null
    }
  }
}

export const isOverviewFullscreen = computed(
  () => domFullscreen.value || displayModeFullscreen.value || boardFallbackFullscreen.value
)

export const enterOverviewFullscreen = async () => {
  if (typeof document === 'undefined') return
  const target = document.documentElement
  const methodName = target && REQUEST_FULLSCREEN_METHODS.find((name) => typeof target[name] === 'function')
  if (methodName) {
    try {
      await target[methodName]()
      syncOverviewFullscreenState()
      return
    } catch {
      // Fallback to in-page fullscreen board mode if browser blocks fullscreen API.
    }
  }
  boardFallbackFullscreen.value = true
}

export const exitOverviewFullscreen = async () => {
  boardFallbackFullscreen.value = false
  if (typeof document !== 'undefined' && hasDomFullscreen()) {
    const methodName = EXIT_FULLSCREEN_METHODS.find((name) => typeof document[name] === 'function')
    if (methodName) {
      try {
        await document[methodName]()
      } catch {
        // Ignore exit error and resync state below.
      }
    }
  }
  syncOverviewFullscreenState()
  return {
    nativeDisplayFullscreen: displayModeFullscreen.value && !domFullscreen.value
  }
}

export const toggleOverviewFullscreen = async () => {
  if (isOverviewFullscreen.value) {
    return exitOverviewFullscreen()
  }
  await enterOverviewFullscreen()
  return { nativeDisplayFullscreen: false }
}

export const resetOverviewFallbackFullscreen = () => {
  boardFallbackFullscreen.value = false
}

export function useOverviewFullscreen() {
  onMounted(attachListeners)
  onBeforeUnmount(detachListeners)

  return {
    isOverviewFullscreen,
    enterOverviewFullscreen,
    exitOverviewFullscreen,
    toggleOverviewFullscreen,
    resetOverviewFallbackFullscreen
  }
}
