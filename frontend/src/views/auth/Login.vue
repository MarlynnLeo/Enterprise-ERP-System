<template>
  <div class="login-wrapper">
    <aside class="login-panel" aria-label="KACON ERP">
      <div class="brand">
        <svg class="brand-icon" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M75 25 H25 V75 H75 V55 H45 V45 H75 V25 Z" fill="currentColor" />
          <circle cx="60" cy="50" r="5" fill="currentColor" />
        </svg>
        <span class="brand-text">KACON</span>
      </div>

      <div class="panel-copy">
        <p class="eyebrow">KACON ERP · 离散制造运营平台</p>
        <h1>企业级工业 ERP 工作台</h1>
        <p>统一连接财务、供应链、生产、质量与组织协同，让核心业务单据保持清晰、可追踪、可闭环。</p>
      </div>

      <div class="engineering-blueprint" aria-hidden="true">
        <div class="blueprint-meta">
          <span>DOC // KACON-SYS-ARCH</span>
          <span>ERP · MES · QMS</span>
        </div>
        <svg class="blueprint-svg" viewBox="0 0 480 184" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="bp-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <path d="M 24 0 L 0 0 0 24" stroke="#DFD8CC" stroke-width="0.75" />
            </pattern>
          </defs>
          <rect width="480" height="184" fill="#FDFBF7" />
          <rect width="480" height="184" fill="url(#bp-grid)" opacity="0.7" />
          <rect x="8" y="8" width="464" height="168" stroke="#C9C0B1" stroke-width="1" />
          <!-- 左侧开关端子输入回路 -->
          <line x1="36" y1="60" x2="108" y2="60" stroke="#1F1B16" stroke-width="1.5" />
          <line x1="36" y1="124" x2="108" y2="124" stroke="#1F1B16" stroke-width="1.5" />
          <circle cx="36" cy="60" r="4" fill="#FDFBF7" stroke="#1F1B16" stroke-width="1.5" />
          <circle cx="36" cy="124" r="4" fill="#FDFBF7" stroke="#1F1B16" stroke-width="1.5" />
          <rect x="108" y="36" width="96" height="112" rx="4" fill="#EFE9DF" stroke="#1F1B16" stroke-width="1.5" />
          <path d="M132 64 H180 M132 92 H164 L180 78 M132 120 H180" stroke="#2563EB" stroke-width="1.75" stroke-linecap="square" />
          <circle cx="164" cy="92" r="3" fill="#2563EB" />
          <circle cx="180" cy="78" r="3" fill="#B45309" />
          <!-- 中央物料/工单流转总线 -->
          <line x1="204" y1="60" x2="268" y2="60" stroke="#2563EB" stroke-width="1.5" />
          <line x1="204" y1="124" x2="268" y2="124" stroke="#5E554A" stroke-width="1.5" stroke-dasharray="4 3" />
          <rect x="268" y="36" width="108" height="48" rx="4" fill="#FDFBF7" stroke="#2563EB" stroke-width="1.5" />
          <rect x="268" y="100" width="108" height="48" rx="4" fill="#FDFBF7" stroke="#1F1B16" stroke-width="1.5" />
          <path d="M284 60 H360 M284 124 H360" stroke="#DFD8CC" stroke-width="1" />
          <rect x="284" y="48" width="44" height="8" rx="2" fill="#2563EB" opacity="0.22" />
          <rect x="284" y="112" width="52" height="8" rx="2" fill="#B45309" opacity="0.24" />
          <!-- 右侧闭环校准输出 -->
          <path d="M376 60 H424 V124 H376" stroke="#1F1B16" stroke-width="1.5" />
          <circle cx="424" cy="92" r="14" fill="#EFE9DF" stroke="#1F1B16" stroke-width="1.5" />
          <path d="M417 92 L422 97 L432 87" stroke="#047857" stroke-width="1.75" stroke-linecap="square" />
          <!-- 工程节点标尺字样 -->
          <text x="118" y="164" fill="#5E554A" font-size="10" font-family="monospace">BOM / WO</text>
          <text x="278" y="164" fill="#5E554A" font-size="10" font-family="monospace">MES / QC</text>
          <text x="404" y="164" fill="#047857" font-size="10" font-family="monospace">FIN</text>
        </svg>
      </div>

      <div class="value-list">
        <span>财务总账与采购、销售、库存单据同源联动</span>
        <span>生产工单、BOM 变更与质量追溯全流程闭环</span>
        <span>桌面端与移动端统一权限、审批及审计留痕</span>
      </div>
    </aside>

    <main class="login-content">
      <section class="login-card" aria-label="账号登录">
        <div class="form-header">
          <div class="form-brand">
            <svg class="form-brand-icon" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M75 25 H25 V75 H75 V55 H45 V45 H75 V25 Z" fill="currentColor" />
              <circle cx="60" cy="50" r="5" fill="currentColor" />
            </svg>
            <span>KACON</span>
          </div>
          <h2>账号登录</h2>
          <p>使用企业账号进入 ERP 管理系统</p>
        </div>

        <el-form
          ref="loginFormRef"
          :model="loginForm"
          :rules="rules"
          class="login-form"
          :show-message="false"
        >
          <el-form-item prop="username">
            <label class="sr-only" for="login-username">账号</label>
            <el-input
              id="login-username"
              v-model="loginForm.username"
              :prefix-icon="User"
              name="username"
              autocomplete="username"
              placeholder="请输入企业账号"
              aria-label="账号"
              class="brand-input"
              clearable
              @keyup.enter="handleLogin"
            />
          </el-form-item>

          <el-form-item prop="password">
            <label class="sr-only" for="login-password">密码</label>
            <el-input
              id="login-password"
              v-model="loginForm.password"
              :prefix-icon="Lock"
              name="password"
              type="password"
              autocomplete="current-password"
              placeholder="请输入密码"
              aria-label="密码"
              show-password
              class="brand-input"
              @keyup.enter="handleLogin"
            />
          </el-form-item>

          <transition name="error-fade">
            <div v-if="loginError" class="login-error-text">{{ loginError }}</div>
          </transition>

          <el-form-item>
            <el-button
              type="primary"
              :loading="loading"
              class="submit-btn"
              @click="handleLogin"
            >
              {{ loading ? '处理中...' : '登录' }}
            </el-button>
          </el-form-item>
        </el-form>
      </section>
    </main>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import { User, Lock } from '@element-plus/icons-vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { useAuthStore } from '../../stores/auth'
