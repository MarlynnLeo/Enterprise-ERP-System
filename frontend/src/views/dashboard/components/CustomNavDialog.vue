<template>
  <AppDialog
    v-model="dialogVisible"
    title="自定义常用导航菜单"
    mode="form"
    wide
    destroy-on-close
    class="custom-nav-config-dialog"
  >
    <div class="dialog-body-container">
      <!-- 左侧：可选功能库（仅展示当前登录用户有权访问的功能菜单） -->
      <div class="menu-selection-pane">
        <div class="pane-header">
          <span class="pane-title">系统功能菜单</span>
          <el-input
            v-model="searchKeyword"
            placeholder="搜索菜单名称..."
            clearable
            size="small"
            :prefix-icon="Search"
            class="search-input"
          />
        </div>

        <el-scrollbar class="menu-tree-scroll" max-height="420px">
          <div v-if="filteredGroups.length > 0" class="menu-groups-list">
            <div
              v-for="group in filteredGroups"
              :key="group.title"
              class="menu-group-block"
            >
              <div class="group-title-tag">
                <span>{{ group.title }}</span>
                <span class="group-count">({{ group.items.length }})</span>
              </div>
              <div class="group-items-grid">
                <div
                  v-for="menu in group.items"
                  :key="menu.path"
                  class="menu-picker-item"
                  :class="{ 'is-selected': isSelected(menu.path) }"
                  @click="toggleSelectMenu(menu.path)"
                >
                  <div class="item-left">
                    <div class="item-icon" :style="{ backgroundColor: 'transparent', color: menu.theme.color }">
                      <el-icon><component :is="menu.iconComponent" /></el-icon>
                    </div>
                    <div class="item-details">
                      <span class="item-name">{{ menu.label }}</span>
                    </div>
                  </div>
                  <div class="item-action">
                    <el-tag
                      v-if="isSelected(menu.path)"
                      type="success"
                      size="small"
                      effect="light"
                      class="selected-tag"
                    >
                      已添加
                    </el-tag>
                    <el-icon v-else class="add-icon-btn"><Plus /></el-icon>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div v-else class="search-empty">
            <EmptyState :image-size="40" description="未找到匹配或有权限的功能菜单" />
          </div>
        </el-scrollbar>
      </div>

      <!-- 右侧：已选常用管理与排序（仅展示当前用户具有权限的常用功能） -->
      <div class="selected-management-pane">
        <div class="pane-header">
          <div class="selected-count-title">
            <span class="pane-title">已选常用</span>
            <span class="count-badge">{{ selectedNavItems.length }}/{{ maxLimit }}</span>
          </div>
          <el-button
            v-if="selectedNavItems.length > 0"
            type="danger"
            link
            size="small"
            @click="clearAllEditing"
          >
            清空
          </el-button>
        </div>
        <div class="reorder-tip">支持点击上移/下移调整展示顺序</div>

        <el-scrollbar class="selected-list-scroll" max-height="400px">
          <div v-if="selectedNavItems.length > 0" class="selected-items-list">
            <div
              v-for="(item, index) in selectedNavItems"
              :key="item.path"
              class="selected-list-item"
            >
              <div class="selected-item-left">
                <span class="item-order">{{ index + 1 }}</span>
                <div class="item-icon-small" :style="{ backgroundColor: 'transparent', color: item.theme.color }">
                  <el-icon><component :is="item.iconComponent" /></el-icon>
                </div>
                <div class="selected-item-text">
                  <span class="selected-item-name">{{ item.label }}</span>
                  <span class="selected-item-category">{{ item.category }}</span>
                </div>
              </div>

              <div class="item-order-actions">
                <el-button
                  type="primary"
                  link
                  size="small"
                  :disabled="index === 0"
                  title="上移"
                  @click="moveUp(index)"
                >
                  <el-icon><Top /></el-icon>
                </el-button>
                <el-button
                  type="primary"
                  link
                  size="small"
                  :disabled="index === selectedNavItems.length - 1"
                  title="下移"
                  @click="moveDown(index)"
                >
                  <el-icon><Bottom /></el-icon>
                </el-button>
                <el-button
                  type="danger"
                  link
                  size="small"
                  title="移除"
                  @click="removePath(item.path)"
                >
                  <el-icon><Delete /></el-icon>
                </el-button>
              </div>
            </div>
          </div>
          <div v-else class="no-selection-empty">
            <EmptyState :image-size="40" description="请从左侧选择常用功能" />
          </div>
        </el-scrollbar>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer-layout">
        <div class="footer-left">
          <el-button @click="resetToDefault">
            <el-icon><RefreshRight /></el-icon>
            <span>恢复默认推荐</span>
          </el-button>
        </div>
        <div class="footer-right">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="saveConfig">保存设置</el-button>
        </div>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed } from 'vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import {
  Compass,
  Plus,
  Search,
  Top,
  Bottom,
  Delete,
  RefreshRight
} from '@element-plus/icons-vue'
import { useCustomNav } from '../composables/useCustomNav'

