import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { useKeyboardScroll } from '@/composables/useKeyboardScroll'

let wrapper
let resize
const open = () => {
  wrapper = mount(defineComponent({ setup() { useKeyboardScroll(); return () => h('div', [h('input'), h('textarea')]) } }), { attachTo: document.body })
  for (const input of wrapper.findAll('input, textarea')) input.element.scrollIntoView = vi.fn()
  return wrapper
}
beforeEach(() => {
  vi.useFakeTimers()
  resize = new EventTarget()
  vi.stubGlobal('visualViewport', resize)
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers(); vi.unstubAllGlobals() })

describe('mobile keyboard scroll request ownership', () => {
  test('scrolls the focused input after keyboard resize', async () => {
    open(); const input = wrapper.find('input').element
    input.focus(); resize.dispatchEvent(new Event('resize'))
    await vi.advanceTimersByTimeAsync(100)
    expect(input.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior: 'smooth', block: 'center', inline: 'nearest' })
  })

  test('blur between resize and the timer never dereferences a cleared focus', async () => {
    open(); const input = wrapper.find('input').element
    input.focus(); resize.dispatchEvent(new Event('resize')); input.blur()
    await vi.advanceTimersByTimeAsync(500)
    expect(input.scrollIntoView).not.toHaveBeenCalled()
  })

  test('switching focus only scrolls the current input', async () => {
    open(); const input = wrapper.find('input').element, textarea = wrapper.find('textarea').element
    input.focus(); textarea.focus()
    await vi.advanceTimersByTimeAsync(300)
    expect(input.scrollIntoView).not.toHaveBeenCalled()
    expect(textarea.scrollIntoView).toHaveBeenCalledTimes(1)
  })

  test.each(['unmount', 'remove'])('a %s input cannot scroll after the page has changed', async mode => {
    open(); const input = wrapper.find('input').element
    input.focus()
    if (mode === 'unmount') { wrapper.unmount(); wrapper = null }
    else input.remove()
    await vi.advanceTimersByTimeAsync(500)
    expect(input.scrollIntoView).not.toHaveBeenCalled()
  })
})