import { useDictionaryStore } from '../../stores/dictionary'
import { unifiedStorage } from '@/utils/unifiedStorage'
import { getApiErrorMessage } from '@/utils/errorHandler'

const router = useRouter()
const authStore = useAuthStore()
const loginFormRef = ref(null)
const loading = ref(false)
const loginError = ref('')

const loginForm = reactive({
  username: '',
  password: ''
})

const rules = {
  username: [
    { required: true, message: '请输入用户名', trigger: 'blur' }
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' }
  ]
}

onMounted(() => {
  loadSavedCredentials()
})

function loadSavedCredentials() {
  try {
    const savedUsername = unifiedStorage.get('saved_username', { defaultValue: '' })
    if (savedUsername) {
      loginForm.username = savedUsername
    }
  } catch (error) {
    console.error('读取保存的登录信息失败:', error)
  }
}

function saveCredentials() {
  try {
    unifiedStorage.set('saved_username', loginForm.username, { expires: 30 * 24 * 60 * 60 * 1000 })
  } catch (error) {
    console.error('保存登录信息失败:', error)
  }
}

function resolveLoginError(error) {
  if (error.response) {
    const status = error.response.status
    const message = getApiErrorMessage(error, '')
    const statusMessageMap = {
      400: '请求参数错误',
      401: message || '用户名或密码错误',
      403: '账号已被禁用',
      423: message || '账号已锁定，请联系管理员解除锁定',
      404: '登录服务未找到',
      429: '尝试次数过多，请稍后重试',
      503: '登录服务暂时不可用，请稍后重试',
      500: '服务器内部错误'
    }

    return statusMessageMap[status] || message || '登录失败'
  }

  if (error.request) {
    return '网络错误'
  }

  return '请求失败'
}

async function handleLogin() {
  if (!loginFormRef.value) return

  loginError.value = ''

  try {
    const valid = await loginFormRef.value.validate()
    if (!valid) return

    loading.value = true
    try {
      await authStore.login(loginForm)
      await completeLogin()
    } catch (error) {
      console.error('登录失败:', error)
      loginError.value = resolveLoginError(error)
      ElMessage.error(loginError.value)
    } finally {
      loading.value = false
    }
  } catch (error) {
    console.error('登录处理失败:', error)
    loading.value = false
  }
}