const {
  dialogVisible,
  searchKeyword,
  editingPaths,
  groupedMenuItems,
  pathToMenuMap,
  maxLimit,
  toggleSelectMenu,
  moveUp,
  moveDown,
  removePath,
  resetToDefault,
  saving,
  saveConfig
} = useCustomNav()

// 过滤后的分组菜单（仅在用户拥有权限的分组中搜索）
const filteredGroups = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase()
  if (!kw) return groupedMenuItems.value

  const result = []
  for (const group of groupedMenuItems.value) {
    const matched = group.items.filter((item) => {
      const matchName = (item.label || '').toLowerCase().includes(kw)
      const matchPath = (item.path || '').toLowerCase().includes(kw)
      const matchParent = (item.parentName || '').toLowerCase().includes(kw)
      return matchName || matchPath || matchParent
    })
    if (matched.length > 0) {
      result.push({
        title: group.title,
        items: matched
      })
    }
  }
  return result
})

// 已选常用项投影（严格剔除当前用户未授权的残留项，避免显示幽灵卡片）
const selectedNavItems = computed(() => {
  return editingPaths.value
    .filter((path) => pathToMenuMap.value.has(path))
    .map((path) => {
      const item = pathToMenuMap.value.get(path)
      return {
        path,
        label: item?.label || path,
        category: item?.parentName ? item.parentName.split(' / ')[0] : '',
        iconComponent: item?.iconComponent || Compass,
        theme: item?.theme || { bg: 'var(--color-bg-section)', color: 'var(--color-primary)' }
      }
    })
})

const isSelected = (path) => editingPaths.value.includes(path)

const clearAllEditing = () => {
  if (!saving.value) editingPaths.value = []
}
</script>

<style scoped>
.dialog-body-container {
  display: flex;
  gap: 16px;
  min-height: 440px;
}

.menu-selection-pane {
  flex: 1.3;
  border: 1px solid var(--color-border-lighter);
  border-radius: 8px;
  padding: 12px;
  background: var(--color-bg-base);
  display: flex;
  flex-direction: column;
}

.selected-management-pane {
  flex: 1;
  border: 1px solid var(--color-border-lighter);
  border-radius: 8px;
  padding: 12px;
  background: var(--color-bg-base);
  display: flex;
  flex-direction: column;
}

.pane-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.pane-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.selected-count-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.count-badge {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
  padding: 1px 6px;
  border-radius: 10px;
}

.reorder-tip {
  font-size: 11px;
  color: var(--color-text-secondary);
  margin-bottom: 8px;
}

.search-input {
  width: 170px;
}

.menu-group-block {
  margin-bottom: 12px;
}

.group-title-tag {
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-primary);
  padding: 4px 6px;
  border-left: 3px solid var(--color-primary);
  margin-bottom: 6px;
  background: color-mix(in srgb, var(--color-primary) 6%, transparent);
  border-radius: 0 4px 4px 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.group-count {
  font-size: 11px;
  color: var(--color-text-secondary);
  font-weight: normal;
}

.group-items-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.menu-picker-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border: 1px solid var(--color-border-base);
  border-radius: 6px;
  cursor: pointer;
  transition:
    background-color 0.15s var(--transition-timing),
    border-color 0.15s var(--transition-timing),
    color 0.15s var(--transition-timing);
}

.menu-picker-item:hover {
  background: var(--color-bg-section);
  border-color: var(--color-primary);
}

.menu-picker-item.is-selected {
  background: color-mix(in srgb, var(--color-success) 8%, transparent);
  border-color: var(--color-success);
}

.item-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.item-icon {
  width: 24px;
  height: 24px;
  flex: 0 0 24px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  font-size: 16px;
}

.item-details {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.item-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--color-text-primary);
}

.item-action {
  flex: 0 0 auto;
}

.add-icon-btn {
  font-size: 14px;
  color: var(--color-text-secondary);
}

.menu-picker-item:hover .add-icon-btn {
  color: var(--color-primary);
}

/* 已选项列表 */
.selected-items-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.selected-list-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 8px;
  background: var(--color-bg-section);
  border: 1px solid var(--color-border-lighter);
  border-radius: 6px;
}

.selected-item-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.item-order {
  font-size: 11px;
  font-weight: 600;
  color: var(--color-text-secondary);
  width: 16px;
  text-align: center;
  flex: 0 0 16px;
}

.item-icon-small {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  font-size: 15px;
  flex: 0 0 20px;
}

.selected-item-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.selected-item-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.selected-item-category {
  font-size: 10px;
  color: var(--color-text-secondary);
}

.item-order-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}

.search-empty,
.no-selection-empty {
  padding: 30px 0;
}

.dialog-footer-layout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

@media (max-width: 768px) {
  .dialog-body-container {
    flex-direction: column;
  }
}
</style>
