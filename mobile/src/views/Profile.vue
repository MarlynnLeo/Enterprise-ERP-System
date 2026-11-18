<!--
/**
 * Profile.vue
 * @description 移动端个人中心页面 - Material Design 3 风格
 * @date 2025-12-29
 * @version 3.0.0
 */
-->
<template>
  <div class="profile-page">
    <!-- 整体可滚动区域 -->
    <div class="scroll-container">
      <!-- 顶部用户信息区 -->
      <div class="profile-header">
        <div class="user-card">
          <div class="user-card-top">
            <div class="avatar-section" @click="handleUploadAvatar">
              <div class="avatar-ring">
                <img v-if="userInfo.avatar" :src="userInfo.avatar" alt="用户头像" class="avatar-img" @error="handleAvatarError" />
                <div v-else class="avatar-fallback">
                  <SvgIcon name="user" size="1.25rem" />
                </div>
              </div>
              <div class="avatar-edit-badge">
                <SvgIcon name="camera" size="0.5rem" />
              </div>
            </div>
            <div class="user-text">
              <h2 class="user-name">{{ userName }}</h2>
              <span class="user-role-badge">{{ userRole }}</span>
            </div>
            <div class="user-contacts">
              <span class="contact-chip">
                <SvgIcon name="mail" size="0.625rem" />
                {{ userInfo.email || '未设置' }}
              </span>
              <span class="contact-chip">
                <SvgIcon name="phone" size="0.625rem" />
                {{ userInfo.phone || '未设置' }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- 统计卡片 -->
      <div v-if="canViewProduction" class="section">
        <h3 class="section-label">生产概览</h3>
        <div class="stats-row">
          <div class="stat-chip" @click="router.push('/production/tasks')">
            <div class="stat-icon bg-indigo"><SvgIcon name="clipboard-check" size="1rem" /></div>
            <div class="stat-num">{{ statistics.tasks }}</div>
            <div class="stat-text">任务</div>
          </div>
          <div class="stat-chip" @click="router.push('/production/report/history')">
            <div class="stat-icon bg-rose"><SvgIcon name="document-text" size="1rem" /></div>
            <div class="stat-num">{{ statistics.reports }}</div>
            <div class="stat-text">报工</div>
          </div>
        </div>
      </div>

      <!-- 个人信息 -->
      <div class="section">
        <h3 class="section-label">个人信息</h3>
        <div class="info-list">
          <div class="info-row">
            <span class="info-key">用户名</span>
            <span class="info-val">{{ userInfo.username || '—' }}</span>
          </div>
          <div class="info-row">
            <span class="info-key">真实姓名</span>
            <span class="info-val">{{ userInfo.realName || '—' }}</span>
          </div>
          <div class="info-row">
            <span class="info-key">部门</span>
            <span class="info-val">{{ userInfo.departmentName || '—' }}</span>
          </div>
          <div class="info-row">
            <span class="info-key">职位</span>
            <span class="info-val">{{ userInfo.position || '—' }}</span>
          </div>
          <div class="info-row">
            <span class="info-key">注册时间</span>
            <span class="info-val">{{ formatDate(userInfo.createdAt) }}</span>
          </div>
        </div>
      </div>

      <!-- 功能菜单 -->
      <div class="section">
        <h3 class="section-label">功能设置</h3>
        <div class="menu-list">
          <div class="menu-row" @click="handleEditProfile">
            <div class="menu-icon-box"><SvgIcon name="pencil" size="1rem" /></div>
            <span class="menu-text">编辑资料</span>
            <SvgIcon name="chevron-right" size="1rem" class="menu-arrow" />
          </div>
          <div class="menu-row" @click="handleChangePassword">
            <div class="menu-icon-box"><SvgIcon name="lock-closed" size="1rem" /></div>
            <span class="menu-text">修改密码</span>
            <SvgIcon name="chevron-right" size="1rem" class="menu-arrow" />
          </div>
          <div class="menu-row" @click="router.push('/profile/theme')">
            <div class="menu-icon-box"><SvgIcon name="sun" size="1rem" /></div>
            <span class="menu-text">外观与主题</span>
            <span class="menu-meta">{{ currentTheme.label }} · {{ fontSize }}px</span>
            <SvgIcon name="chevron-right" size="1rem" class="menu-arrow" />
          </div>
          <div class="menu-row" @click="router.push('/about')">
            <div class="menu-icon-box"><SvgIcon name="information-circle" size="1rem" /></div>
            <span class="menu-text">关于系统</span>
            <SvgIcon name="chevron-right" size="1rem" class="menu-arrow" />
          </div>
        </div>
      </div>

      <!-- 退出登录 -->
      <div class="section section-logout">
        <button class="logout-btn" :disabled="uploading || loggingOut" @click="handleLogout">
          <SvgIcon name="logout" size="1rem" />
          退出登录
        </button>
      </div>
    </div>

    <!-- 头像上传弹窗 -->
    <van-popup v-model:show="showAvatarUpload" position="bottom" round>
      <div class="avatar-upload-popup">
        <div class="popup-bar"></div>
        <h3 class="popup-title">更换头像</h3>
        <input ref="fileInput" type="file" accept="image/*" style="display: none;" @change="handleFileChange" />
        <van-button type="primary" block round :loading="uploading" :disabled="loggingOut" @click="triggerFileInput">选择图片</van-button>
        <p class="upload-hint">支持 JPG、PNG 格式，文件大小不超过 2MB</p>
      </div>
    </van-popup>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import SvgIcon from '@/components/icons/index.vue'
import { showConfirmDialog, showToast, showLoadingToast, closeToast } from 'vant'
import { useAuthStore } from '@/stores/auth'
import { useTheme } from '@/composables/useTheme'
import { authApi, productionApi } from '@/api'
import dayjs from 'dayjs'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { extractApiData } from '@/utils/apiHelper'

const router = useRouter()
const authStore = useAuthStore()
const { currentTheme, fontSize } = useTheme()

// 状态
const showAvatarUpload = ref(false)
const fileInput = ref(null)
const statistics = ref({ tasks: '--', reports: '--' })
const uploading = ref(false)
const loggingOut = ref(false)
const canViewProduction = computed(() => authStore.hasPermission('production:tasks:view') || authStore.hasPermission('production:data-view'))
let disposed = false
onBeforeUnmount(() => { disposed = true })

// 计算用户信息
const userInfo = computed(() => authStore.user || {})
const userName = computed(() => userInfo.value.realName || userInfo.value.username || '用户')
const userRole = computed(() => {
  const u = userInfo.value || {}
  return u.roleNames || u.roleName || u.role_names || u.role_name || '—'
})
const handleAvatarError = () => authStore.clearInvalidAvatar(userInfo.value.avatar)

// 格式化日期
const formatDate = (dateString) => {
  if (!dateString) return '—'
  return dayjs(dateString).format('YYYY-MM-DD')
}

// 从统计字段中安全提取数值（后端返回嵌套对象如 { total, inProgress, ... }）
const extractCount = (field) => {
  const raw = typeof field === 'object' && field !== null ? field.total : field
  const number = Number(raw)
  return raw !== undefined && raw !== null && raw !== '' && Number.isFinite(number) && number >= 0 ? number : '--'
}

// 加载统计数据
const loadStatistics = async () => {
  if (!canViewProduction.value) return
  try {
    const response = await productionApi.getDashboardStatistics()
    if (disposed) return
    const data = extractApiData(response, {})
    statistics.value = {
      tasks: extractCount(data.tasks),
      reports: extractCount(data.reports)
    }
  } catch (error) {
    // 统计加载失败不影响页面使用
    console.warn('加载统计数据失败:', error)
  }
}

// 处理头像上传
const handleUploadAvatar = () => { if (!uploading.value && !loggingOut.value) showAvatarUpload.value = true }
const triggerFileInput = () => { if (!uploading.value && !loggingOut.value) fileInput.value?.click() }

const handleFileChange = async (event) => {
  if (uploading.value || loggingOut.value || disposed) return
  const file = event.target.files?.[0]
  if (!file) return
  if (!file.type.startsWith('image/')) {
    showToast({ type: 'fail', message: '请选择图片文件' }); return
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast({ type: 'fail', message: '图片大小不能超过 2MB' }); return
  }
  uploading.value = true
  const loadingToast = showLoadingToast({ message: '上传中...', forbidClick: true, duration: 0 })
  try {
    const formData = new FormData()
    formData.append('avatar', file)
    await authApi.uploadAvatar(formData)
    if (disposed) return
    showToast({ type: 'success', message: '头像上传成功' })
    showAvatarUpload.value = false
    await authStore.fetchUserProfile()
    if (fileInput.value) fileInput.value.value = ''
  } catch (error) {
    if (!disposed) showToast({ type: 'fail', message: getApiErrorMessage(error, '头像上传失败') })
  } finally { loadingToast?.close(); uploading.value = false }
}

// 编辑和密码
const handleEditProfile = () => { router.push('/profile/edit') }
const handleChangePassword = () => { router.push('/profile/password') }

// 退出登录
const handleLogout = async () => {
  if (loggingOut.value || uploading.value || disposed) return
  loggingOut.value = true
  try {
    await showConfirmDialog({
      title: '确认退出', message: '确定要退出登录吗？',
      confirmButtonText: '退出', cancelButtonText: '取消'
    })
    if (disposed) return
    showLoadingToast({ message: '退出中...', forbidClick: true, duration: 0 })
    await authStore.logout()
    closeToast()
    if (!disposed) { router.replace('/login'); showToast({ type: 'success', message: '已退出登录' }) }
  } catch {
    closeToast()
  } finally { loggingOut.value = false }
}

onMounted(() => { loadStatistics() })
</script>

<style lang="scss" scoped>
.profile-page {
  min-height: 100%;
  background: var(--bg-primary);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.scroll-container {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: calc(var(--safe-area-top, 0px) + 8px) 12px var(--app-bottom-space);
}

/* === 头部 === */
.profile-header {
  padding: 0 0 8px;
}

.user-card {
  min-height: 72px;
  background: var(--bg-secondary);
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 12px;
  padding: 14px;
  box-shadow: none;
}

.user-card-top {
  display: flex;
  align-items: center;
  gap: 12px;
}

/* 头像 */
.avatar-section {
  position: relative;
  cursor: pointer;
  flex-shrink: 0;
}
.avatar-ring {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--bg-tertiary, var(--bg-primary));
  border: 1px solid var(--surface-border, var(--border-subtle));
  padding: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.avatar-img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
}
.avatar-fallback {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: var(--bg-tertiary, var(--bg-primary));
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-tertiary);
}
.avatar-edit-badge {
  position: absolute;
  bottom: -1px;
  right: -2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--color-primary);
  border: 2px solid var(--bg-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-on-primary);
}

