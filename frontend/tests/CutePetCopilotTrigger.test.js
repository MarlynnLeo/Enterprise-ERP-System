import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import CutePetCopilotTrigger from '@/components/common/CutePetCopilotTrigger.vue';
import CutePetAvatar from '@/components/common/CutePetAvatar.vue';
import { setStoredPetId, setStoredPetMode } from '@/utils/cutePets';

describe('CutePetAvatar Component', () => {
  test('renders dynamic pet sprite avatar with correct default properties', () => {
    const wrapper = mount(CutePetAvatar, {
      props: { size: 36 }
    });

    expect(wrapper.exists()).toBe(true);
    const root = wrapper.find('.cute-pet-avatar-root');
    expect(root.exists()).toBe(true);
    expect(root.attributes('style')).toContain('width: 36px');
    expect(root.attributes('style')).toContain('height: 36px');
    expect(root.classes()).toContain('is-animated');
    expect(wrapper.find('.cute-pet-avatar-sprite').exists()).toBe(true);
  });

  test('toggles happy state class when prop happy is true', async () => {
    const wrapper = mount(CutePetAvatar, {
      props: { happy: true }
    });

    expect(wrapper.classes()).toContain('is-happy');
    await wrapper.setProps({ happy: false });
    expect(wrapper.classes()).not.toContain('is-happy');
  });
});

describe('CutePetCopilotTrigger Component', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('defaults to quiet capsule mode without obscuring pagination', async () => {
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isOpen: false, isThinking: false }
    });

    expect(wrapper.classes()).toContain('is-capsule');
    expect(wrapper.find('.copilot-capsule-btn').exists()).toBe(true);
    expect(wrapper.find('.pet-sprite-stage').exists()).toBe(false);
    expect(wrapper.find('.badge-text').text()).toBe('AI 助手');

    await wrapper.trigger('click');
    expect(wrapper.emitted('click')).toHaveLength(1);

    await wrapper.setProps({ isThinking: true });
    expect(wrapper.find('.badge-text').text()).toBe('思考中...');
  });

  test('renders animated desktop pet sprite stage when pet mode is selected', async () => {
    setStoredPetMode('pet');
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isOpen: false, isThinking: false }
    });

    expect(wrapper.exists()).toBe(true);
    expect(wrapper.classes()).toContain('is-pet');
    expect(wrapper.find('.pet-speech-bubble').exists()).toBe(true);
    expect(wrapper.find('.pet-pulse-halo').exists()).toBe(true);
    expect(wrapper.find('.pet-ground-shadow').exists()).toBe(true);
    expect(wrapper.find('.pet-pod-button').exists()).toBe(true);
    expect(wrapper.find('.pet-pod-badge').exists()).toBe(true);

    const stage = wrapper.find('.pet-sprite-stage');
    expect(stage.exists()).toBe(true);
    expect(stage.classes()).toContain('state-idle');
  });

  test('emits click event and enters jumping state when pet is clicked in pet mode', async () => {
    setStoredPetMode('pet');
    const wrapper = mount(CutePetCopilotTrigger);
    await wrapper.trigger('click');

    expect(wrapper.emitted('click')).toBeTruthy();
    expect(wrapper.emitted('click').length).toBe(1);
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-jumping');
  });

  test('handles isOpen state correctly to avoid obscuring drawer', async () => {
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isOpen: true }
    });

    expect(wrapper.classes()).toContain('is-open');
    await wrapper.setProps({ isOpen: false });
    expect(wrapper.classes()).not.toContain('is-open');
  });

  test('reflects isThinking state with working animation and thinking text in pet mode', async () => {
    setStoredPetMode('pet');
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isThinking: true }
    });

    expect(wrapper.classes()).toContain('is-thinking');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-working');
    expect(wrapper.find('.badge-text').text()).toBe('思考中...');
    expect(wrapper.find('.pet-speech-bubble').text()).toContain('正在全力分析');
  });

  test('switches between capsule mode and desktop pet via personal settings', async () => {
    const wrapper = mount(CutePetCopilotTrigger);
    expect(wrapper.classes()).toContain('is-capsule');

    setStoredPetId('hachiware');
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('pet-change')).toBeTruthy();
    expect(wrapper.classes()).toContain('is-pet');
    expect(wrapper.classes()).toContain('pet-theme-hachiware');

    await wrapper.trigger('mouseenter');
    expect(wrapper.classes()).toContain('is-hovered');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-waving');

    await wrapper.trigger('mouseleave');
    expect(wrapper.classes()).not.toContain('is-hovered');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-idle');

    const closeBtn = wrapper.find('.bubble-close-btn');
    await closeBtn.trigger('click');
    expect(wrapper.find('.pet-speech-bubble').exists()).toBe(false);

    setStoredPetMode('capsule');
    await wrapper.vm.$nextTick();
    expect(wrapper.classes()).toContain('is-capsule');
  });
});

describe('desktop pet modal interaction', () => {
  afterEach(() => {
    document.body.classList.remove('el-popup-parent--hidden');
    localStorage.clear();
  });

  test('hides for business modals and resumes the same assistant after the last modal closes', async () => {
    setStoredPetMode('pet');
    const wrapper = mount(CutePetCopilotTrigger, { attachTo: document.body });
    const identity = wrapper.vm.$.uid;
    document.body.classList.add('el-popup-parent--hidden');
    await flushPromises();
    expect(wrapper.isVisible()).toBe(false);
    await wrapper.trigger('click');
    expect(wrapper.emitted('click')).toBeUndefined();
    await wrapper.setProps({ isThinking: true });
    document.body.classList.remove('el-popup-parent--hidden');
    await flushPromises();
    expect(wrapper.isVisible()).toBe(true);
    expect(wrapper.vm.$.uid).toBe(identity);
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-working');
    await wrapper.trigger('click');
    expect(wrapper.emitted('click')).toHaveLength(1);
    wrapper.unmount();
  });

  test('starts hidden when the global assistant mounts during an existing modal', async () => {
    document.body.classList.add('el-popup-parent--hidden');
    const wrapper = mount(CutePetCopilotTrigger, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.isVisible()).toBe(false);
    wrapper.unmount();
  });
});
