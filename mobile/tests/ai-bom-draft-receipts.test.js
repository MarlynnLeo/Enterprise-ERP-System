import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { AI_TOOL_LABELS, normalizeMobileAiReceipts } from '../src/constants/aiConstants'
import AiReceiptDetails from '../src/components/AiReceiptDetails.vue'

const product = { id: 17433, code: '105224371', name: '脚踏开关', specs: 'HRF-HD62YBW6 VVW' }
const draft = () => ({
  toolUsed: 'query_product_bom_details',
  toolArgs: { productKeyword: product.code },
  toolResult: {
    success: true,
    type: 'bom_details',
    data: {
      product: { ...product },
      bomId: 5127,
      version: 'V1.1',
      status: 1,
      bomStatus: 'draft',
      approvalStatus: 'unapproved',
      isDraft: true,
      totalItems: 2,
      page: 1,
      pageSize: 100,
      totalPages: 1,
      items: [
        {
          materialCode: '3001023021',
          materialName: '踏板嫩蓝',
          quantity: 6,
          baseQuantity: 2,
          unitQuantity: 3,
          unit: '个'
        },
        {
          materialCode: '3001023022',
          materialName: '踏板嫩黄',
          quantity: 0,
          baseQuantity: 1,
          unitQuantity: 0,
          unit: '个'
        }
      ]
    }
  }
})

