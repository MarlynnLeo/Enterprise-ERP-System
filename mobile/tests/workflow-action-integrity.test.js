import { reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { showConfirmDialog, showToast, NavBar, Tabs, Tab, PullRefresh, List, Button, Empty, Popup, Cell, Steps, Step, Dialog, Field } from 'vant'
import Approvals from '@/views/workflow/Approvals.vue'
import { permission } from '@/directives/permission'

const state = vi.hoisted(() => ({ route: null, auth: null,
  router: { replace: vi.fn(), back: vi.fn() },
  api: Object.fromEntries(['getMyPending', 'getMyInitiated', 'getInstanceById', 'approveNode', 'withdrawWorkflow'].map(name => [name, vi.fn()]))
}))
vi.mock('@/api/modules/workflow', () => ({ workflowApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => state.router }))
vi.mock('vant', async original => ({ ...await original(), showConfirmDialog: vi.fn(), showToast: vi.fn(), showSuccessToast: vi.fn() }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const pendingRow = (id = 11, instanceId = 101) => ({ id, instanceId, title: '采购审批' + instanceId, status: 'in_progress', instanceStatus: 'in_progress', businessType: 'purchase_order' })
const page = list => ({ data: { list, total: list.length } })
let wrapper
beforeEach(() => {
  state.route = reactive({ path: '/workflow/approvals', query: {} })
  state.auth = reactive({ user: { id: 7 }, permissionsLoaded: true, allowed: true,
    hasPermission() { return this.allowed }, hasChildPermission: () => false })
  Object.values(state.api).forEach(fn => fn.mockReset().mockResolvedValue({ data: {} }))
  state.api.getMyPending.mockResolvedValue(page([pendingRow()]))
  state.api.getMyInitiated.mockResolvedValue(page([{ id: 201, title: '我发起的', status: 'in_progress' }]))
  state.api.getInstanceById.mockImplementation(async id => ({ data: { id: Number(id), title: '详情' + id, nodes: [] } }))
  state.router.replace.mockReset().mockResolvedValue(undefined)
  showConfirmDialog.mockReset().mockResolvedValue(true); showToast.mockReset()
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined; document.body.innerHTML = '' })
const open = async () => {
  wrapper = mount(Approvals, { attachTo: document.body, global: { plugins: [NavBar, Tabs, Tab, PullRefresh, List, Button, Empty, Popup, Cell, Steps, Step, Dialog, Field], directives: { permission }, mocks: { $router: state.router } } })
  await flushPromises()
  return wrapper.vm
}
const visibleButton = text => wrapper.findAll('button').find(item => item.text().trim() === text && item.isVisible())
const clickTab = async label => {
  const tab = wrapper.findAll('[role="tab"]').find(item => item.text().trim() === label)
  expect(tab).toBeDefined(); await tab.trigger('click'); await flushPromises()
}

describe('real Vant workflow actions with isolated transport', () => {
  test('a previous tab response cannot populate the new tab', async () => {
    const old = deferred(); state.api.getMyPending.mockReturnValueOnce(old.promise)
    const vm = await open()
    await clickTab('我发起的')
    expect(vm.activeTab).toBe('initiated'); expect(vm.list[0].id).toBe(201)
    old.resolve(page([pendingRow()])); await flushPromises()
    expect(vm.list.map(row => row.id)).toEqual([201])
    expect(wrapper.text()).toContain('状态：审批中')
  })

  test('approval locks before the request and keeps instance and node identities separate', async () => {
    const vm = await open()
    await visibleButton('通过').trigger('click')
    expect(vm.actionVis).toBe(true)
    const pending = deferred(); state.api.approveNode.mockReturnValueOnce(pending.promise)
    const confirm = wrapper.get('.van-dialog__confirm')
    await confirm.trigger('click'); await confirm.trigger('click')
    vm.openAction(pendingRow(22, 202), 'reject')
    await clickTab('我发起的')
    expect(vm.activeTab).toBe('pending')
    expect(state.api.approveNode).toHaveBeenCalledTimes(1)
    expect(state.api.approveNode).toHaveBeenCalledWith(101, { action: 'approve', comment: undefined, nodeId: 11 })
    await wrapper.get('.van-dialog__cancel').trigger('click')
    expect(vm.actionVis).toBe(true)
    pending.resolve({}); await flushPromises()
    expect(vm.actionVis).toBe(false)
  })

  test('failed approval keeps the comment and dialog for an explicit retry', async () => {
    const vm = await open()
    await visibleButton('拒绝').trigger('click')
    await wrapper.get('.van-dialog textarea').setValue('数量不正确')
    state.api.approveNode.mockRejectedValueOnce(new Error('offline'))
    await wrapper.get('.van-dialog__confirm').trigger('click'); await flushPromises()
    expect(vm.actionVis).toBe(true); expect(vm.comment).toBe('数量不正确')
    await wrapper.get('.van-dialog__confirm').trigger('click'); await flushPromises()
    expect(state.api.approveNode).toHaveBeenLastCalledWith(101, { action: 'reject', comment: '数量不正确', nodeId: 11 })
    expect(vm.actionVis).toBe(false)
  })

  test('withdrawal locks before confirmation and freezes the selected instance', async () => {
    const vm = await open(); await clickTab('我发起的')
    const confirmation = deferred(); showConfirmDialog.mockReturnValueOnce(confirmation.promise)
    await visibleButton('撤回').trigger('click'); await vm.onWithdraw({ id: 202, status: 'in_progress' })
    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    confirmation.resolve(true); await flushPromises()
    expect(state.api.withdrawWorkflow).toHaveBeenCalledExactlyOnceWith(201)
  })

  test('failed lists expose a working retry button', async () => {
    state.api.getMyPending.mockRejectedValueOnce(new Error('offline'))
    const vm = await open()
    expect(vm.loadError).toBe(true)
    await visibleButton('加载失败，点击重试').trigger('click'); await flushPromises()
    expect(vm.loadError).toBe(false); expect(vm.list[0].instanceId).toBe(101)
  })

  test('an already open detail can switch instances and ignores older detail responses', async () => {
    const vm = await open()
    await wrapper.get('.approval-card').trigger('click'); await flushPromises()
    expect(vm.detail.id).toBe(101)
    const old = deferred(); state.api.getInstanceById.mockReturnValueOnce(old.promise)
    const request = vm.openDetail(pendingRow(22, 202))
    await vm.openDetail(pendingRow(33, 303))
    old.resolve({ data: { id: 202, title: '迟到详情' } }); await request
    expect(vm.detail.id).toBe(303); expect(vm.detailVis).toBe(true)
  })

  test.each([
    ['another user', { status: 'in_progress', approvers: [{ approverId: 8, status: 'pending' }] }, false],
    ['waiting node', { status: 'pending', approvers: [{ approverId: 7, status: 'pending' }] }, false],
    ['completed assignment', { status: 'in_progress', approvers: [{ approverId: 7, status: 'approved' }] }, false],
    ['current assignment', { status: 'in_progress', approvers: [{ approverId: 7, status: 'pending' }] }, true]
  ])('deep links offer action only for the current pending assignment: %s', async (_label, node, canAct) => {
    state.route.query = { instanceId: '999', action: 'approve', source: 'notification' }
    state.api.getMyPending.mockResolvedValue(page([]))
    state.api.getInstanceById.mockResolvedValue({ data: { id: 999, title: '指定审批', nodes: [{ id: 91, ...node }] } })
    const vm = await open()
    expect(vm.detailVis).toBe(true); expect(vm.actionVis).toBe(canAct)
    expect(state.router.replace).toHaveBeenCalledWith({ path: '/workflow/approvals', query: { source: 'notification' } })
    if (canAct) {
      await wrapper.get('.van-dialog__confirm').trigger('click'); await flushPromises()
      expect(state.api.approveNode).toHaveBeenCalledWith('999', expect.objectContaining({ nodeId: 91 }))
    } else expect(state.api.approveNode).not.toHaveBeenCalled()
  })

  test('permission denial hides controls and blocks direct handler invocation', async () => {
    state.auth.allowed = false
    const vm = await open(); vm.openAction(pendingRow(), 'approve')
    expect(vm.actionVis).toBe(false)
    expect(visibleButton('通过')).toBeUndefined()
    await vm.onSubmitAction('confirm')
    expect(state.api.approveNode).not.toHaveBeenCalled()
  })
})
