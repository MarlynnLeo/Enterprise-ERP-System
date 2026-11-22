import { effectScope, reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { userApi } from '@/api/user';
import { useOnlineRanking } from '@/views/dashboard/composables/useOnlineRanking';
import OnlineTimeRanking from '@/views/dashboard/components/OnlineTimeRanking.vue';
import ClassicOnlineTimeRanking from '@/views/dashboard/components/classic/OnlineTimeRanking.vue';

let auth, scope, wrapper;
let generation = 0;
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }));
vi.mock('@/api/user', () => ({ userApi: { getOnlineTimeRanking: vi.fn() } }));
vi.mock('@/views/auth/components/DecorativeAvatarFrame.vue', () => ({
  default: {
    props: ['avatar', 'name', 'frame', 'size', 'defaultAvatar'],
    template: '<img :src="avatar" :alt="name" />',
  },
}));

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
};
const response = (name) => ({
  data: { rankings: [{ userId: 2, realName: name, totalSeconds: 60 }], date: '2026/11/04' },
});
const createRanking = () => {
  scope = effectScope();
  return scope.run(() => useOnlineRanking());
};

beforeEach(() => {
  userApi.getOnlineTimeRanking.mockReset();
  generation = 0;
  auth = reactive({
    user: { id: 1, avatar: '/profile.webp', avatarFrame: 'none' },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['dashboard'],
    getSessionGeneration: () => generation,
    hasPermission: (permission) =>
      auth.isAuthenticated && auth.permissionsLoaded && auth.permissions.includes(permission),
  });
});
afterEach(() => {
  scope?.stop();
  wrapper?.unmount();
  scope = undefined;
  wrapper = undefined;
});

describe.each([
  [OnlineTimeRanking, '1小时1分钟'],
  [ClassicOnlineTimeRanking, '1h 1m'],
])('online ranking layout', (Component, duration) => {
  test('uses the same top three identities and respects a cleared current profile avatar', async () => {
    wrapper = mount(Component, {
      props: {
        rankings: [
          { userId: '1', realName: '当前用户', avatar: '/obsolete.webp', totalSeconds: 3660 },
          { userId: 2, realName: '第二名', avatar: '/second.webp', hours: 0, minutes: 5 },
          { userId: 3, realName: '第三名', totalSeconds: -10 },
          { userId: 4, realName: '第四名', totalSeconds: 0 },
        ],
      },
      global: {
        stubs: {
          ElIcon: { template: '<span><slot /></span>' },
          ElButton: { template: '<button><slot /></button>' },
        },
      },
    });
    expect(wrapper.text()).toContain(duration);
    expect(wrapper.text()).toContain('第三名');
    expect(wrapper.text()).not.toContain('第四名');
    expect(wrapper.text()).toContain('0分钟');
    expect(wrapper.find('img[alt="当前用户"]').attributes('src')).toBe('/profile.webp');
    auth.user.avatar = null;
    await flushPromises();
    expect(wrapper.find('img[alt="当前用户"]').attributes('src')).toBe('/default-avatar.webp');
    await wrapper.find('[aria-label="刷新排行榜"]').trigger('click');
    expect(wrapper.emitted('refresh')).toHaveLength(1);
  });
});

describe('online ranking request ownership', () => {
  test('coalesces concurrent reads and reuses only the current session cache', async () => {
    const pending = deferred();
    userApi.getOnlineTimeRanking.mockReturnValueOnce(pending.promise);
    const ranking = createRanking();
    const first = ranking.fetchOnlineTimeRanking();
    const second = ranking.fetchOnlineTimeRanking();
    expect(first).toBe(second);
    pending.resolve(response('本会话'));
    await first;
    await ranking.fetchOnlineTimeRanking();
    expect(userApi.getOnlineTimeRanking).toHaveBeenCalledTimes(1);
    expect(ranking.onlineTimeRanking.value[0].realName).toBe('本会话');
    expect(ranking.rankingLoading.value).toBe(false);
  });

  test.each(['logout', 'switch', 'revoke'])(
    'clears data and rejects late responses after %s',
    async (reason) => {
      const pending = deferred();
      userApi.getOnlineTimeRanking.mockReturnValueOnce(pending.promise);
      const ranking = createRanking();
      const request = ranking.fetchOnlineTimeRanking();
      const signal = userApi.getOnlineTimeRanking.mock.calls[0][1].signal;
      if (reason === 'logout') {
        generation++;
        auth.isAuthenticated = false;
      }
      if (reason === 'switch') auth.user = { id: 2 };
      if (reason === 'revoke') auth.permissions = [];
      expect(signal.aborted).toBe(true);
      pending.resolve(response('旧权限数据'));
      await request;
      expect(ranking.onlineTimeRanking.value).toEqual([]);
      expect(ranking.rankingDate.value).toBe('');
      expect(ranking.rankingLoading.value).toBe(false);
    }
  );

  test('a superseded refresh cannot overwrite the current result or its loading state', async () => {
    const first = deferred();
    const second = deferred();
    userApi.getOnlineTimeRanking
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const ranking = createRanking();
    const oldRequest = ranking.fetchOnlineTimeRanking();
    const newRequest = ranking.fetchOnlineTimeRanking(true);
    first.resolve(response('旧数据'));
    await oldRequest;
    expect(ranking.rankingLoading.value).toBe(true);
    expect(ranking.onlineTimeRanking.value).toEqual([]);
    second.resolve(response('新数据'));
    await newRequest;
    expect(ranking.onlineTimeRanking.value[0].realName).toBe('新数据');
    expect(ranking.rankingLoading.value).toBe(false);
  });

  test('disposal aborts requests and does not report a late failure', async () => {
    const pending = deferred();
    userApi.getOnlineTimeRanking.mockReturnValueOnce(pending.promise);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ranking = createRanking();
    const request = ranking.fetchOnlineTimeRanking();
    const signal = userApi.getOnlineTimeRanking.mock.calls[0][1].signal;
    scope.stop();
    pending.reject(new Error('迟到错误'));
    await request;
    expect(signal.aborted).toBe(true);
    expect(ranking.onlineTimeRanking.value).toEqual([]);
    expect(errorLog).not.toHaveBeenCalled();
  });
});
