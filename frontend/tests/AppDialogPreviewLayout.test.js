import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElButton, ElDialog } from 'element-plus'
import { describe, expect, test } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'

const dialogStyles = readFileSync(resolve('src/assets/dialog-system.css'), 'utf8')
const nativeStyles = readFileSync(resolve('node_modules/element-plus/theme-chalk/el-dialog.css'), 'utf8')

describe('native preview dialog layout lifecycle', () => {
  test.each(['long text', 'iframe'])('%s stays inside a scrollable body through fullscreen and exit', async (contentType) => {
    const stylesheet = document.createElement('style')
    stylesheet.textContent = `${nativeStyles}\n${dialogStyles}`
    document.head.append(stylesheet)
    const host = document.createElement('div')
    document.body.append(host)
    const root = document.documentElement
    const previousFontSize = root.style.getPropertyValue('--font-size-base')
    root.style.setProperty('--font-size-base', '18px')

    const Harness = defineComponent({
      setup: () => ({ visible: ref(true) }),
      render() {
        return h(AppDialog, {
          modelValue: this.visible,
          'onUpdate:modelValue': (value) => { this.visible = value },
          mode: 'preview',
          width: '900px',
          title: '预览'
        }, {
          default: () => contentType === 'iframe'
            ? h('iframe', { src: 'about:blank', title: '文件预览', style: { width: '100%', height: '100%' } })
            : h('div', { class: 'long-preview-content' }, Array.from({ length: 20 }, (_, index) =>
              h('p', { key: index }, `第 ${index + 1} 条预览正文，放大字号后仍应由内容区域滚动。`))),
          footer: () => h(ElButton, { class: 'preview-layout-close', onClick: () => { this.visible = false } }, () => '关闭')
        })
      }
    })
    const wrapper = mount(Harness, {
      attachTo: host,
      global: { components: { ElDialog, ElButton } }
    })

    try {
      await flushPromises()
      const dialog = document.querySelector('.el-dialog.app-dialog--preview')
      expect(dialog).not.toBeNull()
      const body = dialog.querySelector('.el-dialog__body')
      const preview = body.querySelector('.app-dialog-preview-body')
      const content = preview.querySelector(contentType === 'iframe' ? 'iframe' : '.long-preview-content')
      if (contentType === 'long text') expect(content.querySelectorAll('p')).toHaveLength(20)
      else expect(content.getAttribute('src')).toBe('about:blank')
      const initialPreviewHeight = getComputedStyle(preview).height
      expect(initialPreviewHeight).not.toBe('')

      // JSDOM can verify the native DOM's applied scroll/chrome constraints;
      // browser QA verifies actual geometry and hit testing of the close button.
      const assertScrollLayout = (fullscreen) => {
        expect(dialog.classList.contains('is-fullscreen')).toBe(fullscreen)
        expect(getComputedStyle(body).overflow).toMatch(/^(auto|scroll)$/)
        expect(getComputedStyle(dialog).display).toBe('flex')
        expect(getComputedStyle(dialog.querySelector('.el-dialog__header')).flexShrink).toBe('0')
        expect(getComputedStyle(dialog.querySelector('.el-dialog__footer')).flexShrink).toBe('0')
        if (!fullscreen) {
          expect(getComputedStyle(dialog).maxHeight).not.toBe('')
          expect(getComputedStyle(dialog).maxHeight).not.toBe('none')
          expect(getComputedStyle(body).maxHeight).not.toBe('')
          expect(dialog.style.getPropertyValue('--el-dialog-width')).toBe('900px')
        }
      }

      assertScrollLayout(false)
      dialog.querySelector('button[aria-label="全屏显示"]').click()
      await flushPromises()
      assertScrollLayout(true)
      expect(preview.querySelector(contentType === 'iframe' ? 'iframe' : '.long-preview-content')).toBe(content)

      dialog.querySelector('button[aria-label="退出全屏"]').click()
      await flushPromises()
      assertScrollLayout(false)
      expect(getComputedStyle(preview).height).toBe(initialPreviewHeight)
      expect(preview.querySelector(contentType === 'iframe' ? 'iframe' : '.long-preview-content')).toBe(content)

      dialog.querySelector('.preview-layout-close').click()
      await flushPromises()
      expect(wrapper.vm.visible).toBe(false)
    } finally {
      wrapper.unmount()
      stylesheet.remove()
      host.remove()
      if (previousFontSize) root.style.setProperty('--font-size-base', previousFontSize)
      else root.style.removeProperty('--font-size-base')
    }
  })

  test.each(['workspace', 'kacon', 'dark'])(
    '%s view dialogs keep transparent header, footer, and inner card/tab surfaces without white blocks',
    async (themeId) => {
      const mainStyles = readFileSync(resolve('src/assets/main.css'), 'utf8')
      const compatStyles = readFileSync(resolve('src/assets/themes/pc/theme-compat.css'), 'utf8')
      const themeStyles = readFileSync(resolve(`src/assets/themes/pc/${themeId}.css`), 'utf8')
      const stylesheet = document.createElement('style')
      stylesheet.textContent = `${nativeStyles}\n${mainStyles}\n${dialogStyles}\n${compatStyles}\n${themeStyles}`
      document.head.append(stylesheet)
      const host = document.createElement('div')
      document.body.append(host)
      const root = document.documentElement
      const prevTheme = root.getAttribute('data-theme')
      root.setAttribute('data-theme', themeId)

      const wrapper = mount(
        defineComponent({
          render: () =>
            h(
              AppDialog,
              { modelValue: true, mode: 'view', contentWidth: 'wide', title: '生产计划详情 · 第 1 / 10 条' },
              {
                default: () =>
                  h('div', [
                    h('div', { class: 'el-card' }, [h('div', { class: 'el-card__body' }, '卡片详情')]),
                    h('div', { class: 'el-tabs el-tabs--border-card' }, [
                      h('div', { class: 'el-tabs__content' }, '辅助核算内容')
                    ])
                  ]),
                footer: () => h(ElButton, null, () => '关闭')
              }
            )
        }),
        { attachTo: host, global: { components: { ElDialog, ElButton } } }
      )

      try {
        await flushPromises()
        const dialog = document.querySelector('.el-dialog.app-dialog--view')
        expect(dialog).not.toBeNull()
        for (const selector of [
          '.el-dialog__header',
          '.el-dialog__footer',
          '.el-card',
          '.el-card__body',
          '.el-tabs--border-card',
          '.el-tabs--border-card > .el-tabs__content'
        ]) {
          const bg = getComputedStyle(dialog.querySelector(selector)).backgroundColor
          expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(bg)
        }
      } finally {
        wrapper.unmount()
        stylesheet.remove()
        host.remove()
        if (prevTheme) root.setAttribute('data-theme', prevTheme)
        else root.removeAttribute('data-theme')
      }
    }
  )

  test('voucher detail sheet and account aux dialog avoid hardcoded white background blocks', () => {
    const voucherSheetSource = readFileSync(
      resolve('src/views/finance/gl/entries/EntryVoucherSheet.vue'),
      'utf8'
    )
    const accountAuxSource = readFileSync(
      resolve('src/views/finance/gl/entries/AccountAuxDialog.vue'),
      'utf8'
    )

    expect(voucherSheetSource).toMatch(/\.voucher-sheet\s*\{[\s\S]*?background:\s*transparent;/)
    expect(accountAuxSource).toMatch(/\.aux-tabs-container\s*\{[\s\S]*?background:\s*transparent\s*!important;/)
    expect(accountAuxSource).not.toMatch(/background:\s*#ffffff/i)
  })
})
