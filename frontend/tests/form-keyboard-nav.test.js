import { afterEach, expect, test, vi } from 'vitest'
import { useFormKeyboardNav } from '@/composables/useFormKeyboardNav'

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })
function setup(html, submit = vi.fn()) {
  document.body.innerHTML = `<form>${html}</form>`
  const form = document.querySelector('form')
  for (const el of form.querySelectorAll('input, textarea, select')) {
    Object.defineProperty(el, 'offsetParent', { configurable: true, get: () => form })
  }
  const { onFormKeydown } = useFormKeyboardNav(submit)
  const press = (selector, options = {}) => {
    const target = form.querySelector(selector)
    target.focus()
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })
    Object.defineProperty(event, 'target', { value: target })
    return { event, done: onFormKeydown(event) }
  }
  return { form, press, submit }
}

test('Enter advances through editable fields and includes multiline remarks', async () => {
  const { press, submit } = setup('<input id="name"><input readonly><input disabled><input type="checkbox"><input tabindex="-1"><div inert><input></div><input style="visibility:hidden"><textarea id="remarks"></textarea>')
  const result = press('#name')
  await result.done
  expect(result.event.defaultPrevented).toBe(true)
  expect(document.activeElement.id).toBe('remarks')
  const multiline = press('#remarks')
  expect(multiline.event.defaultPrevented).toBe(false)
  expect(submit).not.toHaveBeenCalled()
})

test.each([{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }])('does not treat composition/modifier Enter as save: %j', async options => {
  const { press, submit } = setup('<input id="name">')
  const { event, done } = press('#name', options)
  await done
  expect(event.defaultPrevented).toBe(false)
  expect(submit).not.toHaveBeenCalled()
})

test.each(['button', 'select', 'input[type="checkbox"]', 'input[type="radio"]'])('keeps native Enter behavior on %s', async selector => {
  const { press, submit } = setup('<button type="button">增加行</button><select><option>A</option></select><input type="checkbox"><input type="radio">')
  const { event, done } = press(selector)
  await done
  expect(event.defaultPrevented).toBe(false)
  expect(submit).not.toHaveBeenCalled()
})

test.each(['el-select', 'el-date-editor', 'el-cascader', 'el-autocomplete'])('leaves expanded %s confirmation to the picker', async picker => {
  const { press, submit } = setup(`<div class="${picker}"><input aria-expanded="true"></div>`)
  const { event, done } = press('input')
  await done
  expect(event.defaultPrevented).toBe(false)
  expect(submit).not.toHaveBeenCalled()
})

test('held Enter cannot advance or submit, and a pending submission is exclusive', async () => {
  let resolve
  const save = vi.fn(() => new Promise(done => { resolve = done }))
  const { press } = setup('<input id="last">', save)
  await press('#last', { repeat: true }).done
  expect(save).not.toHaveBeenCalled()
  const first = press('#last')
  await press('#last').done
  expect(save).toHaveBeenCalledTimes(1)
  resolve()
  await first.done
  const next = press('#last')
  expect(save).toHaveBeenCalledTimes(2)
  resolve()
  await next.done
})

test('failed save unlocks a later attempt without changing field data', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce()
  const { press, form } = setup('<input id="last" value="保留录入">', save)
  await expect(press('#last').done).rejects.toThrow('offline')
  expect(form.querySelector('input').value).toBe('保留录入')
  await press('#last').done
  expect(save).toHaveBeenCalledTimes(2)
})