describe('mobile current draft and multiple replacement receipts', () => {
  it('uses a business tool label, BOM route and truthful draft query state', () => {
    const receipt = normalizeMobileAiReceipts(draft())[0]
    expect(AI_TOOL_LABELS.query_product_bom_details).toBe('BOM原始明细查询')
    expect(receipt.label).toBe('BOM原始明细查询')
    expect(receipt.targetRoute).toBe('/basedata/boms/5127')
    expect(receipt.state).toEqual({ code: 'draft', label: '查询完成 · 草稿未审核' })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).toContain('当前BOM草稿原始明细')
    expect(wrapper.text()).toContain('BOM状态草稿')
    expect(wrapper.text()).toContain('审核状态未审核')
    const rows = wrapper.findAll('.tool-query-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('BOM用量6')
    expect(rows[0].text()).toContain('基数2')
    expect(rows[0].text()).toContain('单台用量3')
    expect(rows[1].text()).toContain('BOM用量0')
    expect(rows[1].text()).toContain('单台用量0')
    expect(wrapper.text()).not.toMatch(/累计用量|已保存|已审核生效/)
    expect(receipt.mutationDetails.title).toBe('')
    wrapper.unmount()
  })

  it('distinguishes real approval metadata from the enabled flag', () => {
    const payload = draft()
    Object.assign(payload.toolResult.data, {
      bomStatus: 'approved',
      approvalStatus: 'approved',
      isDraft: false
    })
    const approved = normalizeMobileAiReceipts(payload)[0]
    expect(approved.state).toEqual({ code: 'completed', label: '查询完成 · 已审核' })
    expect(approved.queryDetails.sections[0].title).toBe('BOM原始明细')
    delete payload.toolResult.data.bomStatus
    delete payload.toolResult.data.approvalStatus
    delete payload.toolResult.data.isDraft
    expect(normalizeMobileAiReceipts(payload)[0].state).toEqual({
      code: 'completed',
      label: '查询完成'
    })
  })

  it('preserves small raw quantities, decimal use and invalid bases', () => {
    const payload = draft()
    payload.toolResult.data.items = [
      { materialCode: 'DECIMAL', quantity: 0.3, baseQuantity: 3, unitQuantity: 0.1 },
      { materialCode: 'FALLBACK', quantity: 0.3, baseQuantity: 3 },
      { materialCode: 'SMALL', quantity: 0.000001, baseQuantity: 2 },
      { materialCode: 'INVALID', quantity: 6, baseQuantity: 0, unitQuantity: null }
    ]
    payload.toolResult.data.totalItems = 4
    const rows = normalizeMobileAiReceipts(payload)[0].queryDetails.sections[0].rows
    const use = (row) => row.fields.find((field) => field.label === '单台用量')?.value
    expect(use(rows[0])).toBe('0.1')
    expect(use(rows[1])).toBe('0.1')
    expect(use(rows[2])).toBe('0.0000005')
    expect(use(rows[3])).toBeUndefined()
    expect(rows[3].fields).toContainEqual({ label: 'BOM用量', value: '6' })
    expect(rows[3].fields).toContainEqual({ label: '基数', value: '0' })
  })

  it('keeps all source parts and normalized totals when a replacement group has a nonunit basis', () => {
    const receipt = normalizeMobileAiReceipts({
      toolUsed: 'replace_bom_material',
      toolResult: {
        success: true,
        executed: true,
        type: 'bom_material_replaced',
        requiresUserAction: true,
        data: {
          product,
          bomId: 5127,
          status: 'draft',
          approvalStatus: 'unapproved',
          oldMaterials: [
            { code: '3001023021', name: '踏板嫩蓝', quantity: 1.5, baseQuantity: 2, unit: '个' },
            { code: '3001023022', name: '踏板嫩黄', quantity: 2, baseQuantity: 1, unit: '个' }
          ],
          oldMaterial: { code: 'SHOULD-NOT-DUPLICATE', quantity: 1.5, unit: '个' },
          newMaterial: { code: '3001023026', name: '灰色踏板', unit: '个', quantity: 3.5 },
          replacedCount: 2,
          mergedCount: 1,
          finalQuantity: 3.5,
          replacementGroups: [
            {
              position: 'P1',
              remark: 'same position',
              isCritical: true,
              quantity: 3.5,
              baseQuantity: 2,
              unit: '个',
              level: 1,
              mergedCount: 1
            }
          ],
          items: [{ materialCode: '3001023026', quantity: 7, baseQuantity: 2, unit: '个' }]
        }
      }
    })[0]
    const originals = receipt.mutationDetails.materials.filter((material) =>
      material.label.startsWith('原物料')
    )
    expect(originals.map((material) => material.code)).toEqual(['3001023021', '3001023022'])
    expect(originals[0].fields).toContainEqual({ label: '单台用量', value: '1.5' })
    expect(receipt.mutationDetails.facts).toContainEqual({
      label: '替换后合计单台用量',
      value: '3.5'
    })
    expect(receipt.mutationDetails.facts).toContainEqual({ label: '替换原件数', value: '2' })
    expect(receipt.mutationDetails.facts).toContainEqual({ label: '合并明细数', value: '1' })
    const positions = receipt.mutationDetails.sections.find(
      (section) => section.key === 'replacementGroups'
    )
    expect(positions.rows[0].fields).toContainEqual({ label: '单台用量', value: '3.5' })
    expect(positions.rows[0].fields).toContainEqual({ label: '基数', value: '2' })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    for (const text of [
      '踏板嫩蓝',
      '踏板嫩黄',
      '灰色踏板',
      '替换后合计单台用量3.5',
      '替换后位置用量'
    ])
      expect(wrapper.text()).toContain(text)
    expect(wrapper.text()).not.toContain('SHOULD-NOT-DUPLICATE')
    wrapper.unmount()
  })

  it('keeps each engineering position when the two gray pedal rows were not merged', () => {
    const receipt = normalizeMobileAiReceipts({
      toolUsed: 'replace_bom_material',
      toolResult: {
        success: true,
        executed: true,
        type: 'bom_material_replaced',
        requiresUserAction: true,
        data: {
          product,
          newMaterial: { code: '3001023026', unit: '个', quantity: 2 },
          replacedCount: 2,
          mergedCount: 0,
          finalQuantity: 2,
          replacementGroups: [
            { remark: 'line:13', quantity: 1, baseQuantity: 1, unit: '个', mergedCount: 0 },
            { remark: 'line:29', quantity: 1, baseQuantity: 1, unit: '个', mergedCount: 0 }
          ]
        }
      }
    })[0]
    const positions = receipt.mutationDetails.sections.find(
      (section) => section.key === 'replacementGroups'
    )
    expect(positions.rows).toHaveLength(2)
    expect(
      positions.rows.map((row) => row.fields.find((field) => field.label === '说明').value)
    ).toEqual(['line:13', 'line:29'])
    expect(receipt.mutationDetails.facts).toContainEqual({ label: '合并明细数', value: '0' })
    expect(receipt.mutationDetails.facts).toContainEqual({
      label: '替换后合计单台用量',
      value: '2'
    })
  })

  it('opens each successfully saved BOM mutation at the returned version rather than the request pin', () => {
    for (const [tool, type] of Object.entries({
      replace_bom_material: 'bom_material_replaced',
      delete_bom_material: 'bom_material_deleted',
      update_bom_material_quantity: 'bom_quantity_updated',
      add_bom_material: 'bom_material_added'
    })) {
      const receipt = normalizeMobileAiReceipts({
        toolUsed: tool,
        toolArgs: { productKeyword: product.code, bomId: 5127 },
        toolResult: {
          success: true,
          executed: true,
          type,
          requiresUserAction: true,
          targetRoute: '/basedata/boms/5127',
          data: {
            product,
            bomId: '5200',
            status: 'draft',
            approvalStatus: 'unapproved'
          }
        }
      })[0]
      expect(receipt.targetRoute).toBe('/basedata/boms/5200')
      expect(receipt.records).toContainEqual({ label: 'BOM ID', id: 5200 })
    }
  })

  it('keeps failed, unexecuted and confirmation results outside a precise BOM route', () => {
    for (const [tool, result] of [
      ['query_product_bom_details', { success: false, type: 'bom_details' }],
      ['query_product_bom_details', { success: true, executed: false, type: 'bom_details' }],
      [
        'query_product_bom_details',
        { success: true, type: 'bom_details', requiresConfirmation: true }
      ],
      ['replace_bom_material', { success: false, executed: true, type: 'bom_material_replaced' }],
      ['replace_bom_material', { success: true, executed: false, type: 'bom_material_replaced' }],
      ['replace_bom_material', { success: true, type: 'bom_material_replaced' }],
      ['replace_bom_material', { success: true, executed: false, type: 'mutation_preview' }]
    ]) {
      const receipt = normalizeMobileAiReceipts({
        toolUsed: tool,
        toolResult: {
          ...result,
          targetRoute: '/basedata/boms/5127',
          data: { product, bomId: 5127 }
        }
      })[0]
      expect(receipt.targetRoute).toBe('/basedata/boms')
    }
  })

  it('accepts only a returned positive integer BOM identity for exact navigation', () => {
    for (const bomId of [
      0,
      -1,
      1.5,
      '5127suffix',
      '1e3',
      '5127.0',
      '',
      ' ',
      null,
      true,
      {},
      [],
      Infinity,
      NaN,
      Number.MAX_SAFE_INTEGER + 1
    ]) {
      for (const [tool, type, executed] of [
        ['query_product_bom_details', 'bom_details', undefined],
        ['replace_bom_material', 'bom_material_replaced', true]
      ]) {
        const receipt = normalizeMobileAiReceipts({
          toolUsed: tool,
          toolResult: {
            success: true,
            type,
            executed,
            targetRoute: '/basedata/boms/9999',
            data: { product, bomId }
          }
        })[0]
        expect(receipt.targetRoute).toBe('/basedata/boms')
        expect(receipt.records.some((record) => record.label === 'BOM ID')).toBe(false)
      }
    }
  })
})
