import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { expect, test } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'

// Element Plus sends close before its leave animation, and only sends
// update:modelValue=false once afterLeave completes. Preserve that interval.
const NativeDialog = defineComponent({
  props: ['modelValue'], emits: ['close', 'closed', 'update:modelValue'],
  template: '<section><button data-native-close @click="$emit(\'close\')">关闭窗口</button><slot/><button data-after-leave @click="$emit(\'closed\'); $emit(\'update:modelValue\', false)">动画结束</button></section>',
})

test('native close invalidates an in-flight refresh before the leave animation ends', async () => {
  let resolve
  const response = new Promise(done => { resolve = done })
  const Harness = defineComponent({
    components: { AppDialog },
    setup() {
      const visible = ref(true)
      const record = ref('设备 A')
      const closed = ref(false)
      const { loading, begin } = useDialogLoadSession(visible)
      const refresh = async () => {
        const session = begin()
        const next = await response
        if (session.isCurrent()) record.value = next
        session.finish()
      }
      return { visible, record, loading, closed, refresh }
    },
    template: '<AppDialog v-model="visible" :loading="loading" @closed="closed = true"><p>{{ record }}</p></AppDialog>',
  })
  const wrapper = mount(Harness, { global: { stubs: { ElDialog: NativeDialog, ElButton: true, teleport: true } } })
  try {
    const request = wrapper.vm.refresh()
    await wrapper.get('[data-native-close]').trigger('click')
    expect(wrapper.vm.visible).toBe(false)
    expect(wrapper.vm.closed).toBe(false)
    resolve('设备 B')
    await request
    await flushPromises()
    expect(wrapper.get('p').text()).toBe('设备 A')
    await wrapper.get('[data-after-leave]').trigger('click')
    expect(wrapper.vm.closed).toBe(true)
  } finally {
    resolve('设备 B')
    wrapper.unmount()
  }
})
