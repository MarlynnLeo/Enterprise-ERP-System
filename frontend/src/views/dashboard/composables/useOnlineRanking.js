import { computed, onScopeDispose, ref, watch } from 'vue';
import { userApi } from '@/api/user';
import { useAuthStore } from '@/stores/auth';

const RANKING_CACHE_DURATION = 60 * 1000;

export function useOnlineRanking() {
  const auth = useAuthStore();
  const onlineTimeRanking = ref([]);
  const rankingLoading = ref(false);
  const rankingDate = ref('');
  let cache;
  let pending;
  let requestController;
  let revision = 0;
  let disposed = false;
  const owner = computed(() =>
    JSON.stringify([
      auth.user?.id,
      auth.isAuthenticated,
      auth.permissionsLoaded,
      [...auth.permissions].sort(),
    ])
  );

  const clearData = () => {
    onlineTimeRanking.value = [];
    rankingDate.value = '';
    cache = undefined;
  };
  const invalidate = () => {
    revision++;
    requestController?.abort();
    requestController = undefined;
    pending = undefined;
    rankingLoading.value = false;
    clearData();
  };
  watch(owner, invalidate, { flush: 'sync' });
  onScopeDispose(() => {
    disposed = true;
    invalidate();
  });

  const canViewOnlineRanking = () =>
    ['dashboard', 'system:monitor', 'system:users:view', 'system:users'].some((permission) =>
      auth.hasPermission(permission)
    );

  const fetchOnlineTimeRanking = (forceRefresh = false) => {
    if (disposed || !canViewOnlineRanking()) {
      invalidate();
      return Promise.resolve();
    }
    if (pending && !forceRefresh) return pending;
    if (!forceRefresh && cache && Date.now() - cache.time < RANKING_CACHE_DURATION) {
      onlineTimeRanking.value = cache.rankings;
      rankingDate.value = cache.date;
      return Promise.resolve();
    }

    requestController?.abort();
    const controller = new AbortController();
    requestController = controller;
    const requestRevision = ++revision;
    const generation = auth.getSessionGeneration();
    const principal = owner.value;
    const isCurrent = () =>
      !disposed &&
      !controller.signal.aborted &&
      requestRevision === revision &&
      generation === auth.getSessionGeneration() &&
      principal === owner.value;

    rankingLoading.value = true;
    pending = (async () => {
      try {
        const response = await userApi.getOnlineTimeRanking(undefined, {
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        const payload = response.data;
        if (!Array.isArray(payload?.rankings)) throw new Error('在线时长排行榜响应格式错误');
        const { rankings, date = new Date().toLocaleDateString('zh-CN') } = payload;
        onlineTimeRanking.value = rankings;
        rankingDate.value = date;
        cache = { rankings, date, time: Date.now() };
      } catch (error) {
        if (!isCurrent()) return;
        clearData();
        if (error.response?.status !== 403) console.error('获取在线时长排行榜失败', error);
      } finally {
        if (requestRevision === revision) {
          if (!isCurrent()) clearData();
          requestController = undefined;
          pending = undefined;
          rankingLoading.value = false;
        }
      }
    })();
    return pending;
  };

  return {
    onlineTimeRanking,
    rankingLoading,
    rankingDate,
    fetchOnlineTimeRanking,
  };
}
