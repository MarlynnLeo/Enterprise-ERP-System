import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, test } from 'vitest';
import CutePetCopilotTrigger from '@/components/common/CutePetCopilotTrigger.vue';
import CutePetAvatar from '@/components/common/CutePetAvatar.vue';
import { setStoredPetId } from '@/utils/cutePets';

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
  test('renders animated desktop pet sprite stage and bubble', () => {
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isOpen: false, isThinking: false }
    });

    expect(wrapper.exists()).toBe(true);
    expect(wrapper.find('.cute-pet-copilot-trigger').exists()).toBe(true);
    expect(wrapper.find('.pet-speech-bubble').exists()).toBe(true);
    expect(wrapper.find('.pet-pulse-halo').exists()).toBe(true);
    expect(wrapper.find('.pet-ground-shadow').exists()).toBe(true);
    expect(wrapper.find('.pet-pod-button').exists()).toBe(true);
    expect(wrapper.find('.pet-pod-badge').exists()).toBe(true);

    // 默认处于 idle 序列帧状态
    const stage = wrapper.find('.pet-sprite-stage');
    expect(stage.exists()).toBe(true);
    expect(stage.classes()).toContain('state-idle');
  });

  test('emits click event and enters jumping state when pet is clicked', async () => {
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

  test('reflects isThinking state with working animation and thinking text', async () => {
    const wrapper = mount(CutePetCopilotTrigger, {
      props: { isThinking: true }
    });

    expect(wrapper.classes()).toContain('is-thinking');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-working');
    expect(wrapper.find('.badge-text').text()).toBe('思考中...');
    expect(wrapper.find('.pet-speech-bubble').text()).toContain('正在全力分析');
  });

  test('switches to waving state on hover and reacts to personal settings pet switch', async () => {
    const wrapper = mount(CutePetCopilotTrigger);

    // 悬停进入 waving 挥爪招手状态
    await wrapper.trigger('mouseenter');
    expect(wrapper.classes()).toContain('is-hovered');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-waving');

    // 移出鼠标恢复 idle
    await wrapper.trigger('mouseleave');
    expect(wrapper.classes()).not.toContain('is-hovered');
    expect(wrapper.find('.pet-sprite-stage').classes()).toContain('state-idle');

    // 通过右上角个人设置菜单切换桌宠形象 (setStoredPetId)
    setStoredPetId('hachiware');
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('pet-change')).toBeTruthy();
    expect(wrapper.classes()).toContain('pet-theme-hachiware');

    // 关闭气泡
    const closeBtn = wrapper.find('.bubble-close-btn');
    await closeBtn.trigger('click');
    expect(wrapper.find('.pet-speech-bubble').exists()).toBe(false);
  });
});

describe('desktop pet modal interaction', () => {
  afterEach(() => document.body.classList.remove('el-popup-parent--hidden'));

  test('hides for business modals and resumes the same pet after the last modal closes', async () => {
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
