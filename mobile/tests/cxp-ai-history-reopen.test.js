import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import AiChatDialog from '../src/components/AiChatDialog.vue'
import { aiAgentApi } from '../src/api'
import { useAuthStore } from '../src/stores/auth'

vi.mock('../src/api', () => ({
  default: {
    defaults: { headers: { common: {} } },
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn()
  },
  aiAgentApi: {
    chat: vi.fn(),
    getConfig: vi.fn(),
    confirmOperation: vi.fn(),
    getOperation: vi.fn(),
    getHistory: vi.fn(),
    clearHistory: vi.fn(),
    importHistory: vi.fn()
  }
}))
vi.mock('../src/api/client', () => ({ resetCsrfToken: vi.fn() }))
vi.mock('../src/composables/useSocket', () => ({ disconnectSocket: vi.fn() }))
vi.mock('vant', async () => ({
  ...(await vi.importActual('vant')),
  showToast: vi.fn(),
  showConfirmDialog: vi.fn()
}))

// Finite permission fixture, rather than the super-administrator wildcard used
// by the general chat suite. No production credentials or API model are used.
const LIMITED_PERMISSIONS = [
  'basedata:materials:view',
  'basedata:materials:create',
  'basedata:boms:view',
  'basedata:boms:create'
]
const OLD_OPERATIONS = [
  '64708927-2a73-41d7-968b-d67e1632e161',
  '64708927-2a73-41d7-968b-d67e1632e162',
  '64708927-2a73-41d7-968b-d67e1632e163'
]
const CURRENT_OPERATION = '64708927-2a73-41d7-968b-d67e1632e164'
const SAVED_REPLY = '当前物料已保存，BOM 草稿待业务审核'
const NEXT_QUESTION = '测试历史记录保留'
const NEXT_REPLY = '历史测试回复保留'
const historyPage = (messages, generation = 1) => ({
  data: {
    messages: structuredClone(messages),
    generation,
    total: messages.length,
    hasMore: false,
    nextCursor: null
  }
})
const thinPreview = (operationId) => ({
  success: true,
  executed: false,
  type: 'mutation_preview',
  awaitingConfirmation: true,
  operationId,
  message: '保存的旧业务预览，尚未确认'
})
const savedOperation = () => ({
  data: {
    reply: SAVED_REPLY,
    toolUsed: 'clone_material_and_bom',
    toolArgs: { newSpecs: 'AUDIT-HISTORY-CURRENT' },
    toolResult: {
      success: true,
      executed: true,
      requiresUserAction: true,
      type: 'material_bom_cloned',
      operationId: CURRENT_OPERATION,
      message: SAVED_REPLY,
      data: {
        bomId: 5124,
        bomStatus: 'draft',
        approvalStatus: 'unapproved',
        newMaterial: { id: 17428, code: 'AUDIT-MAT-004', name: '测试用物料' }
      }
    }
  }
})
const oldSessionFailure = () => ({
  response: {
    status: 409,
    data: {
      success: false,
      errorCode: 'OPERATION_SESSION_CHANGED',
      message: '该操作属于较早的登录，请重新生成预览'
    }
  }
})
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

const refreshedHistory = () => [
  { id: '101', role: 'user', content: '清空后保存的新问题', clientMessageId: 'generation-2-pair' },
  { id: '102', role: 'assistant', content: '清空后保存的新回答', clientMessageId: 'generation-2-pair' }
]

function sevenSavedPairs() {
  return Array.from({ length: 7 }, (_, index) => {
    const number = index + 1
    const base = {
      createdAt: `2026-11-05T07:${String(20 + index).padStart(2, '0')}:00.000Z`,
      updatedAt: `2026-11-05T07:${String(20 + index).padStart(2, '0')}:05.000Z`
    }
    const assistant = {
      ...base,
      id: String(number * 2),
      role: 'assistant',
      content: `历史回答 ${number}`,
      pending: false
    }
    if (index < OLD_OPERATIONS.length) {
      assistant.toolUsed = 'create_material'
      assistant.toolResult = thinPreview(OLD_OPERATIONS[index])
    } else if (index === 6) {
      assistant.toolUsed = 'clone_material_and_bom'
      assistant.toolResult = thinPreview(CURRENT_OPERATION)
    }
    return [
      { ...base, id: String(number * 2 - 1), role: 'user', content: `历史提问 ${number}` },
      assistant
    ]
  }).flat()
}

