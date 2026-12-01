import { describe, expect, test } from 'vitest'
import {
  hasPurchaseOrderAmount,
  getPurchaseOrderSubmitBlockReason
} from '@/views/purchase/composables/usePurchaseOrderActions'

describe('purchase order submission amount guards', () => {
  test('blocks draft orders with zero total amount or zero item unit price', () => {
    const zeroOrder = {
      id: 56216,
      supplierId: 5,
      supplierName: '乐清市申和达机械厂',
      totalAmount: '0.00',
      items: [{ materialId: 14586, quantity: 1000, price: '0.00' }]
    }
    expect(hasPurchaseOrderAmount(zeroOrder)).toBe(false)
    expect(getPurchaseOrderSubmitBlockReason(zeroOrder)).toBe('请先编辑订单并填写采购单价/金额后再提交审核')

    const partialZeroOrder = {
      id: 56217,
      supplierId: 5,
      supplierName: '测试供应商',
      totalAmount: '100.00',
      items: [
        { materialId: 1, quantity: 10, price: 10 },
        { materialId: 2, quantity: 5, price: 0 }
      ]
    }
    expect(hasPurchaseOrderAmount(partialZeroOrder)).toBe(false)
  })

  test('reports combined block reason when both supplier and amount are missing', () => {
    const incompleteOrder = {
      id: 1,
      supplierId: null,
      supplierName: '待指定',
      totalAmount: 0,
      items: [{ materialId: 1, quantity: 5, price: 0 }]
    }
    expect(getPurchaseOrderSubmitBlockReason(incompleteOrder)).toBe('请先编辑订单并设置供应商及采购金额后再提交审核')
  })

  test('allows priced orders and defers masked prices to backend authority', () => {
    const pricedOrder = {
      id: 2,
      supplierId: 5,
      supplierName: '测试供应商',
      totalAmount: '113.00',
      items: [{ materialId: 1, quantity: 10, price: '10.00' }]
    }
    expect(hasPurchaseOrderAmount(pricedOrder)).toBe(true)
    expect(getPurchaseOrderSubmitBlockReason(pricedOrder)).toBe('')

    const maskedOrder = {
      id: 3,
      supplierId: 5,
      supplierName: '测试供应商',
      totalAmount: '***',
      items: [{ materialId: 1, quantity: 10, price: '***' }]
    }
    expect(hasPurchaseOrderAmount(maskedOrder)).toBe(true)
    expect(getPurchaseOrderSubmitBlockReason(maskedOrder)).toBe('')
  })
})
