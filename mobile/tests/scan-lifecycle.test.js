import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { showLoadingToast, showToast } from 'vant'
import Scan from '@/views/Scan.vue'

const state = vi.hoisted(() => ({ route: null, auth: null, back: vi.fn(), push: vi.fn(),
  base: { getMaterials: vi.fn(), getLocations: vi.fn() },
  inventory: { getLocations: vi.fn(), getCheckList: vi.fn(), addCheckItem: vi.fn() },
  sales: { getSalesOrders: vi.fn() }, production: { getProductionTasks: vi.fn(), scanVerify: vi.fn() },
  quality: { getIncomingInspections: vi.fn(), getProcessInspections: vi.fn(), getFinalInspections: vi.fn() },
  cameraList: vi.fn(), start: vi.fn(), torch: vi.fn(), instances: [], supportTorch: false
}))
vi.mock('@/api', () => ({ baseDataApi: state.base, inventoryApi: state.inventory, salesApi: state.sales, productionApi: state.production, qualityApi: state.quality }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ back: state.back, push: state.push }) }))
vi.mock('vant', () => ({ showToast: vi.fn(), showLoadingToast: vi.fn(() => ({ close: vi.fn() })), closeToast: vi.fn() }))
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    static getCameras(...args) { return state.cameraList(...args) }
    constructor() {
      this.isScanning = false
      this._paused = false
      this.start = vi.fn(async (...args) => {
        this.decoded = args[2]
        await state.start(...args)
        this.isScanning = true
        this._paused = false
      })
      this.stop = vi.fn(async () => {
        this.isScanning = false
        this._paused = false
      })
      this.clear = vi.fn()
      this.pause = vi.fn(() => {
        if (this.isScanning) {
          this.isScanning = false
          this._paused = true
        }
      })
      this.resume = vi.fn(() => {
        if (this._paused) {
          this.isScanning = true
          this._paused = false
        }
      })
      this.getState = () => (this._paused ? 3 : this.isScanning ? 2 : 1)
      this.getRunningTrackCameraCapabilities = () => ({ torchFeature: () => ({ isSupported: () => state.supportTorch }) })
      this.applyVideoConstraints = vi.fn((...args) => state.torch(...args))
      state.instances.push(this)
    }
  }, Html5QrcodeSupportedFormats: {}
}))
const ButtonStub = { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' }
const FieldStub = { props: ['modelValue'], emits: ['update:modelValue'], template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />' }
const response = (list, total = list.length) => ({ data: { list, total } })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
const open = () => {
  wrapper = mount(Scan, { global: { stubs: { Icon: true, 'van-button': ButtonStub, 'van-field': FieldStub, 'van-popup': { template: '<div><slot /></div>' }, 'van-loading': true } } })
  return wrapper
}
const camera = () => {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: vi.fn() } })
  state.cameraList.mockResolvedValue([{ id: 'rear', label: '后置摄像头' }, { id: 'front', label: '前置摄像头' }])
}
beforeEach(() => {
  state.route = reactive({ query: {} })
  state.auth = reactive({ generation: 0, allowed: ['*'], getSessionGeneration() { return this.generation }, hasChildPermission: () => false,
    hasPermission(permission) { return this.allowed.includes('*') || this.allowed.includes(permission) } })
  for (const group of [state.base, state.inventory, state.sales, state.production, state.quality]) for (const fn of Object.values(group)) fn.mockReset().mockResolvedValue(response([]))
  state.base.getMaterials.mockImplementation(async ({ code }) => response([{ id: code === 'MAT-2' ? 2 : 1, code, name: code }]))
  state.inventory.getCheckList.mockImplementation(async ({ status }) => response([{ id: status === 'draft' ? 2 : 1, status, checkNo: `CK-${status}` }]))
  state.inventory.addCheckItem.mockResolvedValue({ data: { id: 1 } })
  state.instances = []; state.supportTorch = false
  state.cameraList.mockReset().mockResolvedValue([]); state.start.mockReset().mockResolvedValue(); state.torch.mockReset().mockResolvedValue()
  state.back.mockReset(); state.push.mockReset(); showToast.mockReset(); showLoadingToast.mockClear()
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
})
afterEach(() => {
  wrapper?.unmount(); wrapper = null
  vi.useRealTimers(); vi.restoreAllMocks()
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
  else delete navigator.mediaDevices
})

