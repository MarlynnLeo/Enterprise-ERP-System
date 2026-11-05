import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import {
  createChatDelivery,
  createClientMessageId,
  normalizeChatMessage
} from '@/utils/chatDelivery'

let socket
let pending
let received
let errors
let deliveries

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  socket = { emit: vi.fn() }
  pending = vi.fn()
  received = vi.fn()
  errors = vi.fn()
  deliveries = []
})
afterEach(() => {
  deliveries.forEach((delivery) => delivery.dispose())
  vi.useRealTimers()
})

const create = (senderId = 7) => {
  const delivery = createChatDelivery({
    socket,
    senderId,
    onMessage: received,
    onPendingChange: pending,
    onError: errors
  })
  deliveries.push(delivery)
  return delivery
}
const currentPending = () => pending.mock.lastCall[0]
const sent = (index = 0) => socket.emit.mock.calls.filter((call) => call[0] === 'chat:send')[index]
const receipt = (payload, overrides = {}) => ({
  id: 501,
  conversation_id: payload.conversationId,
  sender_id: 7,
  content: payload.content,
  type: payload.type,
  client_message_id: payload.clientMessageId,
  sender_name: 'Sender',
  created_at: '2026-11-04 08:00:00',
  ...overrides
})

test('timeout retains text and retry sends the same UUID; acknowledgement removes the pending draft', () => {
  const delivery = create()
  const key = delivery.send({ conversationId: 42, content: ' original text ' })
  const [, payload, acknowledge] = sent()
  expect(payload).toMatchObject({ clientMessageId: key, content: 'original text', type: 'text' })
  vi.advanceTimersByTime(10001)
  expect(currentPending()[0]).toMatchObject({ content: 'original text', deliveryStatus: 'failed' })
  delivery.retry(key)
  expect(sent(1)[1]).toEqual(payload)
  acknowledge({ success: true, message: receipt(payload) })
  expect(currentPending()).toEqual([])
  expect(received).toHaveBeenCalledTimes(1)
  expect(received.mock.lastCall[0]).toMatchObject({
    id: 501,
    conversationId: 42,
    senderId: 7,
    clientMessageId: key
  })
  expect(sessionStorage.getItem('erp:chat:pending:7')).toBeNull()
})

test('page reconstruction retains the UUID and waits for the user to retry', () => {
  const original = create()
  const key = original.send({ conversationId: 42, content: 'reload-safe draft' })
  const payload = sent()[1]
  original.dispose()
  const restored = create()
  expect(currentPending()[0]).toMatchObject({ clientMessageId: key, deliveryStatus: 'failed' })
  expect(socket.emit).toHaveBeenCalledTimes(1)
  restored.retry(key)
  expect(sent(1)[1]).toEqual(payload)
  sent(1)[2]({ success: true, message: receipt(payload) })
  expect(currentPending()).toEqual([])
})

test('another account cannot see or retry the previous sender pending messages', () => {
  const previous = create()
  const key = previous.send({ conversationId: 42, content: 'private pending text' })
  previous.dispose()
  const next = create(8)
  expect(currentPending()).toEqual([])
  next.retry(key)
  expect(socket.emit).toHaveBeenCalledTimes(1)
  expect(sessionStorage.getItem('erp:chat:pending:7')).toContain(key)
})

test('late success wins over a retry failure and is accepted only once', () => {
  const delivery = create()
  const key = delivery.send({ conversationId: 42, content: 'late acknowledgement' })
  vi.advanceTimersByTime(10001)
  delivery.retry(key)
  sent()[2]({ success: true, message: receipt(sent()[1]) })
  sent(1)[2]({ error: 'late retry failure' })
  vi.advanceTimersByTime(10001)
  expect(received).toHaveBeenCalledTimes(1)
  expect(currentPending()).toEqual([])
  expect(errors).toHaveBeenCalledTimes(1)
})

test('an old failure cannot overwrite an active retry; a matching broadcast settles the pending message', () => {
  const delivery = create()
  const key = delivery.send({ conversationId: 42, content: 'matching broadcast' })
  vi.advanceTimersByTime(10001)
  delivery.retry(key)
  sent()[2]({ error: 'stale failure' })
  expect(currentPending()[0].deliveryStatus).toBe('sending')
  expect(delivery.confirm(receipt(sent()[1]))).toMatchObject({ id: 501, clientMessageId: key })
  sent(1)[2]({ success: true, message: receipt(sent()[1]) })
  expect(currentPending()).toEqual([])
  expect(received).not.toHaveBeenCalled()
})

test('mismatched acknowledgement keys or bodies do not discard a pending draft', () => {
  const delivery = create()
  const key = delivery.send({ conversationId: 42, content: 'protected draft' })
  sent()[2]({ success: true, message: receipt(sent()[1], { content: 'wrong content' }) })
  expect(currentPending()[0]).toMatchObject({ clientMessageId: key, deliveryStatus: 'failed' })
  delivery.retry(key)
  sent(1)[2]({ success: true, message: receipt(sent()[1], { client_message_id: 'wrong-key' }) })
  expect(currentPending()[0]).toMatchObject({ clientMessageId: key, deliveryStatus: 'failed' })
  expect(received).not.toHaveBeenCalled()
})

test('getRandomValues fallback creates a valid v4 UUID on browsers without randomUUID', () => {
  const key = createClientMessageId({ getRandomValues: (bytes) => bytes.fill(255) })
  expect(key).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
})

test('wire normalization supports existing snake fields and rejects malformed message identities', () => {
  expect(
    normalizeChatMessage(receipt({ conversationId: 42, content: 'text', type: 'text' }))
  ).toMatchObject({
    id: 501,
    conversationId: 42,
    senderId: 7,
    senderName: 'Sender',
    createdAt: '2026-11-04 08:00:00'
  })
  expect(
    normalizeChatMessage({ id: true, conversationId: 42, senderId: 7, content: 'invalid' })
  ).toBeNull()
})
