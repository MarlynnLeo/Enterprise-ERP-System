import { defineStore } from 'pinia';
import { watch } from 'vue';
// 不能从 '@/api' 汇总入口导入：该入口会把全部业务 API 模块带入首屏依赖图。
import { systemApi } from '@/api/system';

let inflightDictionaryPromise = null;

export const useDictionaryStore = defineStore('dictionary', {
  state: () => ({
    // 全局业务数据字典映射
    types: [],
    // 按分组分类的数据
    groups: {},
    isLoaded: false,
    isLoading: false,
    _generation: 0
  }),

  // 全局无需 getters 封壳，统一迁移至 actions 以获取纯净的响应式代理追踪
  getters: {
    // Vue 3 Pinia: Getter 返回高阶函数时，外部包裹的 Computed 依赖可能追踪失效。
    // 所以清空这些闭合函数，降维至 Actions.
  },

  actions: {
    /**
     * 获取指定分组的 code -> name 映射
     */
    getMap(groupCode) {
      // 强制读取代理引用触发响应追踪
      const groups = this.groups;
      const group = groups[groupCode] || [];
      const map = {};
      group.forEach(item => {
        map[item.code] = item.name;
      });
      return map;
    },

    /**
     * 获取指定分组的选项列表 (供 el-select 使用)
     */
    getOptions(groupCode) {
      const groups = this.groups;
      const group = groups[groupCode] || [];
      return group.map(item => ({
        value: item.code,
        label: item.name
      }));
    },

    /**
     * 获取指定分组下某个 code 的名称
     */
    getText(groupCode, code) {
      const groups = this.groups;
      const group = groups[groupCode] || [];
      const normalizedCode = String(code || '').trim().toLowerCase();
      const item = group.find(i =>
        i.code === code ||
        String(i.code || '').toLowerCase() === normalizedCode ||
        i.name === code
      );
      return item ? item.name : code;
    },

    /**
     * 获取指定分组下某个 code 的标签颜色
     */
    getColor(groupCode, code) {
      const groups = this.groups;
      const group = groups[groupCode] || [];
      const normalizedCode = String(code || '').trim().toLowerCase();
      const item = group.find(i =>
        i.code === code ||
        String(i.code || '').toLowerCase() === normalizedCode ||
        i.name === code
      );
      return item?.tagType || item?.tag_type || 'info';
    },

    resetForSession() {
      this._generation += 1;
      inflightDictionaryPromise = null;
      this.types = [];
      this.groups = {};
      this.isLoaded = false;
      this.isLoading = false;
    },

    /**
     * 初始化/刷新全局业务字典（并发调用共享同一 Promise，确保调用方等待真实加载完成）
     */
    async fetchDictionary(force = false) {
      if (this.isLoaded && !force) return;
      if (this.isLoading && inflightDictionaryPromise && !force) {
        return inflightDictionaryPromise;
      }

      const generation = this._generation;
      this.isLoading = true;

      const requestPromise = (async () => {
        try {
          const apiToUse = systemApi;
          if (!apiToUse || typeof apiToUse.getBusinessTypeDictionary !== 'function') {
            console.error('[Dictionary Store] 无法找到 getBusinessTypeDictionary API');
            return;
          }

          const response = await apiToUse.getBusinessTypeDictionary();
          if (generation !== this._generation) return;
          if (response?.data) {
            const allTypes = Array.isArray(response.data) ? response.data : (response.data.list || []);
            this.types = allTypes;

            const newGroups = {};
            allTypes.forEach(item => {
              const groupCode = item.groupCode || item.group_code;
              if (!groupCode) return;
              if (!newGroups[groupCode]) {
                newGroups[groupCode] = [];
              }
              newGroups[groupCode].push(item);
            });

            this.groups = newGroups;
            this.isLoaded = true;
          }
        } catch (error) {
          console.error('[Dictionary Store] 初始化字典错误:', error);
        } finally {
          if (generation === this._generation) {
            this.isLoading = false;
          }
          if (inflightDictionaryPromise === requestPromise) {
            inflightDictionaryPromise = null;
          }
        }
      })();

      inflightDictionaryPromise = requestPromise;
      return requestPromise;
    }
  }
});

/**
 * 监听认证会话状态，登录或会话恢复时自动拉取字典，登出或切换账号时自动重置会话字典
 */
export const watchAuthenticatedDictionary = (pinia, authStore) => {
  const dictionaryStore = useDictionaryStore(pinia);
  let lastOwner = null;

  return watch(
    () => [
      Boolean(authStore.isAuthenticated),
      authStore.user?.id ?? authStore.user?.username ?? null
    ],
    ([authenticated, owner]) => {
      if (!authenticated) {
        lastOwner = null;
        dictionaryStore.resetForSession();
        return;
      }
      const forceReload = lastOwner !== null && owner !== null && lastOwner !== owner;
      lastOwner = owner;
      dictionaryStore.fetchDictionary(forceReload).catch(() => {});
    },
    { immediate: true }
  );
};
