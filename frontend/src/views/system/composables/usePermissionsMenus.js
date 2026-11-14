import { ref, reactive, computed, h } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { systemApi } from '@/api'
import menuPermissions from '../../../utils/menuPermissions'
import { getApiErrorMessage } from '@/utils/errorHandler'

export function usePermissionsMenus() {
  const MenuTypeTag = (props) => {
    return h(
      'el-tag',
      {
        type: props.type === 0 ? 'primary' : props.type === 1 ? 'success' : 'warning',
        size: 'small',
      },
      props.type === 0 ? '目录' : props.type === 1 ? '菜单' : '按钮'
    );
  };

  const menuTableRef = ref(null);

  const menuDetailLoading = ref(false);

  const menuList = ref([]);
  // Both menu APIs may return nested records. Keep every menu visible once in the
  // list and use parentId to build the assignment/editor trees below.
  const flattenMenuRows = (source) => {
    const rows = [];
    const seenIds = new Set();
    const seenNodes = new Set();
    const visit = (items, parentId = 0) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item || typeof item !== 'object' || seenNodes.has(item)) continue;
        seenNodes.add(item);
        const row = {
          ...item,
          id: Number(item.id),
          parentId: Number(item.parentId ?? item.parent_id ?? parentId),
          sort: Number(item.sortOrder ?? item.sort ?? 0),
          type: Number(item.type || 0),
        };
        delete row.children;
        delete row.hasChildren;
        if (!seenIds.has(row.id)) {
          seenIds.add(row.id);
          rows.push(row);
        }
        visit(item.children, row.id);
      }
    };
    visit(source);
    return rows;
  };
  const getParentMenuName = (parentId) => {
    if (!parentId || Number(parentId) === 0) return '顶级菜单';
    return menuList.value.find(menu => Number(menu.id) === Number(parentId))?.name || `菜单 #${parentId}`;
  };
  const menuTree = ref([]);
  const menuLoading = ref(false);
  const menuSaveLoading = ref(false);
  const menuDialogVisible = ref(false);
  const menuDialogTitle = ref('新增菜单');
  const menuIsViewMode = ref(false);
  const menuFormRef = ref(null);

  const menuForm = reactive({
    id: null,
    parentId: null,
    name: '',
    path: '',
    component: '',
    permission: '',
    type: 1,
    icon: '',
    sort: 0,
    status: 1,
  });

  const menuRules = {
    name: [{ required: true, message: '请输入菜单名称', trigger: 'blur' }],
    path: [
      {
        validator: (_rule, value, callback) => {
          if (menuForm.type !== 2 && (!value || String(value).trim() === '')) {
            callback(new Error('请输入路由路径'));
            return;
          }
          callback();
        },
        trigger: 'blur',
      },
    ],
    type: [{ required: true, message: '请选择菜单类型', trigger: 'change' }],
  };
  // 添加计算属性来处理菜单树
  const validMenuTree = computed(() => {
    if (!menuTree.value || !Array.isArray(menuTree.value) || menuTree.value.length === 0) {
      return [];
    }
    // 直接返回原始引用，避免创建新对象
    return menuTree.value;
  });
  // 计算菜单树是否有效
  const hasValidMenuTree = computed(() => {
    return Array.isArray(validMenuTree.value) && validMenuTree.value.length > 0;
  });
  // 顶级模块列表（用于快捷操作弹出框）
  const topModules = computed(() => validMenuTree.value || []);

  // 加载菜单数据
  const loadMenus = async () => {
    try {
      menuLoading.value = true;
      // 先尝试使用直接从数据库获取菜单的API，这样可以绕过任何中间处理
      try {
        // 拦截器已解包，response.data 就是业务数据
        const directResponse = await systemApi.getMenusDirect();
        if (directResponse && directResponse.data && Array.isArray(directResponse.data)) {
          const menuData = directResponse.data;

          // 处理直接从数据库获取的菜单数据
          menuList.value = flattenMenuRows(menuData);

          // 构建菜单树
          const treeData = convertToTree(menuList.value);
          menuTree.value = treeData;

          menuLoading.value = false;
          return menuTree.value;
        }
      } catch (error) {
        console.warn('[Permissions] 直连菜单接口失败，降级使用标准菜单接口:', error?.message || error);
      }

      // 如果直接API失败，使用标准API获取菜单列表
      const response = await systemApi.getMenus();

      // 检查响应数据
      if (!response || !response.data) {
        ElMessage.error('加载菜单失败：响应数据无效');
        menuList.value = [];
        menuTree.value = [];
        return [];
      }

      let menuData = response.data;
      // 如果响应数据被包装在data字段中
      if (!Array.isArray(menuData) && menuData.data) {
        menuData = menuData.data;
      }

      if (Array.isArray(menuData)) {
        // 修复：确保所有菜单项都有正确的 id / parentId 格式
        menuList.value = flattenMenuRows(menuData);

        // 构建菜单树
        const treeData = convertToTree(menuList.value);

        // 确保menuTree被正确赋值
        menuTree.value = treeData;

        return menuTree.value; // 返回菜单树数据
      } else {
        ElMessage.error('加载菜单失败：数据格式错误');
        menuTree.value = []; // 确保菜单树是空数组而不是undefined
      }
    } catch (error) {
      console.error('加载菜单失败:', error);

      if (error.response?.status === 401) {
        ElMessage.error('请先登录');
      } else {
        ElMessage.error(`加载菜单失败：${getApiErrorMessage(error, '请稍后重试')}`);
      }
      menuTree.value = []; // 确保菜单树是空数组而不是undefined
    } finally {
      menuLoading.value = false;
    }

    return menuTree.value; // 确保总是返回菜单树数据，即使是空数组
  };
  // 将平铺的菜单列表转换为树形结构
  const convertToTree = (flatList) => {
    if (!flatList || !Array.isArray(flatList) || flatList.length === 0) {
      return [];
    }

    // 创建映射表和结果容器
    const map = {};
    const result = [];

    // 第一次遍历: 创建所有节点的映射
    flatList.forEach((item) => {
      if (!item || typeof item !== 'object') return;

      const id = Number(item.id);
      if (isNaN(id) || id <= 0) {
        return;
      }

      let parentId = 0;
      if (item.parentId !== undefined && item.parentId !== null) {
        parentId = Number(item.parentId);
      }

      // 确保排序字段正确
      const sortValue = Number(item.sortOrder || item.sort || 0);

      map[id] = {
        ...item,
        id,
        parentId,
        sort: sortValue,
        children: [],
      };
    });

    // 第二次遍历: 构建树结构
    Object.values(map).forEach((node) => {
      const parentId = Number(node.parentId || 0);

      if (parentId === 0) {
        // 根节点直接添加到结果中
        result.push(node);
      } else if (map[parentId]) {
        // 将当前节点添加为父节点的子节点
        map[parentId].children.push(node);
      } else {
        // 找不到父节点，作为顶级节点添加
        result.push(node);
      }
    });

    // 对所有节点进行排序
    const sortNodes = (nodes) => {
      if (!nodes || !Array.isArray(nodes)) return;

      // 按sort字段排序
      nodes.sort((a, b) => (a.sort || 0) - (b.sort || 0));

      // 递归对子节点排序
      nodes.forEach((node) => {
        if (node.children && node.children.length > 0) {
          sortNodes(node.children);
        }
      });
    };

    sortNodes(result);

    return result;
  };

  // 切换菜单显示状态（菜单状态不能复用角色接口）
  const handleToggleMenuStatus = async (row) => {
    if (menuDetailLoading.value) return;
    const statusText = String(row.status) === '1' ? '隐藏' : '显示';
    const newStatus = String(row.status) === '1' ? 0 : 1;
    menuDetailLoading.value = true;
    try {
      await systemApi.updateMenuStatus(row.id, { status: newStatus });
      row.status = newStatus;
      if (menuIsViewMode.value && menuForm.id === row.id) menuForm.status = newStatus;
      ElMessage.success(`${statusText}成功`);
      await loadMenus();
    } catch (error) {
      console.error(`${statusText}菜单失败:`, error);
      ElMessage.error(getApiErrorMessage(error, `${statusText}失败`));
    } finally {
      menuDetailLoading.value = false;
    }
  };

  // 新增菜单
  const showAddMenuDialog = () => {
    if (menuSaveLoading.value) return;
    menuDialogTitle.value = '新增菜单';
    menuIsViewMode.value = false;
    resetMenuForm();
    menuForm.parentId = 0; // 默认顶级菜单
    menuDialogVisible.value = true;
  };
  // 查看菜单
  const handleViewMenu = (row) => {
    if (menuSaveLoading.value) return;
    menuDialogTitle.value = '查看菜单';
    menuIsViewMode.value = false; // 重置编辑状态，确保表单可赋值
    resetMenuForm();

    menuIsViewMode.value = true;
    Object.assign(menuForm, row);
    menuForm.status = Number(row.status);
    menuForm.type = Number(row.type);
    menuDialogVisible.value = true;
  };
  // 添加子菜单
  const handleAddChildMenu = (row) => {
    if (menuSaveLoading.value) return;
    menuDialogTitle.value = '新增子菜单';
    menuIsViewMode.value = false;
    resetMenuForm();
    menuForm.parentId = row.id;

    // 如果父级是目录，则子级默认为菜单
    if (row.type === 0) {
      menuForm.type = 1;
    }
    // 如果父级是菜单，则子级默认为按钮
    else if (row.type === 1) {
      menuForm.type = 2;
    }

    menuDialogVisible.value = true;
  };
  // 编辑菜单
  const handleEditMenu = (row) => {
    if (menuSaveLoading.value) return;
    menuDialogTitle.value = '编辑菜单';
    menuIsViewMode.value = false;
    resetMenuForm();

    // 填充表单数据
    Object.keys(menuForm).forEach((key) => {
      if (key in row) {
        menuForm[key] = row[key];
      }
    });

    menuDialogVisible.value = true;
  };
  // 删除菜单
  const handleDeleteMenu = (row) => {
    if (menuDetailLoading.value) return;
    ElMessageBox.confirm('确认要删除该菜单吗？删除后不可恢复！', '警告', {
      confirmButtonText: '确认',
      cancelButtonText: '取消',
      type: 'warning',
    })
      .then(async () => {
        if (menuDetailLoading.value) return;
        menuDetailLoading.value = true;
        try {
          await systemApi.deleteMenu(row.id);
          ElMessage.success('删除成功');
          if (menuIsViewMode.value && menuForm.id === row.id) menuDialogVisible.value = false;
          loadMenus(); // 重新加载菜单数据
        } catch (error) {
          console.error('删除失败:', error);
          ElMessage.error(`删除失败：${getApiErrorMessage(error, '请稍后重试')}`);
        } finally {
          menuDetailLoading.value = false;
        }
      })
      .catch(() => {});
  };


  // 重置菜单表单
  const resetMenuForm = () => {
    menuForm.id = null;
    menuForm.parentId = null;
    menuForm.name = '';
    menuForm.path = '';
    menuForm.component = '';
    menuForm.permission = '';
    menuForm.type = 1;
    menuForm.icon = '';
    menuForm.sort = 0;
    menuForm.status = 1;

    // 清除校验
    if (menuFormRef.value) {
      menuFormRef.value.resetFields();
    }
  };
  // 导入菜单数据
  const importMenuData = async () => {
    ElMessageBox.confirm('确认要导入完整的菜单数据吗？这将覆盖现有的菜单配置。', '确认导入', {
      confirmButtonText: '确认',
      cancelButtonText: '取消',
      type: 'warning',
    })
      .then(async () => {
        try {
          await systemApi.importMenus(menuPermissions);
          ElMessage.success('菜单数据导入成功');
          loadMenus(); // 重新加载菜单数据
        } catch (error) {
          console.error('导入菜单数据失败:', error);
          ElMessage.error(`导入菜单数据失败：${getApiErrorMessage(error, '请稍后重试')}`);
        }
      })
      .catch(() => {});
  };

  const menuDeleteDepth = row => {
    let current = row
    let depth = 0
    const visited = new Set([String(row.id)])
    while (current?.parentId) {
      const parentId = String(current.parentId)
      if (visited.has(parentId)) break
      visited.add(parentId)
      depth++
      current = menuList.value.find(menu => String(menu.id) === parentId)
    }
    return depth
  }
  const isCoreMenu = row => !Number(row.parentId) && Number(row.type) === 0
  const menuBatchActions = [
    { key: 'show', label: '显示', type: 'success', permission: 'system:permissions:manage', canRun: row => String(row.status) !== '1', execute: row => systemApi.updateMenuStatus(row.id, { status: 1 }) },
    { key: 'hide', label: '隐藏', type: 'warning', permission: 'system:permissions:manage', canRun: row => String(row.status) === '1', execute: row => systemApi.updateMenuStatus(row.id, { status: 0 }) },
    { key: 'delete', label: '删除', type: 'danger', permission: 'system:permissions:manage', canRun: row => String(row.status) !== '1' && !isCoreMenu(row), skipReason: row => isCoreMenu(row) ? '系统顶级目录不能删除' : '请先隐藏菜单', compareRows: (left, right) => menuDeleteDepth(right) - menuDeleteDepth(left), execute: row => systemApi.deleteMenu(row.id) }
  ]

  return {
    MenuTypeTag,
    menuTableRef,
    menuDetailLoading,
    menuList,
    flattenMenuRows,
    getParentMenuName,
    menuTree,
    menuLoading,
    menuSaveLoading,
    menuDialogVisible,
    menuDialogTitle,
    menuIsViewMode,
    menuFormRef,
    menuForm,
    menuRules,
    validMenuTree,
    hasValidMenuTree,
    topModules,
    loadMenus,
    convertToTree,
    handleToggleMenuStatus,
    showAddMenuDialog,
    handleViewMenu,
    handleAddChildMenu,
    handleEditMenu,
    handleDeleteMenu,
    resetMenuForm,
    importMenuData,
    menuBatchActions,
  }
}
