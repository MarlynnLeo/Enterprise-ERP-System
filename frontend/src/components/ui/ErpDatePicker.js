import { defineComponent, h, ref } from 'vue'
import { ElDatePicker } from 'element-plus/es/components/date-picker/index'

export const RANGE_DATE_PICKER_TYPES = new Set([
  'daterange',
  'datetimerange',
  'monthrange',
  'quarterrange',
  'yearrange'
])

const hasExplicitUnlinkPanels = (attrs) =>
  Object.prototype.hasOwnProperty.call(attrs, 'unlinkPanels') ||
  Object.prototype.hasOwnProperty.call(attrs, 'unlink-panels')

/**
 * Shared ElDatePicker wrapper.
 * Enables independent left/right panels (`unlinkPanels: true`) by default for
 * all range pickers so users can freely choose cross-month and cross-year
 * ranges, while preserving an explicit `:unlink-panels="false"` opt-out.
 */
export const ErpDatePicker = defineComponent({
  name: 'ElDatePicker',
  inheritAttrs: false,
  setup(_props, { attrs, slots, expose }) {
    const pickerRef = ref(null)

    expose({
      focus: () => pickerRef.value?.focus?.(),
      blur: () => pickerRef.value?.blur?.(),
      handleOpen: () => pickerRef.value?.handleOpen?.(),
      handleClose: () => pickerRef.value?.handleClose?.()
    })

    return () => {
      const isRange = typeof attrs.type === 'string' && RANGE_DATE_PICKER_TYPES.has(attrs.type)
      const nextProps =
        isRange && !hasExplicitUnlinkPanels(attrs)
          ? { ...attrs, unlinkPanels: true }
          : attrs

      return h(ElDatePicker, { ...nextProps, ref: pickerRef }, slots)
    }
  }
})

export default ErpDatePicker
