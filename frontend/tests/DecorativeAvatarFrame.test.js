import { defineComponent, nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, test } from 'vitest';
import DecorativeAvatarFrame from '@/views/auth/components/DecorativeAvatarFrame.vue';

const ElAvatarStub = defineComponent({
  name: 'ElAvatarStub',
  props: {
    src: String,
    size: Number,
  },
  emits: ['error'],
  template: '<span><img class="avatar-stub" :src="src" @error="$emit(\'error\')" /><slot /></span>',
});

const mountAvatar = (props = {}) =>
  mount(DecorativeAvatarFrame, {
    props: {
      avatar: '/uploads/avatars/missing.jpg',
      defaultAvatar: '/default-avatar.webp',
      ...props,
    },
    global: {
      stubs: {
        'el-avatar': ElAvatarStub,
      },
    },
  });

describe('DecorativeAvatarFrame image fallback', () => {
  test('switches a missing user avatar to the default image', async () => {
    const wrapper = mountAvatar();

    expect(wrapper.get('.avatar-stub').attributes('src')).toBe('/uploads/avatars/missing.jpg');
    await wrapper.get('.avatar-stub').trigger('error');

    expect(wrapper.get('.avatar-stub').attributes('src')).toBe('/default-avatar.webp');
    expect(wrapper.emitted('avatar-error')).toEqual([['/uploads/avatars/missing.jpg']]);
  });

  test('falls back to initials if the default image also fails', async () => {
    const wrapper = mountAvatar();

    await wrapper.get('.avatar-stub').trigger('error');
    await wrapper.get('.avatar-stub').trigger('error');

    expect(wrapper.get('.avatar-stub').attributes('src') || '').toBe('');
    expect(wrapper.text()).toContain('U');
  });

  test('retries when the avatar prop changes', async () => {
    const wrapper = mountAvatar();
    await wrapper.get('.avatar-stub').trigger('error');

    await wrapper.setProps({ avatar: '/uploads/avatars/replacement.png' });
    await nextTick();

    expect(wrapper.get('.avatar-stub').attributes('src')).toBe('/uploads/avatars/replacement.png');
  });
});

describe('DecorativeAvatarFrame effect layer', () => {
  const frame = {
    id: 'silver-moon',
    variant: 'image-frame',
    image: '/avatar-frames/silver-moon.png',
    motion: 'slow-spin',
    avatarRatio: 0.64,
    glow: '#93C5FD',
  };

  test('renders motion and glow for normal sizes', () => {
    const wrapper = mountAvatar({ frame, size: 100, name: '张三' });
    const root = wrapper.get('.decorative-avatar-frame');

    expect(root.classes()).toContain('frame-motion-slow-spin');
    expect(wrapper.find('.avatar-frame-glow').exists()).toBe(true);
    expect(root.attributes('style')).toContain('--frame-glow: #93C5FD');
    expect(root.attributes('aria-label')).toBe('张三的头像');
    expect(wrapper.getComponent({ name: 'ElAvatarStub' }).props('size')).toBe(64);
  });

  test('keeps compact header avatars static without glow', () => {
    const wrapper = mountAvatar({ frame, size: 30 });
    const root = wrapper.get('.decorative-avatar-frame');

    expect(root.classes()).toContain('is-compact');
    expect(root.classes()).not.toContain('frame-motion-slow-spin');
    expect(wrapper.find('.avatar-frame-glow').exists()).toBe(false);
  });

  test('lets the avatar fill the frame when the effect image fails', async () => {
    const wrapper = mountAvatar({ frame, size: 100 });

    await wrapper.get('.avatar-frame-image').trigger('error');

    const root = wrapper.get('.decorative-avatar-frame');
    expect(root.classes()).toContain('is-none');
    expect(root.classes()).not.toContain('frame-motion-slow-spin');
    expect(wrapper.find('.avatar-frame-glow').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'ElAvatarStub' }).props('size')).toBe(100);
  });

  test('lazy-loads effect images only when requested', () => {
    expect(mountAvatar({ frame }).get('.avatar-frame-image').attributes('loading')).toBe('eager');
    expect(mountAvatar({ frame, lazy: true }).get('.avatar-frame-image').attributes('loading')).toBe('lazy');
  });
});