describe('mobile scan lifecycle and physical operations', () => {
  test('repeated pending codes share one request', async () => {
    const pending = deferred(); state.base.getMaterials.mockReturnValueOnce(pending.promise)
    open(); const first = wrapper.vm.handleScanCode('MAT-1'), second = wrapper.vm.handleScanCode('MAT-1')
    expect(state.base.getMaterials).toHaveBeenCalledTimes(1)
    pending.resolve(response([{ id: 1, code: 'MAT-1', name: '物料甲' }]))
    await Promise.all([first, second])
    expect(wrapper.vm.resultData.name).toBe('物料甲')
  })

  test.each(['reset', 'mode', 'leave', 'account'])('late scan results cannot survive %s', async action => {
    const pending = deferred(); state.base.getMaterials.mockReturnValueOnce(pending.promise)
    open(); const vm = wrapper.vm, request = vm.handleScanCode('MAT-1')
    if (action === 'reset') vm.resetScan()
    if (action === 'mode') vm.selectType('assembly')
    if (action === 'leave') { wrapper.unmount(); wrapper = null }
    if (action === 'account') state.auth.generation++
    pending.resolve(response([{ id: 1, code: 'MAT-1', name: '迟到物料' }]))
    await request
    expect(vm.resultData).toBeNull()
    if (action === 'mode') expect(vm.loading).toBe(false)
  })

  test('an old failed scan cannot clear a new scan spinner or result', async () => {
    const old = deferred(), current = deferred()
    state.base.getMaterials.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    open(); const first = wrapper.vm.handleScanCode('MAT-1'), second = wrapper.vm.handleScanCode('MAT-2')
    old.reject(new Error('旧扫码失败')); await first
    expect(wrapper.vm.loading).toBe(true)
    current.resolve(response([{ id: 2, code: 'MAT-2', name: '当前物料' }])); await second
    expect(wrapper.vm.resultData.name).toBe('当前物料')
    expect(showToast).not.toHaveBeenCalledWith(expect.objectContaining({ message: '旧扫码失败' }))
  })

  test('reads draft and in progress inventory checks beyond the first server page', async () => {
    state.route.query = { mode: 'check' }
    state.inventory.getCheckList.mockImplementation(async ({ status, page }) => response([{ id: status === 'draft' ? page + 10 : page, status, checkNo: `${status}-${page}` }], 3))
    open(); await wrapper.vm.handleScanCode('MAT-1')
    expect(wrapper.vm.activeCheckList).toHaveLength(6)
    expect(state.inventory.getCheckList).toHaveBeenCalledTimes(6)
    expect(wrapper.vm.checkListError).toBe(false)
  })

  test('a failed check list offers a retry instead of claiming there are no inventory checks', async () => {
    state.route.query = { mode: 'check' }; state.inventory.getCheckList.mockRejectedValueOnce(new Error('盘点读取失败'))
    open(); await wrapper.vm.handleScanCode('MAT-1'); await flushPromises()
    expect(wrapper.vm.checkListError).toBe(true)
    expect(wrapper.text()).toContain('盘点单读取失败，点击重试')
    expect(wrapper.text()).not.toContain('暂无草稿或进行中的盘点单')
    await wrapper.vm.loadActiveChecks()
    expect(wrapper.vm.checkListError).toBe(false)
    expect(wrapper.vm.activeCheckList).toHaveLength(2)
  })

  test('one scan is added once across double taps, retry taps, mode changes and the success timer', async () => {
    vi.useFakeTimers(); state.route.query = { mode: 'check' }
    const pending = deferred(); state.inventory.addCheckItem.mockReturnValueOnce(pending.promise)
    open(); await wrapper.vm.handleScanCode('MAT-1')
    const check = wrapper.vm.activeCheckList[0]
    const first = wrapper.vm.addToCheck(check), second = wrapper.vm.addToCheck(check)
    wrapper.vm.selectType('material')
    expect(wrapper.vm.selectedType).toBe('check')
    expect(state.inventory.addCheckItem).toHaveBeenCalledExactlyOnceWith(check.id, { materialId: 1 })
    pending.resolve({ data: { id: 1 } }); await Promise.all([first, second])
    await wrapper.vm.addToCheck(check)
    expect(state.inventory.addCheckItem).toHaveBeenCalledTimes(1)
    expect(showLoadingToast.mock.results[0].value.close).toHaveBeenCalledTimes(1)
    await wrapper.vm.handleScanCode('MAT-2')
    await vi.advanceTimersByTimeAsync(1500)
    expect(wrapper.vm.resultData.id).toBe(2)
  })

  test('leaving an inventory add closes the progress once and suppresses the late success toast', async () => {
    state.route.query = { mode: 'check' }
    const pending = deferred(); state.inventory.addCheckItem.mockReturnValueOnce(pending.promise)
    open(); await wrapper.vm.handleScanCode('MAT-1')
    showToast.mockClear()
    const request = wrapper.vm.addToCheck(wrapper.vm.activeCheckList[0])
    wrapper.unmount(); wrapper = null
    expect(showLoadingToast.mock.results[0].value.close).toHaveBeenCalledTimes(1)
    pending.resolve({ data: { id: 1 } }); await request
    expect(showToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }))
    expect(showLoadingToast.mock.results[0].value.close).toHaveBeenCalledTimes(1)
  })

  test('restricted users only see and request authorized scan modes', async () => {
    state.auth.allowed = ['quality:process:view']
    open(); await flushPromises()
    expect(wrapper.vm.scanTypes.map(item => item.value)).toEqual(['inspection'])
    expect(wrapper.vm.inspectionKind).toBe('process')
    await wrapper.vm.handleScanCode('QC-1')
    expect(state.quality.getProcessInspections).toHaveBeenCalledTimes(1)
    expect(state.base.getMaterials).not.toHaveBeenCalled()
    expect(wrapper.vm.quickActions).toEqual([])
  })

  test('pending assembly verification prevents duplicate writes and changing modes', async () => {
    const pending = deferred(); state.production.scanVerify.mockReturnValueOnce(pending.promise)
    open(); wrapper.vm.selectType('assembly'); wrapper.vm.assemblyTaskId = '7'
    const first = wrapper.vm.handleScanCode('MAT-1'), second = wrapper.vm.handleScanCode('MAT-1')
    wrapper.vm.selectType('material')
    expect(wrapper.vm.selectedType).toBe('assembly')
    expect(state.production.scanVerify).toHaveBeenCalledTimes(1)
    pending.resolve({ data: { result: 'pass', material: { name: '匹配物料' } } }); await Promise.all([first, second])
  })

  test('leaving pending camera enumeration never starts a camera', async () => {
    camera(); const pending = deferred(); state.cameraList.mockReturnValueOnce(pending.promise)
    open(); wrapper.unmount(); wrapper = null
    pending.resolve([{ id: 'rear', label: '后置摄像头' }]); await flushPromises()
    expect(state.instances).toHaveLength(0)
    expect(state.start).not.toHaveBeenCalled()
  })

  test('leaving pending camera startup stops it when startup completes', async () => {
    camera(); const pending = deferred(); state.start.mockReturnValueOnce(pending.promise)
    open(); await flushPromises()
    const scanner = state.instances[0]
    expect(scanner).toBeDefined()
    wrapper.unmount(); wrapper = null
    pending.resolve(); await flushPromises()
    expect(scanner.isScanning).toBe(false)
    expect(scanner.stop).toHaveBeenCalledTimes(1)
    expect(scanner.clear).toHaveBeenCalled()
    scanner.decoded('MAT-1'); await flushPromises()
    expect(state.base.getMaterials).not.toHaveBeenCalled()
  })

  test('repeated camera switches share one startup and stale scanner callbacks cannot query', async () => {
    camera(); open(); await flushPromises()
    const old = state.instances[0], pending = deferred(); state.start.mockReturnValueOnce(pending.promise)
    const first = wrapper.vm.switchCamera(), second = wrapper.vm.switchCamera()
    await flushPromises()
    expect(state.instances).toHaveLength(2)
    old.decoded('MAT-1')
    expect(state.base.getMaterials).not.toHaveBeenCalled()
    pending.resolve(); await Promise.all([first, second])
    expect(wrapper.vm.cameraBusy).toBe(false)
  })

  test('torch appears only on supported hardware and reflects an accepted device constraint once', async () => {
    camera(); state.supportTorch = true; open(); await flushPromises()
    const pending = deferred(); state.torch.mockReturnValueOnce(pending.promise)
    const first = wrapper.vm.toggleFlashlight(), second = wrapper.vm.toggleFlashlight()
    expect(wrapper.vm.flashlightOn).toBe(false)
    expect(state.torch).toHaveBeenCalledExactlyOnceWith({ advanced: [{ torch: true }] })
    pending.resolve(); await Promise.all([first, second])
    expect(wrapper.vm.flashlightOn).toBe(true)
    await wrapper.vm.switchCamera()
    expect(wrapper.vm.flashlightOn).toBe(false)
  })

  test('unsupported torch is hidden and a late torch failure on another camera is ignored', async () => {
    camera(); open(); await flushPromises()
    expect(wrapper.find('[aria-label="闪光灯"]').exists()).toBe(false)
    state.supportTorch = true; await wrapper.vm.switchCamera()
    const pending = deferred(); state.torch.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.toggleFlashlight()
    await wrapper.vm.switchCamera()
    pending.reject(new Error('旧摄像头约束失败')); await request
    expect(showToast).not.toHaveBeenCalledWith('该设备不支持闪光灯控制')
  })

  test('stops camera stream even after pause() sets isScanning=false and getState()===3', async () => {
    camera(); open(); await flushPromises()
    const scanner = state.instances[0]
    expect(scanner.isScanning).toBe(true)
    expect(scanner.getState()).toBe(2)

    scanner.decoded('MAT-1')
    await flushPromises()
    expect(scanner.pause).toHaveBeenCalledTimes(1)
    expect(scanner.isScanning).toBe(false)
    expect(scanner.getState()).toBe(3)

    wrapper.unmount(); wrapper = null
    await flushPromises()
    expect(scanner.stop).toHaveBeenCalledTimes(1)
    expect(scanner.clear).toHaveBeenCalledTimes(1)
    expect(scanner.getState()).toBe(1)
  })

  test('manual input popup submits barcode on Enter keydown for industrial PDA HID scanner', async () => {
    open(); await flushPromises()
    wrapper.vm.showManualInput = true
    await flushPromises()
    const input = wrapper.find('.popup-content input')
    await input.setValue('MAT-2')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(state.base.getMaterials).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.showManualInput).toBe(false)
    expect(wrapper.vm.resultData?.id).toBe(2)
    expect(showToast).not.toHaveBeenCalledWith('请输入编码')
  })
})
