import { ref, computed, watch, nextTick } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElLoading } from 'element-plus/es/components/loading/index'
import { getApiErrorMessage } from '@/utils/errorHandler'

export function usePermissionTreeHelpers({
  permissionTreeRef,
  permissionDialogVisible,
  permissionSaveLoading,
  menuLoading,
  currentRole,
  selectedMenuIds,
  halfCheckedMenuIds,
  loadMenus,
  canGrantMenu,
  isPermissionSessionCurrent,
  getRequestId,
  isDisposed,
}) {
  const rolePermissionBaselines = new Map();

  // 权限搜索关键词
  const permSearchKeyword = ref('');

  // 已选权限计数
  const permSelectedCount = computed(() => {
    return selectedMenuIds.value?.length || 0;
  });
  // 完整选中计数
  const permCheckedCount = computed(() => {
    if (!permissionTreeRef.value) return selectedMenuIds.value?.length || 0;
    try {
      return permissionTreeRef.value.getCheckedKeys().length;
    } catch {
      return 0;
    }
  });
  // 半选中计数
  const permHalfCheckedCount = computed(() => {
    if (!permissionTreeRef.value) return 0;
    try {
      return permissionTreeRef.value.getHalfCheckedKeys().length;
    } catch {
      return 0;
    }
  });
  // 搜索过滤树节点
  const filterNode = (value, data) => {
    if (!value) return true;
    const kw = value.toLowerCase();
    return (
      (data.name && data.name.toLowerCase().includes(kw)) ||
      (data.permission && data.permission.toLowerCase().includes(kw))
    );
  };
  // A module shortcut is an explicit bulk grant; individual checks never cascade.
  const collectModuleNodes = node => [node, ...(node.children || []).flatMap(collectModuleNodes)];
  const moduleGrantIds = node => {
    return collectModuleNodes(node)
      .filter(menu => canGrantMenu(menu) || selectedMenuIds.value.includes(menu.id))
      .map(menu => menu.id);
  };
  // 切换模块全选/取消全选
  const toggleModuleCheck = (moduleData) => {
    if (!permissionTreeRef.value || !isPermissionSessionCurrent()) return;
    const leafIds = moduleGrantIds(moduleData);
    const checked = permissionTreeRef.value.getCheckedKeys();
    const allChecked = leafIds.length > 0 && leafIds.every((id) => checked.includes(id));
    leafIds.forEach((id) => permissionTreeRef.value.setChecked(id, !allChecked, false));
    handleTreeCheck();
  };
  // 模块是否全选
  const isModuleFullyChecked = (moduleData) => {
    if (!permissionTreeRef.value) return false;
    const leafIds = moduleGrantIds(moduleData);
    if (leafIds.length === 0) return false;
    const checked = permissionTreeRef.value.getCheckedKeys();
    return leafIds.every((id) => checked.includes(id));
  };
  // 模块是否半选
  const isModuleIndeterminate = (moduleData) => {
    if (!permissionTreeRef.value) return false;
    const leafIds = moduleGrantIds(moduleData);
    if (leafIds.length === 0) return false;
    const checked = permissionTreeRef.value.getCheckedKeys();
    const count = leafIds.filter((id) => checked.includes(id)).length;
    return count > 0 && count < leafIds.length;
  };
  // 获取模块已选计数
  const getModuleCheckedCount = (moduleData) => {
    if (!permissionTreeRef.value) return '0';
    const leafIds = moduleGrantIds(moduleData);
    const checked = permissionTreeRef.value.getCheckedKeys();
    const count = leafIds.filter((id) => checked.includes(id)).length;
    return `${count}/${leafIds.length}`;
  };
  // 监听搜索关键词变化，触发树过滤
  watch(permSearchKeyword, (val) => {
    if (permissionTreeRef.value) {
      permissionTreeRef.value.filter(val);
    }
  });

  // 展开所有节点
  const expandAll = () => {
    if (!permissionTreeRef.value) {
      return;
    }
    try {
      // 使用Element Plus内置方法
      if (typeof permissionTreeRef.value.expandAll === 'function') {
        permissionTreeRef.value.expandAll();
      } else {
        // 手动展开所有节点
        const store = permissionTreeRef.value.store;
        if (store && store.nodesMap) {
          Object.keys(store.nodesMap).forEach((nodeId) => {
            const node = store.nodesMap[nodeId];
            if (node && node.childNodes && node.childNodes.length > 0) {
              node.expanded = true;
            }
          });
        }
      }
      // 应用选中状态（使用 nextTick 代替定时器）
      nextTick(() => {
        forceApplyCheckedState();
      });
    } catch (error) {
      console.error('展开所有节点失败:', error);
    }
  };

  const ensureNumericIds = (ids) => {
    if (!Array.isArray(ids)) return [];

    // 过滤并转换所有ID为数字类型
    return ids
      .map((id) => {
        const numId = Number(id);
        return !isNaN(numId) && numId > 0 ? numId : null;
      })
      .filter((id) => id !== null);
  };
  const getRolePermissionBaseline = (roleId) => rolePermissionBaselines.get(Number(roleId)) || [];
  const setRolePermissionBaseline = (roleId, checkedIds) => {
    rolePermissionBaselines.set(Number(roleId), [...new Set(ensureNumericIds(checkedIds))]);
  };
  // 优化的权限状态应用函数，减少重试警告
  const forceApplyCheckedState = () => {
    if (!permissionTreeRef.value || !permissionDialogVisible.value) return;
    permissionTreeRef.value.setCheckedKeys(ensureNumericIds(selectedMenuIds.value));
  };

  // 折叠所有节点
  const collapseAll = () => {
    if (!permissionTreeRef.value) {
      return;
    }
    try {
      // 使用Element Plus内置方法
      if (typeof permissionTreeRef.value.collapseAll === 'function') {
        permissionTreeRef.value.collapseAll();
      } else {
        // 手动折叠所有节点
        const store = permissionTreeRef.value.store;
        if (store && store.nodesMap) {
          Object.keys(store.nodesMap).forEach((nodeId) => {
            const node = store.nodesMap[nodeId];
            if (node && node.level === 1) {
              // 只折叠顶级节点
              node.expanded = false;
            }
          });
        }
      }
    } catch (error) {
      console.error('折叠所有节点失败:', error);
    }
  };

  // Refresh against the current permission dialog and always release the overlay.
  const refreshMenuTree = async () => {
    if (isDisposed() || permissionSaveLoading.value || menuLoading.value) return;
    const requestId = getRequestId();
    const loading = ElLoading.service({
      lock: true,
      text: '正在刷新菜单数据...',
      background: 'color-mix(in srgb, var(--ds-black) 70%, transparent)',
    });
    try {
      const menus = await loadMenus();
      if (isDisposed() || requestId !== getRequestId() || !permissionDialogVisible.value) return;
      if (!menus.length) {
        ElMessage.error('菜单数据为空，请检查配置或重新刷新');
        return;
      }
      await nextTick();
      if (isDisposed() || requestId !== getRequestId() || !permissionDialogVisible.value) return;
      expandAll();
      ElMessage.success('菜单数据刷新成功');
    } catch (error) {
      if (!isDisposed() && requestId === getRequestId()) {
        ElMessage.error(`刷新菜单树失败：${getApiErrorMessage(error, '请稍后重试')}`);
      }
    } finally {
      loading.close();
    }
  };

  // 同步树状态到当前对话框的响应式变量
  const handleCheckChange = () => {
    handleTreeCheck();
  };
  // 优化handleTreeCheck函数，移除多余日志
  const handleTreeCheck = () => {
    try {
      if (permissionTreeRef.value && currentRole.value && currentRole.value.id) {
        // 获取当前所有选中和半选状态
        const checkedKeys = permissionTreeRef.value.getCheckedKeys();
        const halfCheckedKeys = permissionTreeRef.value.getHalfCheckedKeys();

        // 确保数据类型一致
        const numericCheckedKeys = ensureNumericIds(checkedKeys);
        const numericHalfCheckedKeys = ensureNumericIds(halfCheckedKeys);

        // 保存当前选中状态到响应式变量，确保使用最新状态
        selectedMenuIds.value = numericCheckedKeys;
        halfCheckedMenuIds.value = numericHalfCheckedKeys;
      }
    } catch (err) {
      console.error('处理树节点选中状态失败:', err);
    }
  };

  return {
    permSearchKeyword,
    permSelectedCount,
    permCheckedCount,
    permHalfCheckedCount,
    filterNode,
    toggleModuleCheck,
    isModuleFullyChecked,
    isModuleIndeterminate,
    getModuleCheckedCount,
    expandAll,
    ensureNumericIds,
    getRolePermissionBaseline,
    setRolePermissionBaseline,
    forceApplyCheckedState,
    collapseAll,
    refreshMenuTree,
    handleCheckChange,
    handleTreeCheck,
  }
}
