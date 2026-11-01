/**
 * useFormKeyboardNav.js
 * @description 表单键盘导航组合式函数
 * 实现：Enter 键自动跳转到下一个输入框，最后一个字段 Enter 触发提交
 *
 * 使用方式：
 *   const { onFormKeydown } = useFormKeyboardNav(submitFn)
 *   <el-form @keydown="onFormKeydown"> ... </el-form>
 */

/**
 * @param {Function} submitFn - 可选，在最后一个字段按 Enter 时调用的提交函数
 * @returns {{ onFormKeydown: Function }}
 */
export function useFormKeyboardNav(submitFn = null) {
  let submitting = false
  const pickerSelector = '.el-select, .el-cascader, .el-date-editor, .el-autocomplete'
  const isEntry = el => {
    if (!el.matches('input, textarea, select')) return false
    if (el.matches(':disabled, [type="hidden"], [type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="file"], [type="image"], [type="range"], [type="color"]')) return false
    if (el.closest('[inert], [hidden], [aria-disabled="true"]')) return false
    if (el.readOnly && !el.closest(pickerSelector)) return false
    return el.tabIndex >= 0 && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden'
  }
  /**
   * 获取表单内所有可聚焦的输入元素（按 DOM 顺序）
   */
  const getFocusableElements = (formEl) => {
    if (!formEl) return []
    return Array.from(formEl.querySelectorAll('input, textarea, select')).filter(isEntry)
  }

  /**
   * 表单 keydown 事件处理器
   * - Enter：跳转到下一个输入框；最后一个字段触发提交
   * - 不干预 textarea 中的 Enter（允许换行）
   */
  const onFormKeydown = async (event) => {
    // 只处理 Enter 键
    if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return

    const target = event.target

    // textarea 中的 Enter 不拦截（允许换行）
    if (!target?.matches || target.matches('textarea, select, [contenteditable="true"]') || !isEntry(target)) return

    // el-select 下拉展开时的 Enter 不拦截（让 el-select 自行处理选择）
    const picker = target.closest(pickerSelector)
    if (target.closest('[aria-expanded="true"]') || picker?.querySelector('[aria-expanded="true"]')) return

    const form = target.closest('form') || target.closest('.el-form') || target.closest('.el-dialog__body')
    if (!form) return

    const focusable = getFocusableElements(form)
    const currentIndex = focusable.indexOf(target)

    if (currentIndex === -1) return

    // Only own Enter on an editable field. Buttons and picker confirmation keep
    // their native behavior; holding Enter must not walk through and save a form.
    event.preventDefault()
    if (event.repeat || submitting) return

    if (currentIndex < focusable.length - 1) {
      // 跳转到下一个字段
      const nextEl = focusable[currentIndex + 1]
      nextEl.focus()
      // 如果是 input，选中文本方便直接输入
      if (nextEl.tagName === 'INPUT' && nextEl.type !== 'button') {
        nextEl.select?.()
      }
    } else {
      // 已经是最后一个字段，触发提交
      if (submitFn && typeof submitFn === 'function') {
        submitting = true
        try {
          await submitFn()
        } finally {
          submitting = false
        }
      }
    }
  }

  return { onFormKeydown }
}

export default useFormKeyboardNav
