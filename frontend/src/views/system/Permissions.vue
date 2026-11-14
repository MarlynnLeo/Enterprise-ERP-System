<!--
/**
 * Permissions.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page permissions-container">
    <PageHeader title="权限管理" subtitle="管理角色与菜单权限" />
    <!-- 表格区域 -->
    <el-card class="data-card">
      <template #header>
        <div class="card-header">
          <span>权限管理</span>
          <el-radio-group v-model="activeTab" size="small">
            <el-radio-button value="roles">角色管理</el-radio-button>
            <el-radio-button value="menus">菜单权限</el-radio-button>
          </el-radio-group>
        </div>
      </template>
      <!-- 角色管理 -->
      <div v-if="activeTab === 'roles'">
        <div class="role-header">
          <h3>系统角色</h3>
          <div class="role-header-actions">
            <el-button
              type="primary"
              v-permission="'system:permissions:manage'"
              @click="showAddRoleDialog"
              >新增角色</el-button
            >
          </div>
        </div>

        <BusinessTable ref="roleTableRef" title="权限管理" :loading="roleLoading" :batch-actions="roleBatchActions" :batch-loading="roleDetailLoading || roleSaveLoading || permissionSaveLoading" :batch-refresh="loadRoles"
          :data="roleList"
          class="table-row-click w-full"
          border
          v-loading="roleLoading"
          @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleViewRole(row))"
        >
          <template #empty>
            <EmptyState description="暂无角色数据" />
          </template>
          <el-table-column prop="name" label="角色名称" width="160"></el-table-column>
          <el-table-column prop="code" label="角色编码" width="160"></el-table-column>
          <el-table-column label="岗位范围" min-width="220">
            <template #default="scope">
              <div class="role-scope-cell">
                <el-tag
                  :type="scope.row.accessProfile?.superAdmin ? 'danger' : scope.row.accessProfile?.managed ? 'success' : 'info'"
                  size="small"
                >
                  {{ scope.row.accessProfile?.label || '自定义' }}
                </el-tag>
                <span v-if="scope.row.accessProfile?.modules?.length" class="role-scope-modules">
                  {{ formatRoleModules(scope.row.accessProfile.modules) }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="角色描述" min-width="280"></el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="scope">
              <el-tag :type="String(scope.row.status) === '1' ? 'success' : 'danger'">
                {{ String(scope.row.status) === '1' ? '启用' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" width="180"></el-table-column>
          <template #actions="scope">
              <div class="table-actions">
                <el-popconfirm
                  v-if="String(scope.row.status) !== '1'"
                  title="确定要启用该角色吗？"
                  @confirm="handleToggleRoleStatus(scope.row)"
                >
                  <template #reference>
                    <el-button
                      size="small"
                      type="success"
                      v-permission="'system:permissions:manage'"
                    >
                      <el-icon><Check /></el-icon> 启用
                    </el-button>
                  </template>
                </el-popconfirm>
                <el-popconfirm
                  v-if="String(scope.row.status) === '1'"
                  title="确定要禁用该角色吗？"
                  @confirm="handleToggleRoleStatus(scope.row)"
                  confirm-button-type="danger"
                >
                  <template #reference>
                    <el-button
                      size="small"
                      type="warning"
                      v-permission="'system:permissions:manage'"
                    >
                      <el-icon><Close /></el-icon> 禁用
                    </el-button>
                  </template>
                </el-popconfirm>
                <el-button
                  v-if="String(scope.row.status) !== '1'"
                  type="primary"
                  size="small"
                  v-permission="'system:permissions:manage'"
                  @click="handleEditRole(scope.row)"
                  ><el-icon><Edit /></el-icon> 编辑</el-button
                >
                <el-button
                  type="info"
                  size="small"
                  v-permission="'system:permissions:manage'"
                  @click="handleRolePermission(scope.row)"
                >
                  <el-icon><Setting /></el-icon> 分配权限
                </el-button>
              </div>
            </template>
        </BusinessTable>
        <!-- 角色分页 -->
        <div class="pagination-container flex-end mt-20">
          <el-pagination
            background
            layout="total, sizes, prev, pager, next, jumper"
            :total="roleTotal"
            :page-size="rolePageSize"
            :current-page="roleCurrentPage"
            @size-change="handleRoleSizeChange"
            @current-change="handleRoleCurrentChange"
          >
          </el-pagination>
        </div>
      </div>
      <!-- 菜单权限 -->
      <div v-if="activeTab === 'menus'">
        <div class="menu-header">
          <h3>菜单权限</h3>
          <div>
            <el-button
              type="primary"
              v-permission="'system:permissions:manage'"
              @click="showAddMenuDialog"
              >新增菜单</el-button
            >
            <el-button
              type="success"
              v-permission="'system:permissions:manage'"
              @click="importMenuData"
              >导入完整菜单</el-button
            >
          </div>
        </div>

        <BusinessTable ref="menuTableRef" title="权限管理" :loading="menuLoading" :batch-actions="menuBatchActions" :batch-loading="menuDetailLoading || menuSaveLoading" :batch-refresh="loadMenus"
          :data="menuList"
          class="table-row-click w-full"
          border
          row-key="id"
          v-loading="menuLoading"
          :default-sort="{ prop: 'sort', order: 'ascending' }"
          @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleViewMenu(row))"
        >
          <template #empty>
            <EmptyState description="暂无菜单数据" />
          </template>
          <el-table-column prop="name" label="菜单名称" width="190">
            <template #default="scope">
              <span v-if="scope.row.icon" class="menu-icon">
                <el-icon><component :is="getIconComponent(scope.row.icon)" /></el-icon>
              </span>
              {{ scope.row.name }}
              <menu-type-tag :type="scope.row.type" />
            </template>
          </el-table-column>
          <el-table-column label="上级菜单" min-width="170" show-overflow-tooltip>
            <template #default="scope">{{ getParentMenuName(scope.row.parentId) }}</template>
          </el-table-column>
          <el-table-column prop="path" label="路由路径" width="280"></el-table-column>
          <el-table-column label="菜单类型" width="120">
            <template #default="scope">
              <menu-type-tag :type="scope.row.type" />
            </template>
          </el-table-column>
          <el-table-column prop="permission" label="权限标识" width="300"></el-table-column>
          <el-table-column prop="icon" label="图标" width="100">
            <template #default="scope">
              <el-icon v-if="scope.row.icon">
                <component :is="getIconComponent(scope.row.icon)" />
              </el-icon>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column prop="sort" label="排序" width="80"></el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="scope">
              <el-tag :type="String(scope.row.status) === '1' ? 'success' : 'danger'">
                {{ String(scope.row.status) === '1' ? '显示' : '隐藏' }}
              </el-tag>
            </template>
          </el-table-column>
          <template #actions="scope">
              <div class="table-actions">
                <el-popconfirm
                  v-if="String(scope.row.status) !== '1'"
                  title="确定要显示该菜单吗？"
                  @confirm="handleToggleMenuStatus(scope.row)"
                >
                  <template #reference>
                    <el-button
                      size="small"
                      type="success"
                      v-permission="'system:permissions:manage'"
                    >
                      <el-icon><Check /></el-icon> 显示
                    </el-button>
                  </template>
                </el-popconfirm>
                <el-popconfirm
                  v-if="String(scope.row.status) === '1'"
                  title="确定要隐藏该菜单吗？"
                  @confirm="handleToggleMenuStatus(scope.row)"
                  confirm-button-type="danger"
                >
                  <template #reference>
                    <el-button
                      size="small"
                      type="warning"
                      v-permission="'system:permissions:manage'"
                    >
                      <el-icon><Close /></el-icon> 隐藏
                    </el-button>
                  </template>
                </el-popconfirm>
                <el-button
                  v-if="String(scope.row.status) !== '1'"
                  type="primary"
                  size="small"
                  v-permission="'system:permissions:manage'"
                  @click="handleEditMenu(scope.row)"
                  ><el-icon><Edit /></el-icon> 编辑</el-button
                >
                <el-button
                  type="success"
                  size="small"
                  v-permission="'system:permissions:manage'"
                  @click="handleAddChildMenu(scope.row)"
                  v-if="scope.row.type < 2"
                  >添加子菜单</el-button
                >
                <el-popconfirm
                  v-if="String(scope.row.status) !== '1'"
                  title="确定要删除该菜单吗？此操作无法恢复。"
                  @confirm="handleDeleteMenu(scope.row)"
                  confirm-button-type="danger"
                >
                  <template #reference>
                    <el-button
                      size="small"
                      type="danger"
                      v-permission="'system:permissions:manage'"
                    >
                      <el-icon><Delete /></el-icon> 删除
                    </el-button>
                  </template>
                </el-popconfirm>
              </div>
            </template>
        </BusinessTable>
      </div>
    </el-card>

    <!-- 角色添加/编辑/查看对话框 -->
    <AppDialog
      v-model="roleDialogVisible"
      :show-close="!roleSaveLoading"
      :close-on-click-modal="!roleSaveLoading"
      :close-on-press-escape="!roleSaveLoading"
      :title="roleDialogTitle"
      :mode="roleIsViewMode ? 'view' : 'form'"
      :detail-source="roleTableRef"
      :detail-record="roleIsViewMode ? roleForm : null"
      :detail-loading="roleDetailLoading"
      width="640px"
      content-width="wide"
    >
      <template v-if="roleIsViewMode">
        <el-descriptions :column="1" border class="mb-20">
          <el-descriptions-item label="角色名称">{{ roleForm.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="角色编码">{{ roleForm.code || '-' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="Number(roleForm.status) === 1 ? 'success' : 'danger'">
              {{ Number(roleForm.status) === 1 ? '启用' : '禁用' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="角色描述">{{
            roleForm.description || '-'
          }}</el-descriptions-item>
        </el-descriptions>
      </template>
      <el-form v-else :model="roleForm" :disabled="roleSaveLoading" :rules="roleRules" ref="roleFormRef" label-width="100px">
        <el-form-item label="角色名称" prop="name">
          <el-input v-model="roleForm.name" placeholder="请输入角色名称"></el-input>
        </el-form-item>
        <el-form-item label="角色编码" prop="code">
          <el-input v-model="roleForm.code" placeholder="请输入角色编码"></el-input>
        </el-form-item>
        <el-form-item label="角色描述" prop="description">
          <el-input
            v-model="roleForm.description"
            type="textarea"
            :rows="3"
            placeholder="请输入角色描述"
          ></el-input>
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="roleForm.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">禁用</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="roleSaveLoading" @click="roleDialogVisible = false">{{
            roleIsViewMode ? '关闭' : '取消'
          }}</el-button>
          <el-button
            v-if="!roleIsViewMode"
            v-permission="'system:permissions:manage'"
            type="primary"
            @click="saveRole"
            :loading="roleSaveLoading"
            >确认</el-button
          >
        </span>
      </template>
    </AppDialog>
    <!-- 分配权限对话框 -->
    <AppDialog
      v-model="permissionDialogVisible"
      :loading="permissionLoading"
      :show-close="!permissionSaveLoading"
      :close-on-click-modal="!permissionSaveLoading"
      :close-on-press-escape="!permissionSaveLoading"
      title="分配权限"
      mode="form"
      wide
      @opened="onPermissionDialogOpened"
    >
      <!-- 顶栏：角色 + 搜索 + 统计 -->
      <div class="perm-toolbar">
        <div class="perm-toolbar-left">
          <span class="perm-role-label"
            >当前角色：<strong>{{ currentRole?.name || '未选择' }}</strong></span
          >
          <el-tag
            v-if="currentRoleProfile"
            :type="currentRoleProfile.superAdmin ? 'danger' : currentRoleProfile.managed ? 'success' : 'info'"
            size="small"
          >
            {{ currentRoleProfile.label }}
          </el-tag>
          <el-tag type="info" size="small" effect="plain" round>
            已选 <strong>{{ permSelectedCount }}</strong> 项
          </el-tag>
        </div>
        <el-input
          v-model="permSearchKeyword"
          placeholder="搜索权限名称或编码..."
          clearable
          class="form-control-260"
          size="small"
        >
          <template #prefix
            ><el-icon><Search /></el-icon
          ></template>
        </el-input>
      </div>
      <!-- 操作栏 -->
      <div class="perm-actions">
        <div class="perm-actions-left">
          <el-button type="primary" size="small" @click="expandAll">全部展开</el-button>
          <el-button type="info" size="small" @click="collapseAll">全部折叠</el-button>
          <el-button type="warning" size="small" @click="refreshMenuTree">
            <el-icon><Refresh /></el-icon> 刷新
          </el-button>
        </div>
        <div class="perm-actions-right">
          <el-popover placement="bottom-end" :width="280" trigger="click">
            <template #reference>
              <el-button size="small">模块快捷操作</el-button>
            </template>
            <div class="module-quick-list">
              <div v-for="mod in topModules" :key="mod.id" class="module-quick-item">
                <el-checkbox
                  :model-value="isModuleFullyChecked(mod)"
                  :indeterminate="isModuleIndeterminate(mod)"
                  @change="toggleModuleCheck(mod)"
                  size="small"
                />
                <span class="module-quick-name">{{ mod.name }}</span>
                <el-tag size="small" type="info" effect="plain">{{
                  getModuleCheckedCount(mod)
                }}</el-tag>
              </div>
            </div>
          </el-popover>
        </div>
      </div>
      <p class="perm-selection-hint">勾选仅授予该项权限；模块全选会选择模块内所有可授予的权限。</p>
      <!-- 权限树 -->
      <div class="perm-tree-container" v-if="hasValidMenuTree">
        <div v-if="treeRenderFlag">
          <el-tree
            ref="permissionTreeRef"
            :data="validMenuTree"
            show-checkbox
            node-key="id"
            :props="{ label: 'name', children: 'children', disabled: isMenuSelectionDisabled }"
            :default-checked-keys="selectedMenuIds || []"
            :default-expand-all="true"
            :check-strictly="true"
            :highlight-current="false"
            :expand-on-click-node="true"
            :render-after-expand="true"
            :filter-node-method="filterNode"
            class="permission-menu-tree"
            @check="handleTreeCheck"
            @check-change="handleCheckChange"
          >
            <template #default="{ data }">
              <div class="perm-node" :class="'perm-node--type-' + data.type">
                <span class="perm-node__name">{{ data.name }}</span>
                <el-tag
                  :type="data.type === 0 ? 'primary' : data.type === 1 ? 'success' : 'warning'"
                  size="small"
                  effect="plain"
                  class="perm-node__tag"
                  >{{ data.type === 0 ? '目录' : data.type === 1 ? '菜单' : '按钮' }}</el-tag
                >
                <span class="perm-node__code" v-if="data.permission">{{ data.permission }}</span>
                <el-button
                  v-if="data.type === 0 && data.children && data.children.length > 0"
                  size="small"
                  link
                  type="primary"
                  class="perm-node__select-all"
                  @click.stop="toggleModuleCheck(data)"
                  >{{ isModuleFullyChecked(data) ? '取消全选' : '全选' }}</el-button
                >
              </div>
            </template>
          </el-tree>
        </div>
      </div>
      <div v-else class="empty-tree-message">
        <EmptyState description="菜单数据为空，无法显示权限树">
          <div class="empty-actions">
            <el-button type="primary" @click="refreshMenuTree">刷新菜单数据</el-button>
          </div>
        </EmptyState>
      </div>
      <template #footer>
        <div class="perm-dialog-footer">
          <span class="perm-footer-stats">
            完整选中 <strong>{{ permCheckedCount }}</strong> 项， 部分选中
            <strong>{{ permHalfCheckedCount }}</strong> 项
          </span>
          <span>
            <el-button :disabled="permissionSaveLoading" @click="permissionDialogVisible = false">关闭</el-button>
            <el-button
              v-permission="'system:permissions:manage'"
              type="primary"
              @click="saveRolePermission"
              :loading="permissionSaveLoading"
              :disabled="permissionLoading"
              >保存权限</el-button
            >
          </span>
        </div>
      </template>
        </AppDialog>
    <!-- 菜单添加/编辑/查看对话框 -->
    <AppDialog
      v-model="menuDialogVisible"
      :show-close="!menuSaveLoading"
      :close-on-click-modal="!menuSaveLoading"
      :close-on-press-escape="!menuSaveLoading"
      :title="menuDialogTitle"
      :mode="menuIsViewMode ? 'view' : 'form'"
      :detail-source="menuTableRef"
      :detail-record="menuIsViewMode ? menuForm : null"
      :detail-loading="menuDetailLoading"
      width="640px"
      content-width="wide"
    >
      <template v-if="menuIsViewMode">
        <el-descriptions :column="2" border class="mb-20">
          <el-descriptions-item label="上级菜单" :span="2">
            {{ getParentMenuName(menuForm.parentId) }}
          </el-descriptions-item>
          <el-descriptions-item label="菜单类型">
            {{ menuForm.type === 0 ? '目录' : menuForm.type === 1 ? '菜单' : '按钮' }}
          </el-descriptions-item>
          <el-descriptions-item label="菜单名称">{{ menuForm.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="Number(menuForm.status) === 1 ? 'success' : 'danger'">
              {{ Number(menuForm.status) === 1 ? '显示' : '隐藏' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="排序">{{ menuForm.sort ?? '-' }}</el-descriptions-item>
          <el-descriptions-item label="路由路径" v-if="menuForm.type !== 2" :span="2">{{
            menuForm.path || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="组件路径" v-if="menuForm.type === 1" :span="2">{{
            menuForm.component || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="权限标识" v-if="menuForm.type !== 0" :span="2">{{
            menuForm.permission || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="图标" v-if="menuForm.type !== 2" :span="2">
            <el-icon v-if="menuForm.icon" class="icon-middle-sm"
              ><component :is="menuForm.icon"
            /></el-icon>
            {{ menuForm.icon || '-' }}
          </el-descriptions-item>
        </el-descriptions>
      </template>
      <el-form v-else :model="menuForm" :disabled="menuSaveLoading" :rules="menuRules" ref="menuFormRef" label-width="100px">
        <el-form-item label="上级菜单">
          <el-tree-select
            v-model="menuForm.parentId"
            :data="menuTree || []"
            check-strictly
            filterable
            node-key="id"
            :render-after-expand="true"
            :props="{ label: 'name', children: 'children' }"
            placeholder="请选择上级菜单"
            class="w-full"
          ></el-tree-select>
        </el-form-item>
        <el-form-item label="菜单类型" prop="type">
          <el-radio-group v-model="menuForm.type">
            <el-radio :value="0">目录</el-radio>
            <el-radio :value="1">菜单</el-radio>
            <el-radio :value="2">按钮</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="菜单名称" prop="name">
          <el-input v-model="menuForm.name" placeholder="请输入菜单名称"></el-input>
        </el-form-item>
        <el-form-item label="路由路径" prop="path" v-if="menuForm.type !== 2">
          <el-input v-model="menuForm.path" placeholder="请输入路由路径"></el-input>
        </el-form-item>
        <el-form-item label="组件路径" prop="component" v-if="menuForm.type === 1">
          <el-input v-model="menuForm.component" placeholder="请输入组件路径"></el-input>
        </el-form-item>
        <el-form-item label="权限标识" prop="permission" v-if="menuForm.type !== 0">
          <el-input v-model="menuForm.permission" placeholder="请输入权限标识"></el-input>
        </el-form-item>
        <el-form-item label="图标" prop="icon" v-if="menuForm.type !== 2">
          <el-input v-model="menuForm.icon" placeholder="请输入图标名称"></el-input>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number
            v-model="menuForm.sort"
            :min="0"
            :max="999"
            class="w-full"
          ></el-input-number>
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="menuForm.status">
            <el-radio :value="1">显示</el-radio>
            <el-radio :value="0">隐藏</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="menuSaveLoading" @click="menuDialogVisible = false">{{
            menuIsViewMode ? '关闭' : '取消'
          }}</el-button>
          <el-button
            v-if="!menuIsViewMode"
            v-permission="'system:permissions:manage'"
            type="primary"
            @click="saveMenu"
            :loading="menuSaveLoading"
            >确认</el-button
          >
        </span>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, onDeactivated, nextTick, h, watch } from 'vue';
import { handleTableRowView } from '@/utils/tableRowView';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import {
  Check,
  Close,
  Delete,
  Edit,
  Refresh,
  Search,
  Setting,
} from '@element-plus/icons-vue';
import { systemApi } from '@/api';
import { getIconComponent } from '@/utils/menuIcons';
import { useAuthStore } from '../../stores/auth';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { usePermissionsMenus } from './composables/usePermissionsMenus';
import { usePermissionsRoles } from './composables/usePermissionsRoles';
import { usePermissionTreeHelpers } from './composables/usePermissionTreeHelpers';

// 权限store
const _authStore = useAuthStore();
const canManagePermissions = () => _authStore.hasPermission('system:permissions:manage');
const canGrantMenu = menu => Boolean(menu) && (!menu.permission || _authStore.hasPermission(menu.permission));
// Existing grants outside the operator's scope can be removed, but not added.
const isMenuSelectionDisabled = menu => !canManagePermissions() || (!canGrantMenu(menu) && !selectedMenuIds.value.includes(menu.id));

const activeTab = ref('roles');

const {
  MenuTypeTag,
  menuTableRef,
  menuDetailLoading,
  menuList,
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
  importMenuData,
  menuBatchActions,
} = usePermissionsMenus();

const {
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
  roleBatchActions,
} = usePermissionsRoles();

watch(activeTab, () => {
  if (roleIsViewMode.value) roleDialogVisible.value = false;
  if (menuIsViewMode.value) menuDialogVisible.value = false;
});

// 保存菜单
const saveMenu = async () => {
  if (!menuFormRef.value || menuIsViewMode.value || menuDetailLoading.value) return;
  // 防止重复提交：在验证之前就检查 loading 状态
  if (menuSaveLoading.value) {
    ElMessage.warning('正在保存中，请勿重复操作');
    return;
  }
  menuSaveLoading.value = true;
  try {
    let valid;
    try { valid = await menuFormRef.value.validate(); } catch { return; }
    if (!valid) return;
    if (menuForm.id) {
      await systemApi.updateMenu(menuForm.id, { ...menuForm });
      ElMessage.success('更新成功');
    } else {
      const response = await systemApi.createMenu({ ...menuForm });
      ElMessage.success('添加成功');
      if (response.data?.id) {
        menuForm.id = response.data.id;
      }
    }
    menuDialogVisible.value = false;
    loadMenus();
  } catch (error) {
    console.error('保存菜单失败:', error);
    const errorMsg = getApiErrorMessage(error, '保存菜单失败');
    if (error.response?.status === 409) {
      ElMessage.warning(errorMsg);
    } else {
      ElMessage.error(errorMsg);
    }
  } finally {
    menuSaveLoading.value = false;
  }
};

// 保存角色
const saveRole = async () => {
  if (!roleFormRef.value || roleIsViewMode.value || roleDetailLoading.value) return;
  // 防止重复提交：在验证之前就检查 loading 状态
  if (roleSaveLoading.value) {
    ElMessage.warning('正在保存中，请勿重复操作');
    return;
  }
  roleSaveLoading.value = true;
  try {
    let valid;
    try { valid = await roleFormRef.value.validate(); } catch { return; }
    if (!valid) return;
    if (roleForm.id) {
      await systemApi.updateRole(roleForm.id, { ...roleForm });
      ElMessage.success('更新成功');
    } else {
      await systemApi.createRole({ ...roleForm });
      ElMessage.success('添加成功');
    }
    roleDialogVisible.value = false;
    loadRoles();
  } catch (error) {
    console.error('保存角色失败:', error);
    const errorMsg = getApiErrorMessage(error, '保存角色失败');
    if (error.response?.status === 409) {
      ElMessage.warning(errorMsg);
    } else {
      ElMessage.error(errorMsg);
    }
  } finally {
    roleSaveLoading.value = false;
  }
};

// 权限分配相关
const permissionDialogVisible = ref(false);
const permissionTreeRef = ref(null);
const permissionSaveLoading = ref(false);
const permissionLoading = ref(false);
let rolePermissionRequestId = 0;
let permissionReady = false;
let permissionDisposed = false;
let permissionSessionGeneration = null;
const isPermissionSessionCurrent = () => !permissionDisposed && permissionReady && permissionDialogVisible.value &&
  permissionSessionGeneration === _authStore.getSessionGeneration?.() && canManagePermissions();
watch(permissionDialogVisible, open => {
  if (!open) { rolePermissionRequestId += 1; permissionLoading.value = false; permissionReady = false; }
}, { flush: 'sync' });
onBeforeUnmount(() => { permissionDisposed = true; rolePermissionRequestId += 1; });
onDeactivated(() => { rolePermissionRequestId += 1; permissionDialogVisible.value = false; });
const selectedMenuIds = ref([]);
const halfCheckedMenuIds = ref([]);
const treeRenderFlag = ref(false); // 控制树组件的渲染

const {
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
} = usePermissionTreeHelpers({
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
  getRequestId: () => rolePermissionRequestId,
  isDisposed: () => permissionDisposed,
});

// 分配权限
const handleRolePermission = async (row) => {
  if (permissionSaveLoading.value || permissionDisposed || !row?.id || !canManagePermissions()) return;
  if (roleIsViewMode.value) roleDialogVisible.value = false;
  const requestId = ++rolePermissionRequestId;
  const generation = _authStore.getSessionGeneration?.();
  const isCurrent = () => !permissionDisposed && requestId === rolePermissionRequestId && permissionDialogVisible.value &&
    generation === _authStore.getSessionGeneration?.() && canManagePermissions();
  permissionReady = false;
  treeRenderFlag.value = false;
  currentRole.value = null;
  selectedMenuIds.value = [];
  halfCheckedMenuIds.value = [];
  permissionLoading.value = true;
  permissionDialogVisible.value = true;
  try {
    if (!menuList.value?.length) await loadMenus();
    if (!isCurrent()) return;
    if (!menuList.value?.length) throw new Error('无法加载菜单数据');
    if (!menuTree.value?.length) menuTree.value = convertToTree(menuList.value);
    const response = await systemApi.getRolePermissions(row.id);
    if (!isCurrent()) return;
    if (!response?.data) throw new Error('获取角色权限失败：响应数据无效');
    const permissionData = response.data;
    const checked = Array.isArray(permissionData)
      ? ensureNumericIds(permissionData)
      : ensureNumericIds(permissionData.checkedKeys);
    const halfChecked = Array.isArray(permissionData) ? [] : (permissionData.halfCheckedKeys || []).map(Number);
    currentRole.value = row;
    selectedMenuIds.value = checked;
    halfCheckedMenuIds.value = halfChecked;
    setRolePermissionBaseline(row.id, checked);
    permissionSessionGeneration = generation;
    permissionReady = true;
    treeRenderFlag.value = true;
    if (permissionTreeRef.value) permissionTreeRef.value.setCheckedKeys(checked);
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取角色权限失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取角色权限失败，请稍后重试'));
    if (!permissionReady) permissionDialogVisible.value = false;
  } finally {
    // Closing this request's failed dialog changes its request id; it must
    // still release loading without touching a newer role request.
    if ((!permissionDialogVisible.value || requestId === rolePermissionRequestId) &&
      generation === _authStore.getSessionGeneration?.()) permissionLoading.value = false;
  }
};

// 保存角色权限，确保严格按照用户勾选进行保存
const saveRolePermission = async () => {
  if (permissionSaveLoading.value || permissionLoading.value || !isPermissionSessionCurrent()) return;
  permissionSaveLoading.value = true;
  const roleId = currentRole.value?.id;
  try {
    // 确保当前角色ID有效
    if (!currentRole.value || !currentRole.value.id) {
      console.error('当前角色无效:', currentRole.value);
      ElMessage.error('当前角色无效，请重新选择角色');
      permissionSaveLoading.value = false;
      return;
    }

    // 确保树组件存在
    if (!permissionTreeRef.value) {
      console.error('保存失败：树组件引用不存在');
      ElMessage.error('保存失败：无法获取权限数据');
      permissionSaveLoading.value = false;
      return;
    }

    // 获取完全选中的节点keys和半选中的节点keys
    const checkedKeys = permissionTreeRef.value.getCheckedKeys();
    const halfCheckedKeys = permissionTreeRef.value.getHalfCheckedKeys();
    // 确保获取到了所有选中的菜单ID
    if (!Array.isArray(checkedKeys)) {
      ElMessage.error('获取选中的菜单ID失败');
      permissionSaveLoading.value = false;
      return;
    }

    // 对比之前的选中状态和当前选中状态
    let uncheckedIds = [];
    const prevNumericChecked = getRolePermissionBaseline(currentRole.value.id);
    const currentNumericChecked = ensureNumericIds(checkedKeys);

    try {
      uncheckedIds = prevNumericChecked.filter((id) => !currentNumericChecked.includes(id));

      if (uncheckedIds.length > 0) {
        // 获取这些菜单的名称用于显示
        const uncheckedNames = uncheckedIds.map((id) => {
          const node = permissionTreeRef.value.getNode(id);
          return node ? node.data.name : '未命名菜单';
        });

        // 显示提示，确保用户知道哪些权限被取消了
        ElMessage({
          message: `已取消 ${uncheckedNames.length} 项权限: ${uncheckedNames.slice(0, 3).join(', ')}${uncheckedNames.length > 3 ? '等' : ''}`,
          type: 'warning',
          duration: 5000,
        });
      }
    } catch (error) {
      console.warn('[Permissions] 统计已取消权限展示失败:', error?.message || error);
    }

    // 构建菜单ID列表 - 转换为数字格式并确保唯一性
    const menuIds = [...new Set(ensureNumericIds(checkedKeys))];
    const halfMenuIds = [...new Set(ensureNumericIds(halfCheckedKeys))];
    const newlySelected = menuIds.filter(id => !prevNumericChecked.includes(id));
    if (newlySelected.some(id => !canGrantMenu(menuList.value.find(menu => menu.id === id)))) {
      ElMessage.error('包含超出您可授予范围的权限，请重新选择');
      permissionSaveLoading.value = false;
      return;
    }

    // 收集菜单名称用于确认提示
    const checkedMenuNames = menuIds.map((id) => {
      const node = permissionTreeRef.value.getNode(id);
      return node ? node.data.name : '未命名菜单';
    });

    const halfCheckedMenuNames = halfMenuIds.map((id) => {
      const node = permissionTreeRef.value.getNode(id);
      return node ? node.data.name : '未命名菜单';
    });

    const buildPermissionSection = (title, names, itemStyle = {}) => {
      if (names.length === 0) return null;
      const children = [
        h('strong', title),
        ...names.slice(0, 10).map((name) => h('div', { style: itemStyle }, `- ${name}`)),
      ];
      if (names.length > 10) {
        children.push(h('div', `- 等${names.length}个菜单...`));
      }
      return h('div', { style: { marginTop: '12px' } }, children);
    };

    const confirmMessage = h(
      'div',
      [
        h('div', [h('strong', `您将为角色 "${currentRole.value.name}" 分配以下权限：`)]),
        buildPermissionSection(`完整权限菜单(${checkedMenuNames.length})：`, checkedMenuNames),
        buildPermissionSection(
          `部分权限菜单(${halfCheckedMenuNames.length})：`,
          halfCheckedMenuNames
        ),
      ].filter(Boolean)
    );

    if (uncheckedIds.length > 0) {
      const uncheckedNames = uncheckedIds.map((id) => {
        const node = permissionTreeRef.value.getNode(id);
        return node ? node.data.name : '未命名菜单';
      });
      confirmMessage.children.push(
        buildPermissionSection(`已取消的权限(${uncheckedIds.length})：`, uncheckedNames, {
          color: 'var(--el-color-danger)',
        })
      );
    }

    // 防止空数组导致清空所有权限
    if (menuIds.length === 0 && halfMenuIds.length === 0) {
      ElMessageBox.confirm(
        '确定要清空该角色勾选的菜单权限吗？受管岗位的基础权限仍按岗位规则保留。',
        '确认清空',
        {
          confirmButtonText: '确认',
          cancelButtonText: '取消',
          type: 'warning',
          dangerouslyUseHTMLString: false,
        }
      )
        .then(async () => {
          await submitRolePermissions(roleId, [], [], uncheckedIds);
        })
        .catch(() => {
          permissionSaveLoading.value = false;
        });
    } else {
      // 使用更详细的确认提示
      ElMessageBox.confirm(confirmMessage, '确认分配权限', {
        confirmButtonText: '确认分配',
        cancelButtonText: '取消',
        type: 'info',
        dangerouslyUseHTMLString: false,
      })
        .then(async () => {
          await submitRolePermissions(roleId, menuIds, halfMenuIds, uncheckedIds);
        })
        .catch(() => {
          permissionSaveLoading.value = false;
        });
    }
  } catch (error) {
    console.error('保存角色权限失败:', error);
    console.error('错误详情:', {
      message: getApiErrorMessage(error, '保存失败'),
      response: error.response?.data,
      status: error.response?.status,
    });
    ElMessage.error(`保存角色权限失败：${getApiErrorMessage(error, '请稍后重试')}`);
    permissionSaveLoading.value = false;
  }
};
// 实际提交权限数据到后端的函数
const submitRolePermissions = async (roleId, menuIds, halfCheckedIds, uncheckedIds = []) => {
  const generation = _authStore.getSessionGeneration?.();
  const requestId = rolePermissionRequestId;
  const isCurrent = () => !permissionDisposed && generation === _authStore.getSessionGeneration?.() && requestId === rolePermissionRequestId;
  try {
    // The confirmation can outlive a logout, account switch or revocation.
    if (!isPermissionSessionCurrent()) return;
    const baseline = getRolePermissionBaseline(roleId);
    const numericMenuIds = [...new Set(ensureNumericIds(menuIds))];
    if (numericMenuIds.some(id => !baseline.includes(id) && !canGrantMenu(menuList.value.find(menu => menu.id === id)))) {
      ElMessage.error('包含超出您可授予范围的权限，请重新选择');
      return;
    }
    // Ancestors and half checks describe navigation; they must not become grants.
    const finalHalfCheckedIds = [...new Set(ensureNumericIds(halfCheckedIds))];
    const numericUncheckedIds = uncheckedIds
      .map((id) => Number(id))
      .filter((id) => !isNaN(id) && id > 0);
    // 提交数据到API
    const _response = await systemApi.updateRolePermissions(roleId, {
      menuIds: numericMenuIds,
      halfCheckedIds: finalHalfCheckedIds,
      uncheckedIds: numericUncheckedIds,
    });
    if (!isCurrent()) return;

    setRolePermissionBaseline(roleId, numericMenuIds);
    selectedMenuIds.value = numericMenuIds;
    halfCheckedMenuIds.value = finalHalfCheckedIds;

    // 更新当前用户的权限缓存
    try {
      const authStore = useAuthStore();

      // 不管是否是当前用户角色，都刷新一次权限，以便确保权限状态最新
      try {
        await authStore.fetchUserProfile();
        await authStore.fetchUserPermissions(true);
      } catch {
        // 权限刷新失败不影响主流程
      }
      if (!isCurrent()) return;

      // 关闭权限分配对话框
      permissionDialogVisible.value = false;
      selectedMenuIds.value = [];
      halfCheckedMenuIds.value = [];
      currentRole.value = null;
      // 显示成功消息
      ElMessage.success('权限分配成功！');
      // 刷新角色列表以显示最新状态
      await loadRoles();
    } catch {
      // 刷新权限缓存失败，不影响主流程，继续执行
      // 关闭权限分配对话框
      permissionDialogVisible.value = false;
      selectedMenuIds.value = [];
      halfCheckedMenuIds.value = [];
      currentRole.value = null;
      // 显示成功消息
      ElMessage.success('权限分配成功！');
      // 刷新角色列表
      await loadRoles();
    }

  } catch (error) {
    if (!isCurrent()) return;
    console.error('提交权限数据失败:', error);
    ElMessage.error(`提交权限数据失败：${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    permissionSaveLoading.value = false;
  }
};

// 修改权限对话框打开事件处理函数，处理精确选中问题
const onPermissionDialogOpened = async () => {
  // handleRolePermission already loaded this role's permissions. A second
  // request here could overwrite edits or discard the checkedKeys format.
  const requestId = rolePermissionRequestId;
  const isCurrent = () => requestId === rolePermissionRequestId && permissionDialogVisible.value;
  if (!isCurrent()) return;
  await nextTick();
  if (!isCurrent()) return;
  forceApplyCheckedState();
};

onMounted(async () => {
  try {
    // 先加载角色列表
    await loadRoles();

    // 加载菜单数据
    await loadMenus();

  } catch (error) {
    console.error('组件挂载时加载数据失败:', error);
  }
});

defineExpose({
  menuTree,
  submitRolePermissions,
});
</script>
<style scoped src="./permissions.css"></style>
