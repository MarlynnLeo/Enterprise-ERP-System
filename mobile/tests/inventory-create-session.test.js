import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import client from '@/api/client'
import { inventoryApi } from '@/api/modules/inventory'
import {
  clearInventoryCreateSession,
  clearPendingInventoryCreate,
  isInventoryCreateSessionCurrent,
  openInventoryCreateSession,
  readPendingInventoryCreate,
  savePendingInventoryCreate
} from '@/utils/inventoryCreateSession'

vi.mock('@/api/client', () => ({ default: { post: vi.fn() } }))

const pending = (documentType, idempotencyKey = `inventory-${documentType}:original`) => ({
  version: 1,
  documentType,
  idempotencyKey,
  payload: { locationId: 8, items: [{ materialId: 7, quantity: 2 }] },
  form: {
    locationId: 8,
    locationName: '原料仓',
    items: [{ materialId: 7, materialName: '螺栓', quantity: '2' }]
  }
})
const recordKeys = () =>
  Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index))

beforeEach(() => {
  sessionStorage.clear()
  clearInventoryCreateSession()
  client.post.mockReset()
})
afterEach(() => vi.restoreAllMocks())

describe('inventory creation recovery ownership', () => {
  it('round-trips the original payload and form separately for each document type', () => {
    const owner = openInventoryCreateSession(1)
    const inbound = pending('inbound'),
      transfer = pending('transfer')
    savePendingInventoryCreate(owner, 'inbound', inbound)
    savePendingInventoryCreate(owner, 'transfer', transfer)
    expect(readPendingInventoryCreate(owner, 'inbound')).toEqual(inbound)
    expect(readPendingInventoryCreate(owner, 'transfer')).toEqual(transfer)
    clearPendingInventoryCreate(owner, 'inbound', inbound.idempotencyKey)
    expect(readPendingInventoryCreate(owner, 'inbound')).toBeNull()
    expect(readPendingInventoryCreate(owner, 'transfer')).toEqual(transfer)
  })

  it('same-user relogin changes the nonce and revokes old owners even when removals fail', () => {
    const owner = openInventoryCreateSession(1)
    savePendingInventoryCreate(owner, 'inbound', pending('inbound'))
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => clearInventoryCreateSession()).not.toThrow()
    expect(isInventoryCreateSessionCurrent(owner)).toBe(false)
    const next = openInventoryCreateSession(1)
    expect(next.nonce).not.toBe(owner.nonce)
    expect(readPendingInventoryCreate(next, 'inbound')).toBeNull()
    expect(() => readPendingInventoryCreate(owner, 'inbound')).toThrow('会话已变化')
  })

  it('switching accounts cannot recover another user’s pending creation', () => {
    const owner = openInventoryCreateSession(1)
    savePendingInventoryCreate(owner, 'inbound', pending('inbound'))
    const next = openInventoryCreateSession(2)
    expect(next.userId).toBe('2')
    expect(readPendingInventoryCreate(next, 'inbound')).toBeNull()
    expect(isInventoryCreateSessionCurrent(owner)).toBe(false)
  })

  it('an old receipt cannot delete a new pending key', () => {
    const owner = openInventoryCreateSession(1)
    const current = pending('inbound', 'inventory-inbound:new')
    savePendingInventoryCreate(owner, 'inbound', current)
    clearPendingInventoryCreate(owner, 'inbound', 'inventory-inbound:old')
    expect(readPendingInventoryCreate(owner, 'inbound')).toEqual(current)
    clearInventoryCreateSession()
    const next = openInventoryCreateSession(1)
    savePendingInventoryCreate(next, 'inbound', current)
    expect(() => clearPendingInventoryCreate(owner, 'inbound', current.idempotencyKey)).toThrow()
    expect(readPendingInventoryCreate(next, 'inbound')).toEqual(current)
  })

  it('a corrupt pending record fails closed and remains available for investigation', () => {
    const owner = openInventoryCreateSession(1)
    savePendingInventoryCreate(owner, 'inbound', pending('inbound'))
    const key = recordKeys().find((key) => key.startsWith('inventory-create:pending:'))
    sessionStorage.setItem(key, '{broken')
    expect(() => readPendingInventoryCreate(owner, 'inbound')).toThrow('损坏')
    expect(sessionStorage.getItem(key)).toBe('{broken')
  })

  it('silent storage write loss is rejected before it can authorize a POST', () => {
    const owner = openInventoryCreateSession(1)
    const original = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (!key.startsWith('inventory-create:pending:')) original.call(this, key, value)
    })
    expect(() => savePendingInventoryCreate(owner, 'inbound', pending('inbound'))).toThrow(
      '无法保存'
    )
    expect(readPendingInventoryCreate(owner, 'inbound')).toBeNull()
  })

  it('storage access failure still revokes in-memory owners', () => {
    const owner = openInventoryCreateSession(1)
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    try {
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        get() {
          throw new Error('denied')
        }
      })
      expect(() => clearInventoryCreateSession()).not.toThrow()
      expect(isInventoryCreateSessionCurrent(owner)).toBe(false)
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    }
    const next = openInventoryCreateSession(1)
    expect(next.nonce).not.toBe(owner.nonce)
  })
})

describe('inventory API idempotency contract', () => {
  it.each(['inbound', 'outbound', 'transfer'])(
    '%s preserves the supplied key and request options for safe replay',
    (kind) => {
      const method = inventoryApi[`create${kind[0].toUpperCase()}${kind.slice(1)}`]
      const payload = pending(kind).payload
      const signal = new AbortController().signal
      const key = `inventory-${kind}:same-request`
      method(payload, key, { signal, headers: { 'X-Test': 'yes', 'Idempotency-Key': 'ignored' } })
      method(payload, key, { signal })
      expect(client.post.mock.calls[0]).toEqual([
        `/inventory/${kind}`,
        payload,
        {
          signal,
          idempotent: true,
          headers: { 'X-Test': 'yes', 'Idempotency-Key': key }
        }
      ])
      expect(client.post.mock.calls[1][2].headers['Idempotency-Key']).toBe(key)
    }
  )

  it.each(['inbound', 'outbound', 'transfer'])(
    'legacy %s callers keep their original HTTP contract',
    (kind) => {
      const payload = pending(kind).payload
      inventoryApi[`create${kind[0].toUpperCase()}${kind.slice(1)}`](payload)
      expect(client.post).toHaveBeenCalledWith(`/inventory/${kind}`, payload)
    }
  )

  it('invalid supplied keys are rejected instead of sending a non-idempotent mutation', () => {
    for (const kind of ['inbound', 'outbound', 'transfer']) {
      const method = inventoryApi[`create${kind[0].toUpperCase()}${kind.slice(1)}`]
      for (const key of ['', null, 'key with spaces', 'x'.repeat(129)]) {
        expect(() => method(pending(kind).payload, key)).toThrow('请求标识')
      }
    }
    expect(client.post).not.toHaveBeenCalled()
  })
})
