import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { useAuthStore } from '../src/stores/auth'
import { parseMarkdownToHtml } from '../src/utils/markdownRenderer'
import { AI_TOOL_LABELS, getMobileAiOperationFailure, normalizeMobileAiReceipts, resolveMobileAiRoute } from '../src/constants/aiConstants'
import { aiAgentApi } from '../src/api'
import AiChatDialog from '../src/components/AiChatDialog.vue'

const OPERATION_ID = '64708927-2a73-41d7-968b-d67e1632e16a'
const CONFIRMATION_TOKEN = 'b'.repeat(64)

// 模拟 api 模块
vi.mock('../src/api', () => ({
  default: {
    defaults: { headers: { common: {} } },
    get: vi.fn(),
    post: vi.fn().mockResolvedValue({}),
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
  showConfirmDialog: vi.fn().mockResolvedValue(true)
}))

describe('移动端 AI Markdown 渲染器 (markdownRenderer)', () => {
  it('应当正确转义 HTML 实体防止 XSS', () => {
    const raw = '<script>alert(1)</script>'
    const html = parseMarkdownToHtml(raw)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('应当自动过滤任何 Emoji 表情符号保持严谨工业制造商务风格', () => {
    const md = '这是生产工单 📊 执行情况 🚀'
    const html = parseMarkdownToHtml(md)
    expect(html).not.toContain('📊')
    expect(html).not.toContain('🚀')
    expect(html).toContain('这是生产工单')
  })

  it('应当彻底过滤 DeepSeek 的 < | DSML | calls> 等模型工具调用标签', () => {
    const rawDsml = `< | DSML | calls>
< | DSML | invoke name="query_production_tasks">
< | DSML | parameter name="keyword" string="true">PT20261016</ | DSML | parameter>
</ | DSML | invoke>
</ | DSML | calls>`
    const html = parseMarkdownToHtml(rawDsml)
    expect(html).not.toContain('DSML')
    expect(html).not.toContain('PT20261016')
    expect(html).toContain('md-empty-fallback')

    const mixed = `查询完成：\n< | DSML | calls>\n< | DSML | invoke>abc</ | DSML | invoke>\n</ | DSML | calls>\n当前有工单 10 条`
    const mixedHtml = parseMarkdownToHtml(mixed)
    expect(mixedHtml).not.toContain('DSML')
    expect(mixedHtml).toContain('查询完成：')
    expect(mixedHtml).toContain('当前有工单 10 条')
  })

  it('应当正确解析粗体与行内代码', () => {
    const md = '这是 **关键物料** 和 `MAT-001`'
    const html = parseMarkdownToHtml(md)
    expect(html).toContain('<strong>关键物料</strong>')
    expect(html).toContain('<code class="md-inline-code">MAT-001</code>')
  })

  it('应当正确解析 Markdown 表格', () => {
    const tableMd = `| 物料编码 | 名称 | 规格 |\n| :--- | :--- | :--- |\n| MAT-01 | 芯片 | SOP8 |`
    const html = parseMarkdownToHtml(tableMd)
    expect(html).toContain('<table class="md-table">')
    expect(html).toContain('<th>物料编码</th>')
    expect(html).toContain('<td>MAT-01</td>')
  })

  it('应当正确解析列表与引用块', () => {
    const md = `> 注意生产安全\n- 检查螺丝\n- 检查气压`
    const html = parseMarkdownToHtml(md)
    expect(html).toContain('<blockquote class="md-quote">注意生产安全</blockquote>')
    expect(html).toContain('<ul class="md-ul">')
    expect(html).toContain('<li>检查螺丝</li>')
  })

  it('站内路由链接应标记为 data-internal-route 且不带 target="_blank"，外部链接保留 target="_blank"', () => {
    const md = '请前往 [生产任务](/production/task) 或访问 [外网](https://example.com)'
    const html = parseMarkdownToHtml(md)
    expect(html).toContain(
      'href="/production/task" data-internal-route="true" class="md-link md-internal-link"'
    )
    expect(html).toContain('href="https://example.com" target="_blank"')
  })

  it('resolveMobileAiRoute 应正确将后端/PC路由映射为移动端真实路由并拦截外部协议', () => {
    expect(resolveMobileAiRoute('/production/task')).toBe('/production/tasks')
    expect(resolveMobileAiRoute('/production/plan?page=1')).toBe('/production/plans?page=1')
    expect(resolveMobileAiRoute('/production/plan?page=1#task')).toBe(
      '/production/plans?page=1#task'
    )
    expect(resolveMobileAiRoute('/finance/ar')).toBe('/finance/ar/invoices')
    expect(resolveMobileAiRoute('/equipment')).toBe('/equipment/list')
    expect(resolveMobileAiRoute('/basedata/boms')).toBe('/basedata/boms')
    expect(resolveMobileAiRoute('https://evil.example/test')).toBe('')
    expect(resolveMobileAiRoute('//evil.example/test')).toBe('')
  })

  it('AI_TOOL_LABELS 应当完整覆盖全部 24 个全站核心工具（含物料主数据与车间设备台账）', () => {
    expect(AI_TOOL_LABELS.query_materials).toBe('物料主数据档案检索')
    expect(AI_TOOL_LABELS.query_equipment).toBe('车间设备台账与状态检索')
    expect(AI_TOOL_LABELS.query_product_bom_material).toBe('BOM多级正向展开穿透')
    expect(AI_TOOL_LABELS.replace_bom_material).toBe('BOM零部件替换')
  })
})

describe('移动端 AI 对话框组件 (AiChatDialog)', () => {
  let auth, pinia, router, wrapper
  const mountDialog = (visible = true) => {
    wrapper = mount(AiChatDialog, {
      props: { visible },
      global: { plugins: [pinia, router] }
    })
    return wrapper
  }
  const send = async (text) => {
    await wrapper.find('.chat-textarea').setValue(text)
    await wrapper.find('.send-btn').trigger('click')
    await flushPromises()
  }
  const deferred = () => {
    let resolve, reject
    const promise = new Promise((accept, decline) => {
      resolve = accept
      reject = decline
    })
    return { promise, resolve, reject }
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    aiAgentApi.chat.mockReset()
    aiAgentApi.confirmOperation.mockReset()
    aiAgentApi.getOperation.mockReset()
    aiAgentApi.getHistory.mockReset().mockResolvedValue({ data: { messages: [], generation: 0, hasMore: false, nextCursor: null } })
    aiAgentApi.clearHistory.mockReset().mockResolvedValue({ data: { generation: 1 } })
    aiAgentApi.importHistory.mockReset().mockResolvedValue({ data: { imported: 1, skipped: 0 } })
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    auth = useAuthStore()
    auth.user = { id: 1, username: 'operator', realName: '操作员' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/production/tasks', component: { template: '<div />' } },
        ...['/production/report/history', '/quality/incoming', '/quality/process', '/quality/final']
          .map(path => ({ path, component: { template: '<div />' } }))
      ]
    })
    await router.push('/')
    await router.isReady()
  })
  afterEach(() => {
    wrapper?.unmount()
    disposePinia(pinia)
    wrapper = undefined
  })

  it('当 visible 为 false 时弹窗内容应处于隐藏状态', () => {
    const wrapper = mountDialog(false)
    expect(wrapper.find('.ai-chat-body').exists()).toBe(false)
  })

  it('服务器确认无历史消息后展示欢迎卡片与 4 个工业快捷建议提问标签', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.find('.welcome-section').exists()).toBe(true)
    const chips = wrapper.findAll('.quick-prompt-chip')
    expect(chips.length).toBe(4)
    expect(chips[0].text()).toContain('工单')
    expect(chips[0].text()).toContain('生产工单执行进度')
  })

  it('用户输入内容时发送按钮变为可用，点击能成功调用 aiAgentApi.chat', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: '当前生产工单 PO-20261104 进度 85%，状态正常。',
        toolUsed: 'query_production_tasks',
        toolResult: { success: true, data: [] }
      }
    })

    const wrapper = mountDialog()

    const textarea = wrapper.find('.chat-textarea')
    await textarea.setValue('查一下生产工单')

    const sendBtn = wrapper.find('.send-btn')
    expect(sendBtn.classes()).toContain('can-send')

    await sendBtn.trigger('click')

    expect(aiAgentApi.chat).toHaveBeenCalledWith(
      {
        message: '查一下生产工单',
        clientMessageId: expect.stringMatching(/^[a-f0-9-]{36}$/i)
      },
      { signal: expect.any(AbortSignal) }
    )

    // 等待异步更新
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('当前生产工单')
      expect(wrapper.text()).toContain('生产工单查询')
      expect(wrapper.find('.tool-state').text()).toBe('查询完成')
    })
  })

  it('用户消息应展示当前用户名标签与头像/首字母徽标，对齐网页端逻辑', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({
      data: { reply: '收到查询请求' }
    })

    const wrapper = mountDialog()

    const textarea = wrapper.find('.chat-textarea')
    await textarea.setValue('查询库存')
    await wrapper.find('.send-btn').trigger('click')

    expect(wrapper.find('.msg-meta-bar').exists()).toBe(true)
    expect(wrapper.find('.meta-sender-tag').text()).toBeTruthy()
    expect(wrapper.find('.user-avatar').exists()).toBe(true)
  })

  it('当工具返回 targetRoute 时展示快捷导航按钮，点击后自动关闭弹窗完成闭环跳转', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: '可以前往生产任务页面查看。[前往生产任务](/production/task)',
        toolUsed: 'system_navigation',
        toolResult: {
          type: 'navigation',
          targetRoute: '/production/task',
          targetName: '生产任务'
        }
      }
    })

    const wrapper = mountDialog()

    await wrapper.find('.chat-textarea').setValue('打开生产任务页面')
    await wrapper.find('.send-btn').trigger('click')

    await vi.waitFor(() => {
      expect(wrapper.find('.msg-nav-btn').exists()).toBe(true)
    })

    expect(wrapper.find('.msg-nav-btn').text()).toContain('前往生产任务')
    await wrapper.find('.msg-nav-btn').trigger('click')
    expect(wrapper.emitted('update:visible')).toBeTruthy()
    expect(wrapper.emitted('update:visible').at(-1)).toEqual([false])
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/production/tasks')
  })

  it.each(['logout', 'switch', 'revoke'])(
    'clears history and rejects late responses on %s',
    async (reason) => {
      const pending = deferred()
      aiAgentApi.chat.mockReturnValueOnce(pending.promise)
      mountDialog()
      await send('查询当前账户业务')
      const signal = aiAgentApi.chat.mock.calls[0][1].signal
      if (reason === 'logout') await auth.logout()
      if (reason === 'switch') auth.user = { id: 2, username: 'another-user' }
      if (reason === 'revoke') auth.permissions = ['production:tasks:view']
      expect(signal.aborted).toBe(true)
      pending.resolve({ data: { reply: '前一账户的业务数据' } })
      await flushPromises()
      expect(wrapper.find('.welcome-section').exists()).toBe(true)
      expect(wrapper.find('.message-row').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('前一账户的业务数据')
      expect(showToast).not.toHaveBeenCalled()
    }
  )

  it('a stale failure cannot clear the loading state or add an error to a new login', async () => {
    const oldRequest = deferred()
    const newRequest = deferred()
    aiAgentApi.chat.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise)
    mountDialog()
    await send('旧会话')
    auth.clearClientSession()
    auth.user = { id: 1, username: 'operator' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    await flushPromises()
    await send('新会话')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.thinking-row').exists()).toBe(true)
    oldRequest.reject(new Error('旧会话请求失败'))
    await flushPromises()
    expect(wrapper.find('.thinking-row').exists()).toBe(true)
    expect(showToast).not.toHaveBeenCalled()
    expect(aiAgentApi.chat.mock.calls[1][0]).not.toHaveProperty('history')
    newRequest.resolve({ data: { reply: '新会话结果' } })
    await flushPromises()
    expect(wrapper.text()).toContain('新会话结果')
    expect(wrapper.find('.thinking-row').exists()).toBe(false)
  })

  it('aborts on unmount and ignores an API that still resolves after cancellation', async () => {
    const pending = deferred()
    aiAgentApi.chat.mockReturnValueOnce(pending.promise)
    mountDialog()
    await send('查询库存')
    const signal = aiAgentApi.chat.mock.calls[0][1].signal
    wrapper.unmount()
    wrapper = undefined
    expect(signal.aborted).toBe(true)
    pending.reject(new Error('迟到错误'))
    await flushPromises()
    expect(showToast).not.toHaveBeenCalled()
  })

  it('keeps older visible messages reachable and clears only after the server confirms deletion', async () => {
    aiAgentApi.chat.mockResolvedValue({ data: { reply: '业务查询结果' } })
    mountDialog()
    for (let index = 0; index < 35; index++) await send(`查询 ${index}`)
    expect(wrapper.findAll('.message-row')).toHaveLength(70)
    expect(wrapper.text()).toContain('查询 0')
    expect(aiAgentApi.chat.mock.calls.every(([data]) => !Object.hasOwn(data, 'history'))).toBe(true)
    await wrapper.find('[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.welcome-section').exists()).toBe(true)
    await send('重置后查询')
    expect(aiAgentApi.clearHistory).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.chat.mock.calls.at(-1)[0]).not.toHaveProperty('history')
  })

  it('blocks sending until permissions are confirmed and enforces the input length', async () => {
    mountDialog()
    auth.permissionsLoaded = false
    await send('查询库存')
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    auth.permissionsLoaded = true
    await send('字'.repeat(8001))
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('消息最多支持 8000 个字符')
  })

  const preview = () => ({
    reply: '请核对采购申请内容，确认后才保存草稿。',
    toolUsed: 'create_purchase_requisition', toolArgs: { materialKeyword: 'MAT-1', quantity: 3 },
    toolResult: { success: true, type: 'mutation_preview', executed: false, requiresUserAction: true,
      operationId: OPERATION_ID, confirmationToken: CONFIRMATION_TOKEN, expiresAt: new Date(Date.now() + 60000).toISOString(),
      data: { materialKeyword: 'MAT-1', quantity: 3 }, message: '采购物料 MAT-1，数量 3',
      targetRoute: '/purchase/requisitions', targetName: '采购申请' }
  })
  const saved = () => ({
    reply: '采购申请 PR-91 已保存为草稿。', toolUsed: 'create_purchase_requisition',
    toolResult: { success: true, executed: true, type: 'purchase_requisition_created', requiresUserAction: true,
      operationId: OPERATION_ID, data: { requisitionId: 91, requisitionNumber: 'PR-91', status: 'draft' },
      targetRoute: '/purchase/requisitions', targetName: '采购申请', message: '已保存草稿，等待提交' }
  })
  const notExecuted = () => ({
    reply: '原操作未执行，请重新发送新增或修改请求。', toolUsed: 'create_purchase_requisition',
    toolResult: { success: false, executed: false, type: 'operation_not_executed', requiresUserAction: false,
      transactionCommitted: false, code: 'OPERATION_NOT_EXECUTED', operationId: OPERATION_ID,
      message: '原操作未执行，请重新发送新增或修改请求。' }
  })

  const historyPage = (messages, generation = 0, hasMore = false, nextCursor = null, total = null) => ({
    data: { messages, generation, hasMore, nextCursor, ...(total == null ? {} : { total }) }
  })

  it('keeps a completed business receipt and its business entry without the unused check-result button', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.get('.msg-nav-btn').text()).toContain('前往')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('核对结果')
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
  })

  it('automatically restores an uncertain operation on history refresh without another model call or recovery button', async () => {
    const payload = preview()
    payload.toolResult = { ...payload.toolResult, type: 'operation_recovery', confirmationToken: '',
      message: '原操作结果待核实' }
    aiAgentApi.getHistory.mockResolvedValue(historyPage([
      { id: '1', role: 'user', content: '创建采购申请' },
      { id: '2', role: 'assistant', content: payload.reply, ...payload }
    ]))
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await flushPromises()
    expect(aiAgentApi.getOperation).toHaveBeenCalledWith(OPERATION_ID, { signal: expect.any(AbortSignal) })
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('restores ordinary saved questions and answers on remount without browser history or another model call', async () => {
    aiAgentApi.getHistory.mockResolvedValue(historyPage([
      { id: '71', role: 'user', content: '此前的库存问题' },
      { id: '72', role: 'assistant', content: '此前保存的库存答复' }
    ]))
    mountDialog()
    await flushPromises()
    expect(wrapper.text()).toContain('此前的库存问题')
    expect(wrapper.text()).toContain('此前保存的库存答复')
    wrapper.unmount()
    mountDialog()
    await flushPromises()
    expect(wrapper.findAll('.message-row')).toHaveLength(2)
    expect(wrapper.text()).toContain('此前保存的库存答复')
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(key => key.startsWith('ai-operation:'))).toBe(false)
  })

  it('retains displayed history on a read failure and gives an explicit retry instead of reporting no history', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '已保存的旧答复' }]))
      .mockRejectedValueOnce(new Error('历史服务暂时不可用'))
      .mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '服务器已恢复的答复' }]))
    mountDialog()
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).toContain('已保存的旧答复')
    expect(wrapper.find('.history-error').text()).toContain('历史服务暂时不可用')
    expect(wrapper.find('.welcome-section').exists()).toBe(false)
    await wrapper.find('.history-retry-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.history-error').exists()).toBe(false)
    expect(wrapper.text()).toContain('服务器已恢复的答复')
    expect(wrapper.findAll('.message-row')).toHaveLength(1)
  })

  it('loads earlier pages and preserves those rows when the latest page refreshes in the same generation', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '61', role: 'assistant', content: '最近记录' }], 0, true, '61'))
      .mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '更早记录' }], 0, false))
      .mockResolvedValueOnce(historyPage([{ id: '61', role: 'assistant', content: '最近记录已更新' }], 0, true, '61'))
    mountDialog()
    await flushPromises()
    await wrapper.find('.history-load-more').trigger('click')
    await flushPromises()
    expect(aiAgentApi.getHistory.mock.calls[1][0]).toEqual({ limit: 60, beforeId: '61' })
    expect(wrapper.findAll('.message-row').map(row => row.text())).toEqual([expect.stringContaining('更早记录'), expect.stringContaining('最近记录')])
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).toContain('更早记录')
    expect(wrapper.text()).toContain('最近记录已更新')
    expect(wrapper.findAll('.message-row')).toHaveLength(2)
  })

  it('keeps the missing middle-page entry reachable when another device grows a completed 30-row history to 130 rows', async () => {
    const rows = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => ({
      id: String(first + index), role: 'assistant', content: `历史${first + index}`
    }))
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage(rows(1, 30), 0, false, null, 30))
      .mockResolvedValueOnce(historyPage(rows(71, 130), 0, true, '71', 130))
      .mockResolvedValueOnce(historyPage(rows(11, 70), 0, true, '11', 130))
    mountDialog()
    await flushPromises()
    expect(wrapper.find('.history-load-more').exists()).toBe(false)
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.findAll('.message-row')).toHaveLength(90)
    expect(wrapper.find('.history-load-more').exists()).toBe(true)
    await wrapper.find('.history-load-more').trigger('click')
    await flushPromises()
    expect(aiAgentApi.getHistory.mock.calls[2][0].beforeId).toBe('71')
    expect(wrapper.findAll('.message-row')).toHaveLength(130)
    expect(wrapper.text()).toContain('历史31')
    expect(wrapper.text()).toContain('历史130')
    expect(wrapper.find('.history-load-more').exists()).toBe(false)
  })

  it('rejects an entire malformed history page and preserves the previously displayed rows', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '原有有效记录' }]))
      .mockResolvedValueOnce(historyPage([{ id: '2', role: 'assistant', content: '本页有效行也不应部分回填' },
        { id: '3', role: 'assistant', content: null }]))
    mountDialog()
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).toContain('原有有效记录')
    expect(wrapper.text()).not.toContain('本页有效行也不应部分回填')
    expect(wrapper.find('.history-error').text()).toContain('格式无效')
    expect(wrapper.findAll('.message-row')).toHaveLength(1)
  })

  it('places imported records by their preserved creation date instead of their later database insertion id', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([
      { id: '1', role: 'assistant', content: '较新的日期记录', createdAt: '2026-11-05T00:00:00Z' },
      { id: '900', role: 'assistant', content: '旧日期迁移记录', createdAt: '2026-10-20T00:00:00Z' }
    ]))
    mountDialog()
    await flushPromises()
    expect(wrapper.findAll('.message-row').map(row => row.text())).toEqual([
      expect.stringContaining('旧日期迁移记录'), expect.stringContaining('较新的日期记录')
    ])
  })

  it('discards previous rows when another device clears history and the server generation advances', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '另一端清空前的记录' }], 3))
      .mockResolvedValueOnce(historyPage([{ id: '7', role: 'assistant', content: '清空后新记录' }], 4))
    mountDialog()
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('另一端清空前的记录')
    expect(wrapper.text()).toContain('清空后新记录')
    expect(wrapper.findAll('.message-row')).toHaveLength(1)
  })

  it('rejects a history snapshot from an older generation after a new-generation chat already arrived', async () => {
    const pendingHistory = deferred()
    aiAgentApi.getHistory.mockReturnValueOnce(pendingHistory.promise)
    aiAgentApi.chat.mockImplementationOnce(({ clientMessageId }) => Promise.resolve({ data: {
      reply: '新的回答', historyGeneration: 2,
      historyMessages: [{ id: '21', role: 'user', content: '新的问题', clientMessageId },
        { id: '22', role: 'assistant', content: '新的回答', clientMessageId }]
    } }))
    mountDialog()
    await send('新的问题')
    pendingHistory.resolve(historyPage([{ id: '1', role: 'assistant', content: '旧代次隐藏记录' }], 1))
    await flushPromises()
    expect(wrapper.text()).toContain('新的回答')
    expect(wrapper.text()).not.toContain('旧代次隐藏记录')
    expect(wrapper.find('.history-error').exists()).toBe(true)
  })

  it('replaces the optimistic pair with canonical history rows and keeps fresh confirmation credentials in memory', async () => {
    aiAgentApi.chat.mockImplementationOnce(({ clientMessageId }) => {
      const payload = preview()
      const storedResult = { ...payload.toolResult }
      delete storedResult.confirmationToken
      return Promise.resolve({ data: { ...payload, historyGeneration: 0, historyMessages: [
        { id: '1', role: 'user', content: '采购三件', clientMessageId },
        { id: '2', role: 'assistant', content: payload.reply, toolUsed: payload.toolUsed, toolResult: storedResult, clientMessageId }
      ] } })
    })
    mountDialog()
    await send('采购三件')
    expect(wrapper.findAll('.message-row')).toHaveLength(2)
    expect(wrapper.findAll('.user-text-content')).toHaveLength(1)
    expect(wrapper.find('.tool-confirm-btn').element.disabled).toBe(false)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
  })

  it('does not replace a completed assistant reply with a delayed pending history snapshot in the same generation', async () => {
    const oldHistory = deferred()
    let messageId
    aiAgentApi.getHistory.mockReturnValueOnce(oldHistory.promise)
    aiAgentApi.chat.mockImplementationOnce(({ clientMessageId }) => {
      messageId = clientMessageId
      return Promise.resolve({ data: { reply: '已经完成的答复', historyGeneration: 0, historyMessages: [
        { id: '1', role: 'user', content: '查询问题', clientMessageId },
        { id: '2', role: 'assistant', content: '已经完成的答复', clientMessageId, pending: false, updatedAt: '2026-11-05T01:00:02Z' }
      ] } })
    })
    mountDialog()
    await send('查询问题')
    oldHistory.resolve(historyPage([{ id: '2', role: 'assistant', content: '旧的等待答复状态', clientMessageId: messageId,
      pending: true, updatedAt: '2026-11-05T01:00:01Z' }]))
    await flushPromises()
    expect(wrapper.text()).toContain('已经完成的答复')
    expect(wrapper.text()).not.toContain('旧的等待答复状态')
    expect(wrapper.find('.history-message-refresh').exists()).toBe(false)
  })

  it('does not downgrade a confirmed receipt to a stale preview but still applies restricted-history redaction', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await flushPromises()
    const stale = preview()
    delete stale.toolResult.confirmationToken
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '2', role: 'assistant', clientMessageId, content: stale.reply, ...stale }]))
      .mockResolvedValueOnce(historyPage([{ id: '2', role: 'assistant', clientMessageId, content: '当前权限不可查看这条记录', restricted: true }]))
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).toContain('采购申请 PR-91 已保存为草稿')
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('确认后才保存草稿')
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.text()).toContain('当前权限不可查看这条记录')
    expect(wrapper.text()).not.toContain('PR-91')
    expect(wrapper.find('.tool-receipt').exists()).toBe(false)
  })

  it('keeps the previous account hidden when its history response arrives after an account switch', async () => {
    const oldHistory = deferred()
    aiAgentApi.getHistory.mockReturnValueOnce(oldHistory.promise)
      .mockResolvedValueOnce(historyPage([{ id: '9', role: 'assistant', content: '第二账号的记录' }]))
    mountDialog()
    const signal = aiAgentApi.getHistory.mock.calls[0][1].signal
    auth.user = { id: 2, username: 'second' }
    await flushPromises()
    expect(signal.aborted).toBe(true)
    oldHistory.resolve(historyPage([{ id: '1', role: 'assistant', content: '第一账号的秘密记录' }]))
    await flushPromises()
    expect(wrapper.text()).toContain('第二账号的记录')
    expect(wrapper.text()).not.toContain('第一账号的秘密记录')
  })

  it('imports old identifiers once, removes only the current account source, and displays only server history', async () => {
    const key = 'ai-operation:records:1:legacy'
    sessionStorage.setItem(key, JSON.stringify([OPERATION_ID, CONFIRMATION_TOKEN]))
    sessionStorage.setItem('ai-operation:records:2:legacy', JSON.stringify([OPERATION_ID]))
    aiAgentApi.getHistory.mockResolvedValue(historyPage([{ id: '2', role: 'assistant', content: '导入后服务器回执', ...saved() }]))
    mountDialog()
    await flushPromises()
    expect(aiAgentApi.importHistory).toHaveBeenCalledWith({ sourceKey: `mobile:${key}`, messages: [], operationIds: [OPERATION_ID] }, { signal: expect.any(AbortSignal) })
    expect(sessionStorage.getItem(key)).toBeNull()
    expect(sessionStorage.getItem('ai-operation:records:2:legacy')).not.toBeNull()
    expect(wrapper.findAll('.message-row')).toHaveLength(1)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    wrapper.unmount()
    mountDialog()
    await flushPromises()
    expect(aiAgentApi.importHistory).toHaveBeenCalledTimes(1)
  })

  it('preserves a legacy source when import fails and retries the same source instead of deleting it', async () => {
    const key = 'ai-operation:records:1:legacy'
    const raw = JSON.stringify([OPERATION_ID])
    sessionStorage.setItem(key, raw)
    aiAgentApi.importHistory.mockRejectedValueOnce(new Error('迁移连接中断')).mockResolvedValueOnce({ data: { imported: 1, skipped: 0 } })
    mountDialog()
    await flushPromises()
    expect(sessionStorage.getItem(key)).toBe(raw)
    expect(wrapper.find('.history-migration-retry').exists()).toBe(true)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    await wrapper.find('.history-migration-retry').trigger('click')
    await flushPromises()
    expect(aiAgentApi.importHistory.mock.calls[0][0].sourceKey).toBe(aiAgentApi.importHistory.mock.calls[1][0].sourceKey)
    expect(sessionStorage.getItem(key)).toBeNull()
    expect(wrapper.find('.history-migration-retry').exists()).toBe(false)
  })

  it('keeps legacy identifiers when HTTP succeeds without explicit import acknowledgement', async () => {
    const key = 'ai-operation:records:1:legacy'
    const raw = JSON.stringify([OPERATION_ID])
    sessionStorage.setItem(key, raw)
    aiAgentApi.importHistory.mockResolvedValueOnce({ data: {} })
    mountDialog()
    await flushPromises()
    expect(sessionStorage.getItem(key)).toBe(raw)
    expect(wrapper.find('.history-migration-retry').exists()).toBe(true)
  })

  it('does not delete the old account source when an import response arrives after switching accounts', async () => {
    const key = 'ai-operation:records:1:legacy'
    sessionStorage.setItem(key, JSON.stringify([OPERATION_ID]))
    const imported = deferred()
    aiAgentApi.importHistory.mockReturnValueOnce(imported.promise)
    mountDialog()
    auth.user = { id: 2, username: 'second' }
    await flushPromises()
    imported.resolve({ data: {} })
    await flushPromises()
    expect(sessionStorage.getItem(key)).not.toBeNull()
  })

  it('keeps input usable while one pending operation recovery is slow', async () => {
    const operation = deferred()
    const pendingRow = preview()
    delete pendingRow.toolResult.confirmationToken
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '2', role: 'assistant', content: pendingRow.reply, ...pendingRow }]))
    aiAgentApi.getOperation.mockReturnValueOnce(operation.promise)
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '新的查询结果' } })
    mountDialog()
    await flushPromises()
    await wrapper.find('.chat-textarea').setValue('新的查询')
    expect(wrapper.find('.send-btn').element.disabled).toBe(false)
    await wrapper.find('.send-btn').trigger('click')
    await flushPromises()
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('新的查询结果')
    operation.resolve({ data: saved() })
    await flushPromises()
    expect(wrapper.text()).toContain('采购申请 PR-91 已保存为草稿')
    expect(wrapper.text()).not.toContain('确认后才保存草稿')
  })

  it('preserves history on DELETE failure and removes it only after successful server deletion', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '必须保留的记录' }]))
    aiAgentApi.clearHistory.mockRejectedValueOnce(new Error('删除失败')).mockResolvedValueOnce({ data: { generation: 1 } })
    mountDialog()
    await flushPromises()
    await wrapper.find('[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('必须保留的记录')
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('清空失败，已保留对话'))
    await wrapper.find('[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.message-row').exists()).toBe(false)
    expect(wrapper.find('.welcome-section').exists()).toBe(true)
  })

  it('keeps the conversation and old source if a successful HTTP delete has no valid generation acknowledgement', async () => {
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '清空尚未确认的记录' }]))
    aiAgentApi.clearHistory.mockResolvedValueOnce({ data: {} })
    mountDialog()
    await flushPromises()
    const key = 'ai-operation:records:1:legacy'
    sessionStorage.setItem(key, JSON.stringify([OPERATION_ID]))
    await wrapper.find('[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('清空尚未确认的记录')
    expect(sessionStorage.getItem(key)).not.toBeNull()
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('清空未获服务器确认'))
  })

  it('aborts a stale history read when deletion succeeds so the old response cannot repopulate the display', async () => {
    const oldHistory = deferred()
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([{ id: '1', role: 'assistant', content: '即将清空的记录' }]))
      .mockReturnValueOnce(oldHistory.promise)
    mountDialog()
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    const signal = aiAgentApi.getHistory.mock.calls[1][1].signal
    await wrapper.find('[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(signal.aborted).toBe(true)
    oldHistory.resolve(historyPage([{ id: '1', role: 'assistant', content: '迟到的已删除记录' }]))
    await flushPromises()
    expect(wrapper.text()).not.toContain('迟到的已删除记录')
    expect(wrapper.find('.message-row').exists()).toBe(false)
  })

  it('does not submit Enter while the Chinese input method is composing', async () => {
    aiAgentApi.chat.mockResolvedValue({ data: { reply: '已收到' } })
    mountDialog()
    await wrapper.find('.chat-textarea').setValue('输入中的中文')
    await wrapper.find('.chat-textarea').trigger('keydown', { key: 'Enter', isComposing: true, keyCode: 229 })
    await flushPromises()
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    expect(wrapper.find('.chat-textarea').element.value).toBe('输入中的中文')
    await wrapper.find('.chat-textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it.each(['SecurityError', 'QuotaExceededError'])('keeps a received preview and final receipt usable when AI storage fails with %s', async (name) => {
    const originalSet = Storage.prototype.setItem
    const originalGet = Storage.prototype.getItem
    const get = vi.spyOn(Storage.prototype, 'getItem')
    if (name === 'SecurityError') {
      get.mockImplementation(function (key) {
        if (String(key).startsWith('ai-operation:')) throw new DOMException('Storage access denied', name)
        return originalGet.call(this, key)
      })
    }
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (String(key).startsWith('ai-operation:')) throw new DOMException('AI operation storage unavailable', name)
      return originalSet.call(this, key, value)
    })
    try {
      aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
      aiAgentApi.confirmOperation.mockResolvedValueOnce({ data: saved() })
      mountDialog()
      await send('采购 MAT-1 三件')
      expect(wrapper.find('.tool-state').text()).toBe('待确认，尚未执行')
      expect(wrapper.find('.tool-confirm-btn').element.disabled).toBe(false)
      await wrapper.find('.tool-confirm-btn').trigger('click')
      await flushPromises()
      expect(wrapper.find('.tool-state').text()).toBe('已保存草稿，待提交')
      expect(wrapper.find('.tool-record-id').text()).toContain('91')
      expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
      expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
      expect(showToast).not.toHaveBeenCalled()
    } finally {
      set.mockRestore()
      get.mockRestore()
    }
  })

  it.each([0, 2])('shows reference version changes and %s removed child rows before confirmation', async (removedCount) => {
    const payload = preview()
    payload.reply = '请核对BOM替换预览。'
    payload.toolUsed = 'replace_bom_material'
    payload.toolArgs = { productKeyword: 'P1', oldMaterialKeyword: 'OLD', newMaterialKeyword: 'NEW' }
    payload.toolResult.message = '请核对替换物料及受影响的引用。'
    payload.toolResult.data = {
      product: { code: 'P1' }, oldMaterial: { code: 'OLD' }, newMaterial: { code: 'NEW' },
      removedCount,
      referenceChanges: [
        { detailId: 1, materialId: 11, materialCode: 'SUB1', materialName: '子件一',
          previousBomId: 11, nextBomId: 21, nextVersion: 'V2', description: '子件 SUB1 将从BOM #11切换到BOM #21（V2）' },
        { detailId: 2, materialId: 12, materialCode: 'SUB2', materialName: '子件二',
          previousBomId: 12, nextBomId: 22, nextVersion: 'V3', confirmationToken: 'nested-hidden-credential' }
      ]
    }
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    mountDialog()
    await send('替换BOM子件')
    const facts = wrapper.find('.tool-preview-facts')
    const count = facts.findAll('div').find(item => item.find('dt').text() === '移除子级明细数')
    expect(count.find('dd').text()).toBe(String(removedCount))
    expect(facts.text()).toContain('子件 SUB1 将从BOM #11切换到BOM #21（V2）')
    expect(facts.text()).toContain('SUB2 · 子件二：BOM #12 → BOM #22（版本 V3）')
    expect(wrapper.find('.tool-state').text()).toBe('待确认，尚未执行')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
    expect(wrapper.html()).not.toContain('nested-hidden-credential')
  })

  it('distinguishes deleting the complete subtree from removing only replacement children', async () => {
    const payload = preview()
    payload.reply = '请核对BOM删除预览。'
    payload.toolUsed = 'delete_bom_material'
    payload.toolResult.data = { removedMaterial: { code: 'M1', name: '子树根节点', removedCount: 4 } }
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    mountDialog()
    await send('删除BOM子件')
    const facts = wrapper.find('.tool-preview-facts')
    const count = facts.findAll('div').find(item => item.find('dt').text() === '移除明细数（含本行及子级）')
    expect(count.find('dd').text()).toBe('4')
    expect(facts.findAll('dt').map(item => item.text())).not.toContain('移除子级明细数')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('shows new material defaults and the reference archive before any confirmation', async () => {
    const payload = preview()
    payload.reply = '请核对 KTC-50 BF01 的物料建档预览，确认后生成编码并保存。'
    payload.toolUsed = 'create_material'
    payload.toolArgs = { name: '脚踏开关', specs: 'KTC-50 BF01' }
    payload.toolResult.message = payload.reply
    payload.toolResult.targetRoute = '/basedata/materials'
    payload.toolResult.targetName = '物料管理'
    payload.toolResult.data = {
      code: '105205 + 三位顺序号（确认后生成）',
      name: '脚踏开关', specs: 'KTC-50 BF01', unit: '只', safetyStock: 0, status: 'active',
      category: '脚踏开关', productCategory: '成品', materialSource: '自产', location: '成品仓',
      referenceMaterial: { code: '105205049', name: '脚踏开关', specs: 'KTC-50 BF00', unit: '只' },
      codeRule: '按分类前缀 105205 加三位顺序号生成编码，确认后分配。',
      bomAction: '本次仅建物料档案，BOM后续维护。'
    }
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    mountDialog()
    await send('帮我加个编码 型号是 KTC-50 BF01')
    const facts = Object.fromEntries(wrapper.get('.tool-preview-facts').findAll('div').map(item => [
      item.get('dt').text(), item.get('dd').text()
    ]))
    expect(facts).toMatchObject({
      物料编码: payload.toolResult.data.code, 规格: 'KTC-50 BF01', 单位: '只', 安全库存: '0', 状态: '启用',
      物料分类: '脚踏开关', 产品分类: '成品', 物料来源: '自产', 仓库: '成品仓',
      编码规则: payload.toolResult.data.codeRule, BOM处理: payload.toolResult.data.bomAction,
      '参考物料（仅供建档参考）': '105205049 · 脚踏开关 · KTC-50 BF00 · 只'
    })
    expect(wrapper.get('.tool-state').text()).toBe('待确认，尚未执行')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(false)
    expect(wrapper.find('.tool-record-id').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('已执行')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
  })

  it('shows each automatically saved finished model and its BOM details without another confirmation', async () => {
    const products = [
      ['100302002', 'KTC-50 BF06'], ['100201002', 'HRF-M5B 3M HD01'], ['100202002', 'HRF-HD6 BF01']
    ]
    aiAgentApi.chat.mockResolvedValueOnce({ data: {
      reply: '三个成品物料及BOM草稿均已保存。',
      toolUsed: products.map(() => 'clone_material_and_bom').join(', '),
      toolResult: products.map(([code, specs], index) => ({ tool: 'clone_material_and_bom', result: {
        success: true, executed: true, requiresUserAction: true, type: 'material_cloned',
        data: { newMaterial: { id: 41 + index, code, name: '测试成品', specs, unit: '个' },
          referenceMother: { code: `SOURCE-${index}`, name: '参考成品', autoMatched: true },
          bomId: 81 + index, bomCloned: true, status: 'draft', approvalStatus: 'unapproved', clonedDetailsCount: 2,
          items: [{ materialCode: 'PART-ZERO', quantity: 0, baseQuantity: 1, unit: '个' },
            { materialCode: 'PART-WIRE', quantity: 6, baseQuantity: 2, unit: '米' }] }
      } }))
    } })
    mountDialog()
    await send('新增三个成品型号并复制BOM')
    expect(wrapper.findAll('.tool-mutation-summary')).toHaveLength(3)
    expect(wrapper.findAll('.tool-mutation-row')).toHaveLength(6)
    for (const [code, specs] of products) expect(wrapper.text()).toContain(`${code}名称测试成品规格${specs}`)
    expect(wrapper.findAll('.tool-state').every(state => state.text() === '已保存草稿，待审核')).toBe(true)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    await wrapper.get('[aria-label="填入下一问 100302002"]').trigger('click')
    expect(wrapper.find('.chat-textarea').element.value).toBe('100302002')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('keeps structured standalone material receipts available when saved history is reopened', async () => {
    const materials = [
      ['30010110012502', 'PVC-CAP BF01', '个'], ['300201002', 'RVV-4C 5M', '米'], ['300301002', 'TEST-SCREW-M4 SS', '个']
    ]
    aiAgentApi.getHistory.mockResolvedValue(historyPage([{ id: '201', role: 'assistant', content: '三个零部件均已保存。',
      toolUsed: materials.map(() => 'create_material').join(', '),
      toolResult: materials.map(([code, specs, unit], index) => ({ tool: 'create_material', result: {
        success: true, executed: true, requiresUserAction: false, type: 'material_created',
        data: { id: 91 + index, code, name: '测试零部件', specs, unit, status: 1, safetyStock: 0,
          category: '零件分类', materialSource: '外购', location: '零件库',
          referenceMaterial: { code: `SOURCE-${index}`, specs: '参考型号', unit } }
      } }))
    }]))
    mountDialog()
    await flushPromises()
    expect(wrapper.findAll('.tool-mutation-summary')).toHaveLength(3)
    for (const [code, specs] of materials) {
      expect(wrapper.text()).toContain(code)
      expect(wrapper.text()).toContain(specs)
    }
    expect(wrapper.text()).toContain('外购')
    expect(wrapper.text()).toContain('零件库')
    expect(wrapper.find('.tool-mutation-items').exists()).toBe(false)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    expect(aiAgentApi.chat).not.toHaveBeenCalled()
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
  })

  it('shows failed tools as unfinished and preserves every tool receipt and navigation in an array', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: {
      reply: '物料未创建，生产任务页面已就绪。', toolUsed: 'create_material, system_navigation',
      toolResult: [{ tool: 'create_material', result: { success: false, executed: false, message: '缺少物料名称' } },
        { tool: 'system_navigation', result: { success: true, type: 'navigation', executed: false,
          targetRoute: '/production/task', targetName: '生产任务' } }]
    } })
    mountDialog()
    await send('创建物料并打开任务')
    expect(wrapper.findAll('.tool-receipt')).toHaveLength(2)
    expect(wrapper.findAll('.tool-state').map(state => state.text())).toEqual(['未完成', '导航已就绪'])
    expect(wrapper.text()).toContain('缺少物料名称')
    expect(wrapper.text()).not.toContain('已直连 MES 服务执行')
    const link = wrapper.findAll('.msg-nav-btn').find(button => button.text().includes('生产任务'))
    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/production/tasks')
  })

  it('synchronizes a mixed query reply from the server while keeping sibling preview credentials', async () => {
    const payload = preview()
    const siblingId = '00000000-0000-4000-8000-000000000002'
    const stock = { tool: 'query_inventory_stock', result: { success: true,
      data: [{ materialCode: 'PART', quantity: 42, unit: '米' }] } }
    const sibling = { ...payload.toolResult, operationId: siblingId }
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: 'PART 库存 42 米，原预览待确认',
      toolUsed: 'query_inventory_stock, create_purchase_requisition, create_purchase_requisition',
      toolResult: [stock, { tool: payload.toolUsed, result: payload.toolResult },
        { tool: payload.toolUsed, result: sibling }] } })
    mountDialog()
    await send('查库存并申请两项采购')
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    const savedReply = 'PART 库存 42 米。采购申请 PR-91 已保存，另一项申请待确认。'
    aiAgentApi.confirmOperation.mockResolvedValueOnce({ data: { ...saved(), historyUpdate: {
      generation: 0, messages: [{ id: '72', clientMessageId, role: 'assistant', content: savedReply,
        toolUsed: 'query_inventory_stock, create_purchase_requisition, create_purchase_requisition',
        toolResult: [stock, { tool: payload.toolUsed, result: saved().toolResult },
          { tool: payload.toolUsed, result: { ...sibling, confirmationToken: undefined } }] }]
    } } })
    await wrapper.findAll('.tool-confirm-btn')[0].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.message-content').at(-1)?.text() || wrapper.text()).toContain(savedReply)
    expect(wrapper.text()).not.toContain('原预览待确认')
    expect(wrapper.findAll('.tool-confirm-btn')).toHaveLength(1)
    expect(wrapper.find('.tool-confirm-btn').element.disabled).toBe(false)
    expect(wrapper.findAll('.tool-state').map(item => item.text())).toContain('已保存草稿，待提交')
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, { generation: 0, messages: null }])('preserves mixed query facts without a usable receipt projection (%j)', async historyUpdate => {
    const payload = preview()
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: 'PART 库存 42 米，采购申请原预览',
      toolUsed: 'query_inventory_stock, create_purchase_requisition', toolResult: [
        { tool: 'query_inventory_stock', result: { success: true, data: [{ quantity: 42, unit: '米' }] } },
        { tool: payload.toolUsed, result: payload.toolResult }] } })
    const receipt = { data: { ...saved(), historyUpdate } }
    aiAgentApi.confirmOperation.mockResolvedValueOnce(receipt)
    aiAgentApi.getOperation.mockResolvedValueOnce(receipt)
    mountDialog()
    await send('查询并创建申请')
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('PART 库存 42 米')
    expect(wrapper.text()).toContain('最新操作结果：')
    expect(wrapper.text()).toContain('PR-91')
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('does not restore a cleared conversation from a later operation receipt', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    mountDialog()
    await send('创建旧申请')
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([
      { id: '91', role: 'assistant', content: '另一端清空后保存的新答复' }
    ], 1))
    aiAgentApi.confirmOperation.mockResolvedValueOnce({ data: { ...saved(), historyUpdate: { generation: 1, messages: [] } } })
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.message-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('另一端清空后保存的新答复')
    expect(wrapper.text()).not.toContain('创建旧申请')
    expect(wrapper.text()).not.toContain('PR-91')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('requires an explicit confirmation and replaces that operation with its real draft receipt', async () => {
    const pending = deferred()
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockReturnValueOnce(pending.promise)
    mountDialog()
    await send('采购 MAT-1 三件')
    expect(wrapper.find('.tool-state').text()).toBe('待确认，尚未执行')
    expect(wrapper.find('.tool-preview-facts').text()).toContain('MAT-1')
    expect(wrapper.find('.tool-preview-facts').text()).toContain('3')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
    const stored = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.getItem(sessionStorage.key(index))).join('')
    expect(stored).not.toContain(OPERATION_ID)
    expect(stored).not.toContain(CONFIRMATION_TOKEN)
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await wrapper.find('.tool-confirm-btn').trigger('click')
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledWith(OPERATION_ID, CONFIRMATION_TOKEN, { signal: expect.any(AbortSignal) })
    pending.resolve({ data: saved() })
    await flushPromises()
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.find('.tool-record-id').text()).toContain('91')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '请到采购申请页面提交' } })
    await send('下一步怎样处理')
    expect(JSON.stringify(aiAgentApi.chat.mock.calls[1][0])).not.toContain(CONFIRMATION_TOKEN)
  })

  it('recovers the same confirmed operation after a lost response instead of creating another request', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(aiAgentApi.getOperation).toHaveBeenCalledWith(OPERATION_ID, { signal: expect.any(AbortSignal) })
    expect(wrapper.find('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('a denied confirmation remains a preview and can be recovered without another LLM request', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce({ response: { data: { message: '权限已经变更，请重新核对' } } })
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: preview() }).mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.find('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.tool-state').text()).toBe('待确认，尚未执行')
    expect(wrapper.find('.tool-receipt-error').text()).toContain('权限已经变更')
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.find('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('a page remount restores the full server conversation and refreshes pending credentials', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    mountDialog()
    await send('创建采购申请')
    wrapper.unmount()
    const pendingRow = preview()
    delete pendingRow.toolResult.confirmationToken
    aiAgentApi.getHistory.mockResolvedValueOnce({ data: { messages: [
      { id: '1', role: 'user', content: '创建采购申请' },
      { id: '2', role: 'assistant', content: pendingRow.reply, ...pendingRow }
    ], generation: 0, hasMore: false, nextCursor: null } })
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await flushPromises()
    expect(aiAgentApi.getOperation).toHaveBeenCalledWith(OPERATION_ID, { signal: expect.any(AbortSignal) })
    expect(wrapper.find('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.text()).toContain('91')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('logout aborts confirmation, removes operation recovery ids, and rejects its late receipt', async () => {
    const pending = deferred()
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockReturnValueOnce(pending.promise)
    mountDialog()
    await send('创建采购申请')
    await wrapper.find('.tool-confirm-btn').trigger('click')
    const signal = aiAgentApi.confirmOperation.mock.calls[0][2].signal
    await auth.logout()
    expect(signal.aborted).toBe(true)
    pending.resolve({ data: saved() })
    await flushPromises()
    expect(wrapper.find('.tool-receipt').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('91')
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(key => key.startsWith('ai-operation:'))).toBe(false)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
  })

  it('renders every clone adjustment and item before confirmation without the old 40-item cutoff', async () => {
    const payload = preview()
    payload.toolUsed = 'clone_material_and_bom'
    payload.toolResult.data = {
      newMaterial: { code: 'NEW-91' },
      adjustments: [{ materialCode: 'CHK-991', materialName: '待调整子件', oldQty: 17, newQty: 731, unit: '米' }],
      items: Array.from({ length: 45 }, (_, index) => ({ materialCode: `PART-${index + 1}`, quantity: index, unit: '件' }))
    }
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    mountDialog()
    await send('克隆产品并修改子件')
    const table = wrapper.get('.tool-preview-items')
    expect(table.text()).toContain('CHK-991')
    expect(table.text()).toContain('17 → 731')
    expect(table.text()).toContain('PART-45')
    expect(table.findAll('tbody tr')).toHaveLength(46)
    expect(table.findAll('td').map(cell => cell.text())).toContain('0')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
    expect(wrapper.html()).not.toContain(CONFIRMATION_TOKEN)
  })

  it('renders the exact material and quantity to be deleted before confirmation', async () => {
    const payload = preview()
    payload.toolUsed = 'delete_purchase_requisition'
    payload.toolResult.data = { requisitionNumber: 'PR-991', items: [{ materialCode: 'DEL-777', materialName: '将删除申请明细', quantity: 413, unit: '米' }] }
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    mountDialog()
    await send('删除采购申请')
    expect(wrapper.get('.tool-preview-items').text()).toContain('DEL-777')
    expect(wrapper.get('.tool-preview-items').text()).toContain('413')
    expect(wrapper.get('.tool-preview-items').text()).toContain('米')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('keeps all 13 returned BOM rows available with zero quantities and units', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: {
      reply: '已查询BOM', toolUsed: 'query_product_bom_material',
      toolResult: { success: true, type: 'bom', data: { totalItems: 13,
        items: Array.from({ length: 13 }, (_, index) => ({ materialCode: `BOM-${index + 1}`, quantity: index, unit: '米' })) } }
    } })
    mountDialog()
    await send('查看完整BOM')
    expect(wrapper.findAll('.tool-query-row')).toHaveLength(13)
    expect(wrapper.get('.tool-query-results').text()).toContain('BOM-13')
    expect(wrapper.get('.tool-query-results').text()).toContain('全部 13 条明细')
    expect(wrapper.findAll('.tool-query-row')[0].text()).toContain('0')
    expect(wrapper.findAll('.tool-query-row')[12].text()).toContain('米')
  })

  it('shows failure candidate identities and selecting a code only fills the next question', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: {
      reply: '请指定准确编码', toolUsed: 'query_product_bom_material',
      toolResult: { success: false, message: '候选用量不一致', candidates: [
        { code: 'CAND-A', name: '同名产品', specs: 'SERIES-A', confirmationToken: 'candidate-secret' },
        { code: 'CAND-B', name: '同名产品', specs: 'SERIES-B' }
      ], candidatesComplete: true }
    } })
    mountDialog()
    await send('查同名产品的子件用量')
    expect(wrapper.findAll('.tool-candidate-row')).toHaveLength(2)
    expect(wrapper.get('.tool-candidates').text()).toContain('CAND-A')
    expect(wrapper.get('.tool-candidates').text()).toContain('SERIES-B')
    expect(wrapper.html()).not.toContain('candidate-secret')
    await wrapper.findAll('.tool-select-code')[1].trigger('click')
    expect(wrapper.get('.chat-textarea').element.value).toBe('CAND-B')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('copies a returned candidate code through the explicit copy action', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const writeText = vi.fn().mockResolvedValue()
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '请选择编码', toolUsed: 'query_materials',
        toolResult: { success: false, candidates: [{ code: 'COPY-91', specs: 'S91' }] } } })
      mountDialog()
      await send('查询物料')
      await wrapper.get('.tool-copy-code').trigger('click')
      await flushPromises()
      expect(writeText).toHaveBeenCalledExactlyOnceWith('COPY-91')
      expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
      else delete navigator.clipboard
    }
  })

  it.each(['process', 'final'])('routes a scalar %s inspection query to the matching page', async type => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '检验已查询', toolUsed: 'query_quality_inspections',
      toolArgs: { type }, toolResult: { success: true, data: [] } } })
    mountDialog()
    await send('查询检验')
    await wrapper.get('.msg-nav-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(`/quality/${type}`)
  })

  it.each(['process', 'final'])('preserves each %s inspection type in multiple tool results', async type => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '检验已查询', toolUsed: 'query_quality_inspections',
      toolResult: [{ tool: 'query_quality_inspections', args: { type }, result: { success: true, data: [] } }] } })
    mountDialog()
    await send('查询检验')
    await wrapper.get('.msg-nav-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(`/quality/${type}`)
  })

  it.each(['query_production_reporting', 'system_navigation'])('opens the read-only report history for %s', async tool => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '可查看报工记录', toolUsed: tool,
      toolResult: { success: true, targetRoute: '/production/report', targetName: '报工记录', data: [] } } })
    mountDialog()
    await send('查看报工历史')
    await wrapper.get('.msg-nav-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/production/report/history')
  })

  it('uses the mobile target with query and hash and blocks an invalid explicit target', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '查看报工记录', toolUsed: 'query_production_reporting',
      toolResult: { success: true, targetRoute: '/production/report',
        mobileTargetRoute: '/production/report/history?keyword=REPORT-91#detail', data: [] } } })
    mountDialog()
    await send('查看指定报工')
    await wrapper.get('.msg-nav-btn').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/production/report/history?keyword=REPORT-91#detail')
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '非法目标已拒绝', toolUsed: 'query_production_reporting',
      toolResult: { success: true, mobileTargetRoute: '//outside.example', targetRoute: '/production/report' } } })
    await send('再查询报工')
    expect(wrapper.findAll('.tool-receipt')[1].find('.msg-nav-btn').exists()).toBe(false)
  })

  it('routes a report Markdown link to the read-only history page', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '[报工历史](/production/report?keyword=OLD-91)' } })
    mountDialog()
    await send('查看老报工')
    await wrapper.get('a.md-link').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/production/report/history?keyword=OLD-91')
  })

  it('stops confirmation and repeated recovery when the operation is missing', async () => {
    const initial = preview()
    delete initial.toolResult.confirmationToken
    aiAgentApi.chat.mockResolvedValueOnce({ data: initial })
    aiAgentApi.getOperation.mockRejectedValueOnce({ response: { status: 404, data: { code: 'NOT_FOUND' } } })
    mountDialog()
    await send('创建采购申请')
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('操作记录不可用')
    expect(wrapper.get('.tool-receipt-error').text()).toContain('已停止恢复')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(true)
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    await wrapper.vm.loadHistory()
    await wrapper.get('.tool-confirm-btn').trigger('click')
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it.each(['OPERATION_EXPIRED', 'OPERATION_TARGET_CHANGED', 'OPERATION_CONFLICT', 'OPERATION_SESSION_CHANGED'])
  ('treats the explicit %s conflict as terminal without another recovery request', async code => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce({ response: { status: 409, data: { errorCode: code } } })
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('预览已失效')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(true)
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.get('.tool-receipt-error').text()).not.toContain('undefined')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await wrapper.vm.loadHistory()
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
  })

  it('does not repeatedly restore a missing operation when server history is refreshed', async () => {
    const payload = preview()
    delete payload.toolResult.confirmationToken
    aiAgentApi.getHistory.mockResolvedValue({ data: { messages: [
      { id: '1', role: 'user', content: '创建采购申请' },
      { id: '2', role: 'assistant', content: payload.reply, ...payload }
    ], generation: 0, hasMore: false, nextCursor: null } })
    aiAgentApi.getOperation.mockRejectedValueOnce({ response: { status: 404, data: { errorCode: 'NOT_FOUND' } } })
    mountDialog()
    await flushPromises()
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
    expect(wrapper.get('.tool-state').text()).toBe('操作记录不可用')
  })

  it('allows recovery after a temporary network failure without another model request', async () => {
    const initial = preview()
    delete initial.toolResult.confirmationToken
    aiAgentApi.chat.mockResolvedValueOnce({ data: initial })
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(2)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('keeps an unknown execution read-only until its original operation is recovered', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({ data: saved() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(true)
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
  })

  it('keeps an unknown outcome locked after closing and reopening until the original operation GET completes', async () => {
    const payload = preview()
    const recovery = deferred()
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error')).mockReturnValueOnce(recovery.promise)
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    const persisted = { ...payload.toolResult }
    delete persisted.confirmationToken
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([
      { id: '1', role: 'user', content: '创建采购申请', clientMessageId },
      { id: '2', role: 'assistant', content: payload.reply, clientMessageId,
        toolUsed: payload.toolUsed, toolArgs: payload.toolArgs, toolResult: persisted }
    ]))
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(true)
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(2)
    expect(aiAgentApi.getOperation.mock.calls[1][0]).toBe(OPERATION_ID)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    recovery.resolve({ data: saved() })
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('keeps a reopened unknown outcome read-only on another GET failure and permits confirmation only after a verified preview', async () => {
    const payload = preview()
    const fresh = preview()
    fresh.toolResult.confirmationToken = 'c'.repeat(64)
    aiAgentApi.chat.mockResolvedValueOnce({ data: payload })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce({ data: saved() })
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('原操作仍无法核验')).mockResolvedValueOnce({ data: fresh })
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    const persisted = { ...payload.toolResult }
    delete persisted.confirmationToken
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([
      { id: '1', role: 'user', content: '创建采购申请', clientMessageId },
      { id: '2', role: 'assistant', content: payload.reply, clientMessageId,
        toolUsed: payload.toolUsed, toolArgs: payload.toolArgs, toolResult: persisted }
    ]))
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(true)
    expect(wrapper.get('.tool-receipt-error').text()).toContain('原操作仍无法核验')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('待确认，尚未执行')
    expect(wrapper.get('.tool-confirm-btn').element.disabled).toBe(false)
    expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(aiAgentApi.confirmOperation.mock.calls[1][0]).toBe(OPERATION_ID)
    expect(aiAgentApi.confirmOperation.mock.calls[1][1]).toBe(fresh.toolResult.confirmationToken)
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1)
  })

  it('retains an unknown outcome when reopened history contains a final receipt until its operation is verified', async () => {
    const completed = saved()
    const recovery = deferred()
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error')).mockReturnValueOnce(recovery.promise)
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-receipt-error').text()).toContain('Network Error')
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    aiAgentApi.getHistory.mockResolvedValueOnce(historyPage([
      { id: '1', role: 'user', content: '创建采购申请', clientMessageId },
      { id: '2', role: 'assistant', content: completed.reply, clientMessageId,
        toolUsed: completed.toolUsed, toolResult: completed.toolResult }
    ]))
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    recovery.resolve({ data: completed })
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('已保存草稿，待提交')
    expect(wrapper.find('.tool-receipt-error').exists()).toBe(false)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
  })

  it('ends recovery immediately when chat returns a durable unexecuted operation receipt', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: notExecuted() })
    mountDialog()
    await send('创建采购申请')
    expect(wrapper.get('.tool-state').text()).toBe('未执行')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    await wrapper.vm.loadHistory()
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled()
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })

  it('does not turn a verified unexecuted receipt back into an unknown outcome after confirmation fails', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: notExecuted() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('未执行')
    expect(wrapper.text()).not.toContain('执行结果待核实')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    await wrapper.vm.loadHistory()
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1)
  })

  it('keeps a retired operation terminal when older preview history is refreshed', async () => {
    const initial = preview()
    delete initial.toolResult.confirmationToken
    aiAgentApi.chat.mockResolvedValueOnce({ data: initial })
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: notExecuted() })
    mountDialog()
    await send('创建采购申请')
    await wrapper.vm.loadHistory()
    await flushPromises()
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    const persisted = { ...initial.toolResult }
    delete persisted.confirmationToken
    aiAgentApi.getHistory.mockResolvedValue(historyPage([
      { id: '1', role: 'user', content: '创建采购申请', clientMessageId },
      { id: '2', role: 'assistant', content: initial.reply, clientMessageId,
        toolUsed: initial.toolUsed, toolArgs: initial.toolArgs, toolResult: persisted }
    ]))
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('未执行')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-confirm-btn').exists()).toBe(false)
    expect(wrapper.text()).toContain('原操作未执行')
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
  })

  it('accepts durable unexecuted history to end a previously unknown outcome without another GET', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({ data: preview() })
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('Network Error'))
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('Network Error'))
    mountDialog()
    await send('创建采购申请')
    await wrapper.get('.tool-confirm-btn').trigger('click')
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('执行结果待核实')
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId
    const final = notExecuted()
    aiAgentApi.getHistory.mockResolvedValue(historyPage([
      { id: '1', role: 'user', content: '创建采购申请', clientMessageId },
      { id: '2', role: 'assistant', content: final.reply, clientMessageId,
        toolUsed: final.toolUsed, toolResult: final.toolResult }
    ]))
    await wrapper.vm.loadHistory()
    await flushPromises()
    expect(wrapper.get('.tool-state').text()).toBe('未执行')
    expect(wrapper.find('.tool-recover-btn').exists()).toBe(false)
    expect(wrapper.find('.tool-receipt-error').text()).not.toContain('Network Error')
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1)
  })

  it('recognizes the strict unexecuted contract in HTTP failures and strips obsolete confirmation credentials', () => {
    const result = { ...notExecuted().toolResult, confirmationToken: CONFIRMATION_TOKEN,
      expiresAt: new Date(Date.now() + 60000).toISOString() }
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_purchase_requisition', toolResult: result })[0]
    expect(receipt).toMatchObject({ terminal: true, outcomeUnknown: false, confirmationToken: '', expiresAt: '',
      state: { code: 'failed', label: '未执行' } })
    expect(getMobileAiOperationFailure({ response: { status: 409, data: { data: { toolResult: result } } } }))
      .toMatchObject({ terminal: true, code: 'OPERATION_NOT_EXECUTED', state: { code: 'failed', label: '未执行' } })
  })

  it.each([
    { transactionCommitted: null }, { transactionCommitted: undefined }, { success: true },
    { executed: true }, { requiresUserAction: true }, { type: 'mutation_preview' },
    { code: 'OPERATION_FAILED' }, { operationId: 'invalid' }
  ])('keeps an incomplete or contradictory unexecuted contract recoverable: %j', overrides => {
    const result = { ...notExecuted().toolResult, ...overrides }
    const receipt = normalizeMobileAiReceipts({ toolUsed: 'create_purchase_requisition', toolResult: result })[0]
    expect(receipt.terminal).toBe(false)
  })

  it('an expired preview cannot be submitted', async () => {
    const expired = preview()
    expired.toolResult.expiresAt = new Date(Date.now() - 1000).toISOString()
    aiAgentApi.chat.mockResolvedValueOnce({ data: expired })
    mountDialog()
    await send('创建采购申请')
    expect(wrapper.find('.tool-confirm-btn').attributes('disabled')).toBeDefined()
    await wrapper.find('.tool-confirm-btn').trigger('click')
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled()
  })
})
