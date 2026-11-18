import { beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, reactive } from 'vue';
import { flushPromises, mount, shallowMount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import AiApiSettings from '@/views/system/AiApiSettings.vue';

const mocks = vi.hoisted(() => ({ auth: null, get: vi.fn(), save: vi.fn(), test: vi.fn(), models: vi.fn(), validate: vi.fn(), validateField: vi.fn() }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('@/api/aiAgent', () => ({ aiAgentApi: { getConfig: mocks.get, saveConfig: mocks.save, testConfig: mocks.test, fetchModels: mocks.models } }));
vi.mock('element-plus', async (importOriginal) => ({ ...await importOriginal(), ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
const formStub = defineComponent({
  setup(_props, { expose }) { expose({ validate: mocks.validate, validateField: mocks.validateField }); },
  template: '<form><slot /></form>',
});
const config = { provider: 'openai', baseUrl: 'https://example.com/v1', model: 'configured-model', maskedApiKey: 'key…masked', hasApiKey: true, allowRemote: false };
const createView = () => shallowMount(AiApiSettings, { global: { stubs: { ElForm: formStub }, renderStubDefaultSlot: true } });
beforeEach(() => {
  mocks.auth = reactive({
    user: { id: 1 }, permissionsLoaded: true, permissions: ['system:settings:read', 'system:settings:write'],
    getSessionGeneration: () => 1,
    hasPermission(permission) { return this.permissions.includes(permission); },
  });
  mocks.get.mockReset().mockResolvedValue({ data: config });
  mocks.save.mockReset().mockResolvedValue({ data: config });
  mocks.test.mockReset().mockResolvedValue({ data: { connected: true, availableModels: ['configured-model'] } });
  mocks.models.mockReset().mockResolvedValue({ data: { availableModels: ['discovered-model'] } });
  mocks.validate.mockReset().mockResolvedValue(true);
  mocks.validateField.mockReset().mockResolvedValue(true);
});

describe('AI settings form', () => {
  test('loads the saved Top P and submits edits for saving and connection tests', async () => {
    mocks.get.mockResolvedValue({ data: { ...config, topP: 0.65 } });
    const wrapper = createView();
    await flushPromises();
    expect(wrapper.vm.form.topP).toBe(0.65);
    wrapper.vm.form.topP = 0.8;
    await wrapper.vm.handleTestConnection();
    expect(mocks.test).toHaveBeenCalledWith(expect.objectContaining({ topP: 0.8 }));
    await wrapper.vm.handleSaveConfig();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ topP: 0.8 }));
    expect(wrapper.vm.form.topP).toBe(0.65);
    wrapper.unmount();
  });

  test('uses the legacy Top P default and resets generation parameters without changing the model', async () => {
    const wrapper = createView();
    await flushPromises();
    expect(wrapper.vm.form.topP).toBe(0.95);
    wrapper.vm.form.topP = 0.45;
    wrapper.vm.handleResetDefault();
    expect(wrapper.vm.form.topP).toBe(0.95);
    expect(wrapper.vm.form.model).toBe('configured-model');
    await wrapper.vm.handleSaveConfig();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ topP: 0.95 }));
    wrapper.unmount();
  });

  test('the real slider constrains Top P to a probability before saving', async () => {
    const wrapper = mount(AiApiSettings, { global: { plugins: [ElementPlus] } });
    try {
      await flushPromises();
      wrapper.vm.form.topP = 1.5;
      await wrapper.vm.handleSaveConfig();
      expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ topP: 1 }));
    } finally {
      wrapper.unmount();
    }
  });

  test('shows the mask separately and never submits it as a credential', async () => {
    const wrapper = createView();
    await flushPromises();
    expect(wrapper.vm.maskedApiKey).toBe('key…masked');
    expect(wrapper.vm.form.apiKey).toBe('');
    await wrapper.vm.handleSaveConfig();
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ apiKey: '', clearApiKey: false, allowRemote: false }));
    wrapper.unmount();
  });

  test('read-only users cannot save or send connection probes', async () => {
    mocks.auth.permissions = ['system:settings:read'];
    const wrapper = createView();
    await flushPromises();
    await wrapper.vm.handleSaveConfig();
    await wrapper.vm.handleTestConnection();
    await wrapper.vm.fetchRemoteModels();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.test).not.toHaveBeenCalled();
    expect(mocks.models).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  test('preserves explicit remote opt-in during tests and can clear a saved credential', async () => {
    const wrapper = createView();
    await flushPromises();
    wrapper.vm.form.allowRemote = true;
    wrapper.vm.form.clearApiKey = true;
    await wrapper.vm.handleTestConnection();
    expect(mocks.test).toHaveBeenCalledWith(expect.objectContaining({ clearApiKey: true, allowRemote: true }));
    wrapper.unmount();
  });

  test('discovers models using only connection field validation and the dedicated endpoint', async () => {
    const wrapper = createView();
    await flushPromises();
    wrapper.vm.form.model = '';
    mocks.validate.mockResolvedValue(false);
    await wrapper.vm.fetchRemoteModels();
    expect(mocks.validateField).toHaveBeenCalledExactlyOnceWith('baseUrl');
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.models).toHaveBeenCalledWith(expect.objectContaining({ model: '', apiKey: '', allowRemote: false }));
    expect(mocks.test).not.toHaveBeenCalled();
    expect(wrapper.vm.modelOptions).toEqual(['discovered-model']);
    expect(wrapper.vm.testResult).toBeNull();
    wrapper.unmount();
  });

  test('a real form permits discovery with an empty model while preserving required model validation for saving', async () => {
    mocks.get.mockResolvedValue({ data: { ...config, model: '' } });
    const wrapper = mount(AiApiSettings, { global: { plugins: [ElementPlus] } });
    try {
      await flushPromises();
      await wrapper.vm.fetchRemoteModels();
      expect(mocks.models).toHaveBeenCalledOnce();
      expect(mocks.test).not.toHaveBeenCalled();
      expect(wrapper.vm.modelOptions).toEqual(['discovered-model']);
      await wrapper.vm.handleSaveConfig();
      expect(mocks.save).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(wrapper.text()).toContain('请选择或输入模型名'));
    } finally {
      wrapper.unmount();
    }
  });

  test('rejects a missing base URL before model discovery', async () => {
    const wrapper = createView();
    await flushPromises();
    mocks.validateField.mockRejectedValue(new Error('请输入 API 基础地址'));
    await wrapper.vm.fetchRemoteModels();
    expect(mocks.models).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  test('discards a discovery response after the account changes', async () => {
    let finish;
    mocks.models.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const wrapper = createView();
    await flushPromises();
    const pending = wrapper.vm.fetchRemoteModels();
    await flushPromises();
    mocks.auth.user = { id: 2 };
    await flushPromises();
    finish({ data: { availableModels: ['old-account-model'] } });
    await pending;
    expect(wrapper.vm.modelOptions).not.toContain('old-account-model');
    wrapper.unmount();
  });
});
