import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { userApi } from '@/api/user';
import { tokenManager, permissionManager } from '@/utils/unifiedStorage';
import { useAuthStore } from '@/stores/auth';
import { useThemeStore } from '@/stores/theme';

vi.mock('@/api/user', () => ({
  userApi: {
    login: vi.fn(),
    logout: vi.fn(),
    getProfileFast: vi.fn(),
    getPermissions: vi.fn(),
    updateProfile: vi.fn(),
  },
}));
vi.mock('@/services/axiosInstance', () => ({
  resetCsrfToken: vi.fn(),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
};

const LEGACY_SESSION_KEY = 'erp-ai-operation:session';
const LEGACY_RECOVERY_KEYS = [
  'erp-ai-operation:records:1:legacy-fixture',
  'erp-ai-operation:records:2:previous-session',
];
const LEGACY_CHAT = JSON.stringify([{ role: 'assistant', content: 'old conversation awaiting import' }]);
const seedLegacyAiRecovery = () => {
  sessionStorage.setItem(LEGACY_SESSION_KEY, JSON.stringify({ userId: '1', nonce: 'legacy-fixture' }));
  LEGACY_RECOVERY_KEYS.forEach((key) => sessionStorage.setItem(key,
    JSON.stringify(['00000000-0000-4000-8000-000000000001'])));
  sessionStorage.setItem('other-app:preference', 'keep');
  localStorage.setItem('erp_ai_chat_history_1', LEGACY_CHAT);
};
const expectLegacyAiRecoveryCleared = () => {
  expect(sessionStorage.getItem(LEGACY_SESSION_KEY)).toBeNull();
  LEGACY_RECOVERY_KEYS.forEach((key) => expect(sessionStorage.getItem(key)).toBeNull());
  expect(sessionStorage.getItem('other-app:preference')).toBe('keep');
  expect(localStorage.getItem('erp_ai_chat_history_1')).toBe(LEGACY_CHAT);
};

describe('desktop authentication session isolation', () => {
  let auth;
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    tokenManager.setUser({ id: 1, username: 'old-user' });
    userApi.logout.mockResolvedValue({});
    setActivePinia(createPinia());
    auth = useAuthStore();
  });

  test('revokes local permissions as soon as logout starts', async () => {
    userApi.getPermissions.mockResolvedValueOnce({ data: ['*'] });
    await auth.fetchUserPermissions();
    const pending = deferred();
    userApi.logout.mockReturnValueOnce(pending.promise);
    const logout = auth.logout();
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.hasPermission('inventory:outbound:create')).toBe(false);
    pending.resolve({});
    await logout;
  });

  test.each(['logout', 'login', 'cookie-change'])(
    'clears obsolete AI recovery caches before %s enters a new session',
    async (action) => {
      seedLegacyAiRecovery();
      const generation = auth.getSessionGeneration();
      if (action === 'logout') await auth.logout();
      if (action === 'login') {
        userApi.login.mockResolvedValueOnce({ data: { user: { id: 1, username: 'old-user' } } });
        userApi.getProfileFast.mockResolvedValueOnce({ data: { id: 1, username: 'old-user' } });
        await auth.login({ username: 'old-user', password: 'test-only' });
      }
      if (action === 'cookie-change') {
        userApi.getProfileFast.mockResolvedValueOnce({ data: { id: 2, username: 'new-user' } });
        await auth.fetchUserProfile();
      }
      expectLegacyAiRecoveryCleared();
      expect(auth.getSessionGeneration()).toBeGreaterThan(generation);
    }
  );

  test.each(['profile', 'permissions', 'update'])(
    'ignores a late %s response after logout',
    async (kind) => {
      const pending = deferred();
      const read = {
        profile: () => {
          userApi.getProfileFast.mockReturnValueOnce(pending.promise);
          return auth.fetchUserProfile();
        },
        permissions: () => {
          userApi.getPermissions.mockReturnValueOnce(pending.promise);
          return auth.fetchUserPermissions();
        },
        update: () => {
          userApi.updateProfile.mockReturnValueOnce(pending.promise);
          return auth.updateUser({ realName: 'updated' });
        },
      }[kind]();
      await auth.logout();
      pending.resolve({ data: kind === 'permissions' ? ['*'] : { id: 1, username: 'old-user' } });
      expect(await read).toBe(false);
      expect(auth.user).toBeNull();
      expect(auth.permissionsLoaded).toBe(false);
      expect(tokenManager.getUser()).toBeNull();
      expect(permissionManager.getUserPermissions()).toBeNull();
    }
  );

  test('old profile failure and permissions cannot overwrite a new account', async () => {
    const profile = deferred();
    const permissions = deferred();
    userApi.getProfileFast
      .mockReturnValueOnce(profile.promise)
      .mockResolvedValueOnce({ data: { id: 2, username: 'new-user' } });
    userApi.getPermissions
      .mockReturnValueOnce(permissions.promise)
      .mockResolvedValueOnce({ data: ['sales:orders:view'] });
    const oldProfile = auth.fetchUserProfile();
    const oldPermissions = auth.fetchUserPermissions();
    userApi.login.mockResolvedValueOnce({ data: { user: { id: 2, username: 'new-user' } } });
    await auth.login({ username: 'new-user', password: 'test-only' });
    await auth.fetchUserPermissions();
    profile.reject(new Error('old request failed'));
    permissions.resolve({ data: ['*'] });
    await Promise.all([oldProfile, oldPermissions]);
    expect(auth.user?.id).toBe(2);
    expect(auth.permissions).toEqual(['sales:orders:view']);
    expect(auth.hasPermission('inventory:outbound:create')).toBe(false);
  });

  test('a forced permissions refresh owns its result even when an earlier read finishes later', async () => {
    const pending = deferred();
    userApi.getPermissions
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: ['sales:orders:view'] });
    const old = auth.fetchUserPermissions();
    await auth.refreshPermissions();
    pending.resolve({ data: ['*'] });
    await old;
    expect(auth.permissions).toEqual(['sales:orders:view']);
  });

  test.each(['refresh', 'force'])(
    'clears obsolete AI recovery caches and revokes authority before a %s permissions request completes',
    async (action) => {
      userApi.getPermissions.mockResolvedValueOnce({ data: ['sales:orders:view'] });
      await auth.fetchUserPermissions();
      expect(auth.hasPermission('sales:orders:view')).toBe(true);
      seedLegacyAiRecovery();
      const pending = deferred();
      userApi.getPermissions.mockReturnValueOnce(pending.promise);
      const refreshing =
        action === 'refresh' ? auth.refreshPermissions() : auth.fetchUserPermissions(true);
      expectLegacyAiRecoveryCleared();
      expect(auth.permissionsLoaded).toBe(false);
      expect(auth.hasPermission('sales:orders:view')).toBe(false);
      pending.resolve({ data: ['sales:orders:view'] });
      await refreshing;
      expectLegacyAiRecoveryCleared();
      expect(auth.permissionsLoaded).toBe(true);
      expect(auth.hasPermission('sales:orders:view')).toBe(true);
    }
  );

  test('a coalesced profile request still loads permissions when the second caller requires them', async () => {
    const pending = deferred();
    userApi.getProfileFast.mockReturnValueOnce(pending.promise);
    userApi.getPermissions.mockResolvedValueOnce({ data: ['sales:orders:view'] });
    const profile = auth.fetchUserProfile();
    const authorizedProfile = auth.fetchUserProfile(true);
    pending.resolve({ data: { id: 1, username: 'old-user' } });
    await Promise.all([profile, authorizedProfile]);
    expect(userApi.getProfileFast).toHaveBeenCalledTimes(1);
    expect(auth.hasPermission('sales:orders:view')).toBe(true);
  });

  test('supports the alternative permissions used by MRP and shortage routes', async () => {
    userApi.getPermissions.mockResolvedValueOnce({ data: ['production:mrp:view', 'sales:*'] });
    await auth.fetchUserPermissions();
    expect(auth.hasPermission(['production:shortage', 'production:mrp'])).toBe(false);
    expect(auth.hasChildPermission(['production:shortage', 'production:mrp'])).toBe(true);
    expect(auth.hasPermission(['inventory:*', 'sales:orders:view'])).toBe(true);
    expect(auth.hasPermission(['inventory:*', 'quality:*'])).toBe(false);
  });

  test('rejects malformed permission members without authorizing the session', async () => {
    userApi.getPermissions.mockResolvedValueOnce({ data: ['*', null] });
    await expect(auth.fetchUserPermissions()).rejects.toThrow('权限数据格式不正确');
    expect(auth.hasPermission('sales:orders:view')).toBe(false);
  });

  test('child navigation fallback cannot turn a nested code into a create action grant', async () => {
    userApi.getPermissions.mockResolvedValueOnce({
      data: ['sales:orders:create:review', 'sales:orders:view'],
    });
    await auth.fetchUserPermissions();
    expect(auth.hasChildPermission('sales:orders')).toBe(true);
    expect(auth.hasPermission('sales:orders:create')).toBe(false);
    expect(auth.hasChildPermission('sales:orders:create')).toBe(false);
    expect(auth.hasChildPermission(['sales:orders:create', 'purchase:orders:create'])).toBe(false);
  });

  test.each([1, 2])(
    'only resets theme work when the confirmed account changes to %s',
    async (id) => {
      const theme = useThemeStore();
      const reset = vi.spyOn(theme, 'resetForSession');
      userApi.getProfileFast.mockResolvedValueOnce({ data: { id, username: `user-${id}` } });
      expect(await auth.fetchUserProfile()).toBe(true);
      expect(reset).toHaveBeenCalledTimes(id === 1 ? 0 : 1);
    }
  );

  test('a cookie account change revokes the previous account permissions and pending updates', async () => {
    userApi.getPermissions.mockResolvedValueOnce({ data: ['*'] });
    await auth.fetchUserPermissions();
    const update = deferred();
    userApi.updateProfile.mockReturnValueOnce(update.promise);
    const oldUpdate = auth.updateUser({ realName: 'old change' });
    userApi.getProfileFast.mockResolvedValueOnce({ data: { id: 2, username: 'new-user' } });

    expect(await auth.fetchUserProfile()).toBe(true);
    expect(auth.user.id).toBe(2);
    expect(auth.permissionsLoaded).toBe(false);
    expect(auth.hasPermission('system:users:delete')).toBe(false);
    expect(permissionManager.getUserPermissions()).toBeNull();

    update.resolve({ data: { id: 1, username: 'old-user' } });
    expect(await oldUpdate).toBe(false);
    expect(auth.user.id).toBe(2);
    userApi.getPermissions.mockResolvedValueOnce({ data: ['sales:orders:view'] });
    await auth.fetchUserPermissions();
    expect(auth.hasPermission('sales:orders:view')).toBe(true);
    expect(auth.isAdmin).toBe(false);
  });

  test('a permissions read from before a cookie account change cannot restore old authority', async () => {
    const oldPermissions = deferred();
    userApi.getPermissions
      .mockReturnValueOnce(oldPermissions.promise)
      .mockResolvedValueOnce({ data: ['sales:orders:view'] });
    const staleRead = auth.fetchUserPermissions();
    userApi.getProfileFast.mockResolvedValueOnce({ data: { id: 2, username: 'new-user' } });
    expect(await auth.fetchUserProfile(true)).toBe(true);
    oldPermissions.resolve({ data: ['*'] });
    expect(await staleRead).toBe(false);
    expect(auth.permissions).toEqual(['sales:orders:view']);
  });

  test('clearClientSession resets permissionStore, financeStore, and dictionaryStore memory caches', async () => {
    const { usePermissionStore } = await import('@/stores/permissionStore');
    const { useFinanceStore } = await import('@/stores/finance');
    const { useDictionaryStore } = await import('@/stores/dictionary');

    const permStore = usePermissionStore();
    const financeStore = useFinanceStore();
    const dictStore = useDictionaryStore();

    permStore.roleList = [{ id: 1, name: '管理员' }];
    permStore.menuTree = [{ id: 10, name: '系统管理' }];
    financeStore.isLoaded = true;
    financeStore.taxConfig.defaultVatRate = 99;
    dictStore.isLoaded = true;
    dictStore.types = [{ code: 'OLD_DICT' }];
    dictStore.groups = { GROUP_A: [{ code: 'A1', name: '旧账号字典' }] };

    auth.clearClientSession();

    expect(permStore.roleList).toEqual([]);
    expect(permStore.menuTree).toEqual([]);
    expect(financeStore.isLoaded).toBe(false);
    expect(financeStore.taxConfig.defaultVatRate).not.toBe(99);
    expect(dictStore.isLoaded).toBe(false);
    expect(dictStore.types).toEqual([]);
    expect(dictStore.groups).toEqual({});
  });
});