async function completeLogin() {
  saveCredentials()

  try {
    const dictStore = useDictionaryStore()
    await dictStore.fetchDictionary()
  } catch {
    // Dictionary loading is non-blocking after authentication succeeds.
  }

  ElMessage.success({ message: '登录成功，欢迎回来', duration: 2000 })
  await router.push('/')
}

</script>

<style scoped>
* {
  box-sizing: border-box;
}

.login-wrapper {
  display: grid;
  grid-template-columns: minmax(520px, 1.05fr) minmax(420px, 0.95fr);
  min-height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--color-bg-page);
}

.login-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 32px;
  padding: 48px clamp(48px, 7vw, 96px);
  color: var(--color-text-primary);
  background: var(--color-primary-light-9);
  border-right: 1px solid var(--color-border-lighter);
}

.brand {
  position: absolute;
  top: 40px;
  left: clamp(48px, 7vw, 96px);
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--color-primary);
}

.brand-icon {
  width: 32px;
  height: 32px;
}

.brand-text {
  color: var(--color-text-primary);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 0;
}

.panel-copy {
  max-width: 560px;
}

.eyebrow {
  margin: 0 0 12px;
  color: var(--color-primary);
  font-size: 13px;
  font-family: var(--font-mono);
  font-weight: 500;
  letter-spacing: 0;
}

.panel-copy h1 {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 40px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0;
}

.panel-copy p:last-child {
  margin: 16px 0 0;
  color: var(--color-text-secondary);
  font-size: 15px;
  line-height: 1.7;
}

.engineering-blueprint {
  width: min(100%, 560px);
  padding: 16px;
  border: 1px solid var(--color-border-base);
  border-radius: 12px;
  background: var(--color-bg-section);
  box-shadow: none;
}

.blueprint-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 12px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--color-border-base);
  color: var(--color-text-secondary);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
}

.blueprint-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid var(--color-border-base);
}

.value-list {
  width: min(100%, 560px);
  display: grid;
  gap: 8px;
}

.value-list span {
  position: relative;
  padding-left: 16px;
  color: var(--color-text-secondary);
  font-size: 14px;
  line-height: 1.6;
}

.value-list span::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0.65em;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-primary);
}

.login-content {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  background: var(--color-bg-base);
}

.login-card {
  width: min(100%, 420px);
  padding: 36px;
  border: 1px solid var(--color-border-base);
  border-radius: 12px;
  background: var(--color-bg-base);
  box-shadow: none;
}

.form-header {
  margin-bottom: 28px;
}

.form-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 20px;
  color: var(--color-text-primary);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: 0;
}

.form-brand-icon {
  width: 34px;
  height: 34px;
  color: var(--color-primary);
}

.form-header h2 {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 24px;
  line-height: 1.3;
}

.form-header p {
  margin: 8px 0 0;
  color: var(--color-text-secondary);
  font-size: 14px;
}

.login-form {
  width: 100%;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

:deep(.brand-input .el-input__wrapper) {
  min-height: 48px;
  padding: 0 14px;
  border-radius: 6px;
  background: var(--color-bg-base);
  box-shadow: 0 0 0 1px var(--color-border-base) inset !important;
  transition:
    box-shadow var(--transition-base, 0.2s ease),
    background var(--transition-base, 0.2s ease);
}

:deep(.brand-input .el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--color-primary) inset !important;
}

:deep(.brand-input .el-input__inner) {
  height: 46px;
  color: var(--color-text-primary);
  font-size: 15px;
}

:deep(.el-form-item) {
  margin-bottom: 22px;
}

.submit-btn {
  width: 100%;
  height: 48px;
  border-radius: 6px;
  color: var(--color-on-primary, var(--el-color-white)) !important;
  font-size: 16px;
  font-weight: 600;
}

.login-error-text {
  margin: -12px 0 10px;
  padding-left: 2px;
  color: var(--color-danger);
  font-size: 13px;
}

.error-fade-enter-active,
.error-fade-leave-active {
  transition:
    opacity var(--transition-base, 0.2s ease),
    transform var(--transition-base, 0.2s ease);
}

.error-fade-enter-from,
.error-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media screen and (max-width: 1100px) {
  .login-wrapper {
    grid-template-columns: 1fr;
  }

  .login-panel {
    display: none;
  }
}

@media screen and (max-width: 640px) {
  .login-wrapper {
    min-height: 100dvh;
  }

  .login-content {
    align-items: stretch;
    padding: 0;
  }

  .login-card {
    width: 100%;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 32px 22px;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
}
</style>
