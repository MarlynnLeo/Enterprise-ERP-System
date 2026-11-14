import { ref, reactive, computed } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { systemApi } from '@/api'

export function usePermissionsRoles() {
  const roleTableRef = ref(null);

  const roleDetailLoading = ref(false);

  const roleList = ref([]);
  const roleLoading = ref(false);
  const roleSaveLoading = ref(false);
  const roleDialogVisible = ref(false);
  const roleDialogTitle = ref('新增角色');
  const roleIsViewMode = ref(false);
  const roleFormRef = ref(null);
  // 角色分页相关
  const roleTotal = ref(0);
  const rolePageSize = ref(10);
  const roleCurrentPage = ref(1);

  const currentRole = ref({});

  const currentRoleProfile = computed(() => currentRole.value?.accessProfile || null);
  const formatRoleModules = (modules = []) => {
    if (!Array.isArray(modules) || modules.length === 0) return '';
    if (modules.includes('*')) return '全部模块';
    return modules.join('、');
  };
  const roleForm = reactive({
    id: null,
    name: '',
    code: '',
    description: '',
    status: 1,
  });

  const roleRules = {
    name: [
      { required: true, message: '请输入角色名称', trigger: 'blur' },
      { min: 2, max: 30, message: '角色名称长度在 2 到 30 个字符之间', trigger: 'blur' },
    ],
    code: [
      { required: true, message: '请输入角色编码', trigger: 'blur' },
      {
        pattern: /^[a-zA-Z_][a-zA-Z0-9_]*$/,
        message: '编码只能包含英文字母、数字和下划线，且必须以字母或下划线开头',
        trigger: 'blur',
      },
    ],
  };

  // 加载角色列表
  const loadRoles = async () => {
    roleLoading.value = true;
    try {
      const params = {
        page: roleCurrentPage.value,
        limit: rolePageSize.value,
      };
      const response = await systemApi.getRoles(params);

      // 确保处理的是数组数据
      const responseData = response.data;
      const rolesData =
        responseData?.data ||
        responseData?.list ||
        responseData?.rows ||
        (Array.isArray(responseData) ? responseData : []);

      roleList.value = rolesData;

      // 从多级结构中安全提取总数
      let totalCount = 0;
      if (responseData?.total !== undefined) {
        totalCount = Number(responseData.total);
      } else if (responseData?.count !== undefined) {
        totalCount = Number(responseData.count);
      } else if (Array.isArray(rolesData)) {
        totalCount = rolesData.length;
      }
      roleTotal.value = totalCount;
    } catch {
      roleList.value = []; // 确保错误时也是空数组
      roleTotal.value = 0;
      ElMessage.error('加载角色列表失败');
    } finally {
      roleLoading.value = false;
    }
  };
  // 角色分页处理
  const handleRoleSizeChange = (newSize) => {
    rolePageSize.value = newSize;
    loadRoles();
  };
  const handleRoleCurrentChange = (newPage) => {
    roleCurrentPage.value = newPage;
    loadRoles();
  };

  // 新增角色
  const showAddRoleDialog = () => {
    if (roleSaveLoading.value) return;
    roleDialogTitle.value = '新增角色';
    roleIsViewMode.value = false;
    resetRoleForm();
    roleDialogVisible.value = true;
  };
  // 查看角色
  const handleViewRole = (row) => {
    if (roleSaveLoading.value) return;
    roleDialogTitle.value = '查看角色';
    roleIsViewMode.value = true;
    Object.assign(roleForm, row);
    // 特殊处理状态展示
    roleForm.status = Number(row.status);
    roleDialogVisible.value = true;
  };
  // 编辑角色
  const handleEditRole = (row) => {
    if (roleSaveLoading.value) return;
    roleDialogTitle.value = '编辑角色';
    roleIsViewMode.value = false;
    resetRoleForm();

    // 填充表单数据
    Object.keys(roleForm).forEach((key) => {
      if (key in row) {
        roleForm[key] = row[key];
      }
    });
    roleForm.status = Number(row.status);

    roleDialogVisible.value = true;
  };
  // 切换角色状态（el-popconfirm 已在模板中处理确认，此处直接执行）
  const handleToggleRoleStatus = async (row) => {
    if (roleDetailLoading.value) return;
    const statusText = String(row.status) === '1' ? '禁用' : '启用';
    const newStatus = String(row.status) === '1' ? 0 : 1;
    roleDetailLoading.value = true;
    try {
      await systemApi.updateRoleStatus(row.id, { status: newStatus });
      row.status = newStatus;
      if (roleIsViewMode.value && roleForm.id === row.id) roleForm.status = newStatus;
      ElMessage.success(`${statusText}成功`);
      await loadRoles();
    } catch (error) {
      console.error(`${statusText}失败:`, error);
      ElMessage.error(`${statusText}失败`);
    } finally {
      roleDetailLoading.value = false;
    }
  };

  // 重置角色表单
  const resetRoleForm = () => {
    roleForm.id = null;
    roleForm.name = '';
    roleForm.code = '';
    roleForm.description = '';
    roleForm.status = 1;

    // 清除校验
    if (roleFormRef.value) {
      roleFormRef.value.resetFields();
    }
  };

  const roleBatchActions = [
    { key: 'enable', label: '启用', type: 'success', permission: 'system:permissions:manage', canRun: row => String(row.status) !== '1', execute: row => systemApi.updateRoleStatus(row.id, { status: 1 }) },
    { key: 'disable', label: '禁用', type: 'warning', permission: 'system:permissions:manage', canRun: row => String(row.status) === '1', execute: row => systemApi.updateRoleStatus(row.id, { status: 0 }) }
  ]

  return {
    roleTableRef,
    roleDetailLoading,
    roleList,
    roleLoading,
    roleSaveLoading,
    roleDialogVisible,
    roleDialogTitle,
    roleIsViewMode,
    roleFormRef,
    roleTotal,
    rolePageSize,
    roleCurrentPage,
    currentRole,
    currentRoleProfile,
    formatRoleModules,
    roleForm,
    roleRules,
    loadRoles,
    handleRoleSizeChange,
    handleRoleCurrentChange,
    showAddRoleDialog,
    handleViewRole,
    handleEditRole,
    handleToggleRoleStatus,
    resetRoleForm,
    roleBatchActions,
  }
}