/* 用户文字 */
.user-text {
  flex: 1;
  min-width: 0;
}
.user-name {
  font-size: 1rem;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0 0 4px;
  line-height: 1.25;
}
.user-role-badge {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--color-primary-text);
  background: color-mix(in srgb, var(--color-primary) 10%, transparent);
  padding: 2px 8px;
  border-radius: 6px;
}

/* 联系方式芯片 */
.user-contacts {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  margin-left: auto;
}
.contact-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: min(42vw, 160px);
  font-size: 0.75rem;
  color: var(--text-secondary);
  background: var(--bg-tertiary, var(--bg-primary));
  padding: 2px 8px;
  border-radius: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* === 通用 Section === */
.section {
  margin-bottom: 16px;
}
.section-label {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--text-secondary);
  letter-spacing: 0;
  margin: 0 0 8px 4px;
}

/* === 统计行 === */
.stats-row {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}
.stat-chip {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 8px;
  background: var(--bg-secondary);
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 12px;
  cursor: pointer;
  transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  &:active { transform: scale(0.98); }
}
.stat-icon {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  background: var(--bg-tertiary, var(--bg-primary));
  &.bg-indigo,
  &.bg-rose,
  &.bg-cyan,
  &.bg-emerald {
    background: var(--bg-tertiary, var(--bg-primary));
  }
}
.stat-num {
  font-family: var(--font-mono);
  font-size: 1.25rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  line-height: 1.2;
}
.stat-text {
  font-size: 0.75rem;
  color: var(--text-secondary);
  font-weight: 400;
}

