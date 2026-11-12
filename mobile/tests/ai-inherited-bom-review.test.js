import { expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import AiReceiptDetails from '../src/components/AiReceiptDetails.vue'
import { normalizeMobileAiReceipts } from '../src/constants/aiConstants'

test('a cloned finished-product receipt shows the inherited inactive part without changing the product identity', () => {
  const message = '参考BOM含历史停用子件【3012001071 · 防水微动开关】，本次原样保留到待审核草稿。审核前须维护或替换这些子件；其主档停用状态保持原样。'
  const [receipt] = normalizeMobileAiReceipts({ toolUsed: 'clone_material_and_bom', toolResult: {
    success: true, executed: true, transactionCommitted: true, type: 'material_cloned',
    message: '已创建成品编码及BOM草稿',
    data: {
      newMaterial: { id: 99, code: '105224999', name: '脚踏开关', specs: 'HRF-HD6P2YBW-RW-0M DH', unit: '个' },
      sourceMaterial: { code: '105224336', name: '脚踏开关', specs: 'HRF-HD6P2YBW-RW-0M', unit: '个' },
      referenceMother: { code: '105224336', name: '脚踏开关', specs: 'HRF-HD6P2YBW-RW-0M', autoMatched: true },
      bomId: 100, version: 'V1.1', status: 'draft', approvalStatus: 'unapproved', bomCloned: true,
      detailsCount: 53, items: [],
      bomDependencyReview: { requiresResolutionBeforeApproval: true, message }, warnings: [message],
    },
  } })
  const wrapper = mount(AiReceiptDetails, { props: { receipt } })
  expect(wrapper.text()).toContain('105224999')
  expect(wrapper.text()).toContain('HRF-HD6P2YBW-RW-0M DH')
  expect(wrapper.text()).toContain(message)
  expect(receipt.mutationDetails.warnings).toEqual([message])
  wrapper.unmount()
})