describe('cxp finite-permission mobile saved chat reopening', () => {
  let pinia, auth, router, wrapper, savedHistory

  async function mountDialog(visible = true) {
    wrapper = mount(AiChatDialog, {
      props: { visible },
      global: { plugins: [pinia, router] }
    })
    await flushPromises()
    return wrapper
  }

  const renderedQuestions = () => wrapper.findAll('.user-text-content').map((row) => row.text())
  const renderedAnswers = () => wrapper.findAll('.markdown-content').map((row) => row.text())
  const receiptFor = (operationId) =>
    wrapper.vm.messages
      .flatMap((message) => message.receipts || [])
      .find((receipt) => receipt.operationId === operationId)

  function expectOriginalQuestions() {
    for (let number = 1; number <= 7; number++) {
      expect(renderedQuestions()).toContain(`历史提问 ${number}`)
    }
    for (let number = 1; number <= 6; number++) {
      expect(renderedAnswers()).toContain(`历史回答 ${number}`)
    }
    expect(renderedAnswers()).toContain(SAVED_REPLY)
  }

  async function sendNextQuestion() {
    await wrapper.get('.chat-textarea').setValue(NEXT_QUESTION)
    await wrapper.get('.send-btn').trigger('click')
    await flushPromises()
  }

  async function closeAndReopen() {
    await wrapper.get('.close-btn').trigger('click')
    expect(wrapper.emitted('update:visible').at(-1)).toEqual([false])
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
  }

  beforeEach(async () => {
    vi.resetAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    auth = useAuthStore()
    auth.user = { id: 22, username: 'cxp', realName: 'cxp 测试用户' }
    auth.permissions = [...LIMITED_PERMISSIONS]
    auth.permissionsLoaded = true
    savedHistory = sevenSavedPairs()
    aiAgentApi.getHistory.mockImplementation(async () => historyPage(savedHistory))
    aiAgentApi.getOperation.mockImplementation(async (operationId) => {
      if (OLD_OPERATIONS.includes(operationId)) throw oldSessionFailure()
      if (operationId === CURRENT_OPERATION) return savedOperation()
      throw new Error('Unexpected operation fixture')
    })
    aiAgentApi.importHistory.mockResolvedValue({ data: { imported: 0, skipped: 0 } })
    aiAgentApi.chat.mockImplementation(async ({ message, clientMessageId }) => {
      const createdAt = new Date().toISOString()
      const pair = [
        { id: '15', role: 'user', content: message, clientMessageId, createdAt },
        { id: '16', role: 'assistant', content: NEXT_REPLY, clientMessageId, createdAt }
      ]
      savedHistory.push(...pair)
      return {
        data: { reply: NEXT_REPLY, historyGeneration: 1, historyMessages: structuredClone(pair) }
      }
    })
    router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }]
    })
    await router.push('/')
    await router.isReady()
  })

  afterEach(() => {
    wrapper?.unmount()
    disposePinia(pinia)
    wrapper = undefined
  })

  it('keeps seven pairs and a new answer after close/reopen while only old previews stop recovering', async () => {
    await mountDialog()
    expect(auth.permissions).not.toContain('*')
    expect(wrapper.findAll('.message-row')).toHaveLength(14)
    expect(aiAgentApi.getOperation.mock.calls.map(([id]) => id)).toEqual([
      ...OLD_OPERATIONS,
      CURRENT_OPERATION
    ])
    expectOriginalQuestions()
    for (const operationId of OLD_OPERATIONS) {
      expect(receiptFor(operationId)).toMatchObject({
        terminal: true,
        confirmationToken: '',
        errorCode: 'OPERATION_SESSION_CHANGED',
        state: { code: 'failed', label: '预览已失效' }
      })
    }
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(true)

    await sendNextQuestion()
    await closeAndReopen()
    await closeAndReopen()
    expect(wrapper.findAll('.message-row')).toHaveLength(16)
    expectOriginalQuestions()
    expect(renderedQuestions()).toContain(NEXT_QUESTION)
    expect(renderedAnswers()).toContain(NEXT_REPLY)
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(true)
    expect(receiptFor(CURRENT_OPERATION).state.code).toBe('draft')
    expect(wrapper.find('.welcome-section').exists()).toBe(false)
    expect(wrapper.find('.history-error').exists()).toBe(false)
    expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(3)
    expect(aiAgentApi.getHistory.mock.calls.every(([params]) => !('beforeId' in params))).toBe(true)
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(4)
    for (const button of wrapper.findAll('.tool-confirm-btn')) {
      expect(button.element.disabled).toBe(true)
      await button.trigger('click')
    }
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('restores saved pairs on a new same-account component without replaying any confirmation', async () => {
    await mountDialog()
    await sendNextQuestion()
    wrapper.unmount()
    wrapper = undefined
    await mountDialog()
    expect(wrapper.findAll('.message-row')).toHaveLength(16)
    expectOriginalQuestions()
    expect(renderedQuestions()).toContain(NEXT_QUESTION)
    expect(renderedAnswers()).toContain(NEXT_REPLY)
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(true)
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(8)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
  })

  it('reloads same-account records after a same-tick permission hydration reset', async () => {
    await mountDialog()
    const reads = aiAgentApi.getHistory.mock.calls.length
    auth.permissionsLoaded = false
    auth.permissionsLoaded = true
    await flushPromises()
    expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(reads + 1)
    expect(wrapper.findAll('.message-row')).toHaveLength(14)
    expectOriginalQuestions()
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(true)
    expect(wrapper.find('.history-error').exists()).toBe(false)
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
  })

  it.each(['old-generation reply', 'AI_HISTORY_CLEARED rejection'])(
    'drops the optimistic question on a late %s after the first history read learns a newer generation',
    async (outcome) => {
      const firstHistory = deferred()
      const pendingChat = deferred()
      const currentRows = refreshedHistory()
      aiAgentApi.getHistory.mockReturnValueOnce(firstHistory.promise)
        .mockResolvedValue(historyPage(currentRows, 2))
      aiAgentApi.chat.mockReturnValueOnce(pendingChat.promise)
      await mountDialog()
      expect(wrapper.vm.historyLoading).toBe(true)
      await sendNextQuestion()
      const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
      expect(renderedQuestions()).toEqual([NEXT_QUESTION])
      expect(wrapper.vm.loading).toBe(true)

      firstHistory.resolve(historyPage(currentRows, 2))
      await flushPromises()
      expect(wrapper.vm.historyLoading).toBe(false)
      expect(renderedQuestions()).toContain(NEXT_QUESTION)
      expect(renderedQuestions()).toContain(currentRows[0].content)
      expect(wrapper.vm.loading).toBe(true)
      if (outcome === 'old-generation reply') {
        pendingChat.resolve({ data: {
          reply: NEXT_REPLY,
          historyGeneration: 1,
          historyMessages: [
            { id: '15', role: 'user', content: NEXT_QUESTION, clientMessageId },
            { id: '16', role: 'assistant', content: NEXT_REPLY, clientMessageId }
          ]
        } })
      } else {
        pendingChat.reject({ response: { status: 409, data: {
          code: 'AI_HISTORY_CLEARED', message: '对话已在另一设备清空'
        } } })
      }
      await flushPromises()

      expect(renderedQuestions()).toEqual([currentRows[0].content])
      expect(renderedAnswers()).toEqual([currentRows[1].content])
      expect(wrapper.vm.messages.some(message => message.clientMessageId === clientMessageId)).toBe(false)
      expect(wrapper.vm.messages.some(message => message.isError)).toBe(false)
      expect(wrapper.vm.loading).toBe(false)
      expect(wrapper.vm.historyLoading).toBe(false)
      expect(wrapper.get('.send-btn').element.disabled).toBe(true)
      await wrapper.get('.chat-textarea').setValue('下一条仍可正常发送的问题')
      expect(wrapper.get('.send-btn').element.disabled).toBe(false)
      expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(2)
      expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
      expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
      expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
    }
  )

  it('keeps a successful same-generation pair when the first history read completes during the chat', async () => {
    const firstHistory = deferred()
    const pendingChat = deferred()
    const currentRows = refreshedHistory()
    aiAgentApi.getHistory.mockReturnValueOnce(firstHistory.promise)
    aiAgentApi.chat.mockReturnValueOnce(pendingChat.promise)
    await mountDialog()
    expect(wrapper.vm.historyLoading).toBe(true)
    await sendNextQuestion()
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    firstHistory.resolve(historyPage(currentRows, 2))
    await flushPromises()
    expect(wrapper.vm.loading).toBe(true)
    pendingChat.resolve({ data: {
      reply: NEXT_REPLY,
      historyGeneration: 2,
      historyMessages: [
        { id: '103', role: 'user', content: NEXT_QUESTION, clientMessageId },
        { id: '104', role: 'assistant', content: NEXT_REPLY, clientMessageId }
      ]
    } })
    await flushPromises()

    expect(wrapper.findAll('.message-row')).toHaveLength(4)
    expect(renderedQuestions()).toEqual([currentRows[0].content, NEXT_QUESTION])
    expect(renderedAnswers()).toEqual([currentRows[1].content, NEXT_REPLY])
    expect(wrapper.vm.messages.filter(message => message.clientMessageId === clientMessageId)).toHaveLength(2)
    expect(wrapper.vm.loading).toBe(false)
    expect(wrapper.vm.historyLoading).toBe(false)
    expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
  })

  it('keeps a live pending chat from automatically recovering or manually submitting its operation', async () => {
    savedHistory = [
      { id: '1', role: 'user', content: '正在新增物料的提问' },
      { id: '2', role: 'assistant', content: 'AI正在处理这条提问', pending: true,
        toolUsed: 'clone_material_and_bom', toolResult: thinPreview(CURRENT_OPERATION) }
    ]
    await mountDialog()
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(false)
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    const activePreview = savedHistory[1]
    savedHistory[1] = { ...activePreview, toolResult: { type: 'operation_pending', success: false, executed: false } }
    await closeAndReopen()
    expect(wrapper.get('.tool-state').text()).toBe('处理中')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    savedHistory[1] = { ...activePreview, pending: false, failed: true }
    await closeAndReopen()
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
    expect(receiptFor(CURRENT_OPERATION).result.executed).toBe(true)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
  })

  it('discards late old-account history and operation results after an account switch', async () => {
    const oldRead = deferred()
    aiAgentApi.getHistory.mockReturnValueOnce(oldRead.promise)
    await mountDialog()
    const originalReadSignal = aiAgentApi.getHistory.mock.calls[0][1].signal
    const nextAccountRows = [
      { id: '101', role: 'user', content: '新账号的问题' },
      { id: '102', role: 'assistant', content: '新账号的回答' }
    ]
    aiAgentApi.getHistory.mockResolvedValue(historyPage(nextAccountRows))
    auth.user = { id: 23, username: 'other_operator', realName: '另一个测试用户' }
    await flushPromises()
    expect(originalReadSignal.aborted).toBe(true)
    oldRead.resolve(historyPage(savedHistory))
    await flushPromises()
    expect(wrapper.findAll('.message-row')).toHaveLength(2)
    expect(renderedQuestions()).toEqual(['新账号的问题'])
    expect(renderedAnswers()).toEqual(['新账号的回答'])
    expect(wrapper.text()).not.toContain('历史提问')
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()

    const oldOperation = deferred()
    auth.user = { id: 22, username: 'cxp', realName: 'cxp 测试用户' }
    aiAgentApi.getHistory.mockResolvedValue(historyPage(savedHistory))
    aiAgentApi.getOperation.mockImplementation((operationId) =>
      OLD_OPERATIONS.includes(operationId)
        ? Promise.reject(oldSessionFailure())
        : oldOperation.promise
    )
    await flushPromises()
    const operationSignal = aiAgentApi.getOperation.mock.calls.find(
      ([id]) => id === CURRENT_OPERATION
    )[1].signal
    aiAgentApi.getHistory.mockResolvedValue(historyPage(nextAccountRows))
    auth.user = { id: 23, username: 'other_operator', realName: '另一个测试用户' }
    await flushPromises()
    expect(operationSignal.aborted).toBe(true)
    oldOperation.resolve(savedOperation())
    await flushPromises()
    expect(wrapper.findAll('.message-row')).toHaveLength(2)
    expect(renderedQuestions()).toEqual(['新账号的问题'])
    expect(renderedAnswers()).toEqual(['新账号的回答'])
    expect(wrapper.text()).not.toContain(SAVED_REPLY)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled()
  })
})