/* === 个人信息列表 === */
.info-list {
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle, color-mix(in srgb, var(--ds-black) 6%, transparent));
  border-radius: 12px;
  overflow: hidden;
}
.info-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 14px;
  & + & { border-top: 1px solid var(--border-subtle, color-mix(in srgb, var(--ds-black) 6%, transparent)); }
}
.info-key {
  font-size: 0.8125rem;
  color: var(--text-tertiary);
}
.info-val {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--text-primary);
}

/* === 功能菜单 === */
.menu-list {
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle, color-mix(in srgb, var(--ds-black) 6%, transparent));
  border-radius: 12px;
  overflow: hidden;
}
.menu-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 14px;
  cursor: pointer;
  transition: background 0.15s;
  & + & { border-top: 1px solid var(--border-subtle, color-mix(in srgb, var(--ds-black) 6%, transparent)); }
  &:active { background: var(--surface-hover, color-mix(in srgb, var(--ds-black) 3%, transparent)); }
}
.menu-icon-box {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--bg-tertiary, var(--bg-primary));
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.menu-text {
  flex: 1;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--text-primary);
}
.menu-meta {
  font-size: 0.75rem;
  color: var(--text-secondary);
}
.menu-arrow {
  color: var(--text-tertiary);
}

/* === 退出登录 === */
.section-logout {
  padding-bottom: 0;
}
.logout-btn {
  width: 100%;
  height: 44px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--color-error, var(--ds-red)) 28%, var(--surface-border));
  background: var(--bg-secondary);
  color: var(--color-error-text, var(--color-danger-text));
  font-size: 0.875rem;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1), transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  &:active {
    background: var(--color-error-bg);
    transform: scale(0.98);
  }
}

/* === 弹窗 === */
.avatar-upload-popup {
  padding: 16px 20px 28px;
}
.popup-bar {
  width: 36px;
  height: 4px;
  background: var(--van-border-color);
  border-radius: 2px;
  margin: 0 auto 16px;
}
.popup-title {
  font-size: 1rem;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0 0 16px;
  text-align: center;
}
.upload-hint {
  margin-top: 12px;
  font-size: 0.75rem;
  color: var(--text-secondary);
  text-align: center;
}

@media (max-width: 390px) {
  .user-contacts {
    display: none;
  }
}
</style>
