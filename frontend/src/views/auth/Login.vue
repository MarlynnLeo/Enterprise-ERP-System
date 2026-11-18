<template>
  <div class="login-wrapper">
    <aside class="login-panel" aria-label="KACON ERP">
      <div class="brand">
        <svg class="brand-icon" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M75 25 H25 V75 H75 V55 H45 V45 H75 V25 Z" fill="currentColor" />
          <circle cx="60" cy="50" r="5" fill="currentColor" />
        </svg>
        <span class="brand-text">KACON ERP</span>
      </div>

      <div class="panel-copy">
        <p class="eyebrow">制造与供应链协同系统</p>
        <h1>从销售接单到业财核算<br />全链路制造协同工作台</h1>
        <p>统一连接销售、采购、主生产计划、工序报工、过程质检、批次仓储与财务凭证，单据流转全程留痕可追溯。</p>
      </div>

      <div class="workspace-preview" aria-hidden="true">
        <div class="preview-header">
          <span class="preview-title">单据协同链路跟踪</span>
          <span class="preview-meta">实时批次闭环</span>
        </div>
        <div class="chain-list">
          <div class="chain-row">
            <span class="chain-dot is-done"></span>
            <span class="chain-stage">销售接单</span>
            <span class="chain-code">SO261118001</span>
            <span class="chain-qty">120 件</span>
            <span class="chain-state is-done">已审核</span>
          </div>
          <div class="chain-row">
            <span class="chain-dot is-done"></span>
            <span class="chain-stage">主生产计划</span>
            <span class="chain-code">PP2611001</span>
            <span class="chain-qty">120 件</span>
            <span class="chain-state is-done">已排产</span>
          </div>
          <div class="chain-row">
            <span class="chain-dot is-done"></span>
            <span class="chain-stage">过程与终检</span>
            <span class="chain-code">QI261118002</span>
            <span class="chain-qty">120 合格</span>
            <span class="chain-state is-done">已放行</span>
          </div>
          <div class="chain-row">
            <span class="chain-dot is-done"></span>
            <span class="chain-stage">成品批次入库</span>
            <span class="chain-code">IN261118001</span>
            <span class="chain-qty">120 件</span>
            <span class="chain-state is-done">已入账</span>
          </div>
          <div class="chain-row is-current">
            <span class="chain-dot is-active"></span>
            <span class="chain-stage">销售开票核销</span>
            <span class="chain-code">SOB261118001</span>
            <span class="chain-qty">¥ 38,400.00</span>
            <span class="chain-state is-active">结算中</span>
          </div>
        </div>
      </div>

      <div class="value-list">
        <span>业务单据与总账应收应付自动勾稽</span>
        <span>角色权限、多级审批与审计日志全链路留痕</span>
        <span>桌面管理端与车间扫码终端数据实时同步</span>
      </div>
    </aside>

    <main class="login-content">
      <section class="login-card" aria-label="账号登录">
        <div class="form-header">
          <div class="form-brand">
            <svg class="form-brand-icon" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              <path d="M75 25 H25 V75 H75 V55 H45 V45 H75 V25 Z" fill="currentColor" />
              <circle cx="60" cy="50" r="5" fill="currentColor" />
            </svg>
            <span>KACON</span>
          </div>
          <h2>账号登录</h2>
          <p>使用企业账号进入管理系统</p>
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
              {{ loading ? '登录中...' : '登录' }}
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

  ElMessage.success({ message: '登录成功', duration: 2000 })
  await router.push('/')
}
</script>

<style scoped>
* {
  box-sizing: border-box;
}

.login-wrapper {
  display: grid;
  grid-template-columns: minmax(520px, 1.08fr) minmax(420px, 0.92fr);
  min-height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--color-bg-base, #ffffff);
}

.login-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 32px;
  padding: 56px clamp(48px, 6vw, 88px);
  color: var(--color-text-primary, #0f172a);
  background: var(--color-bg-page, #f8fafc);
  border-right: 1px solid var(--color-border-base, #e2e8f0);
}

.brand {
  position: absolute;
  top: 40px;
  left: clamp(48px, 6vw, 88px);
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--color-primary, #2563eb);
}

.brand-icon {
  width: 28px;
  height: 28px;
}

.brand-text {
  color: var(--color-text-primary, #0f172a);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.panel-copy {
  max-width: 540px;
}

.eyebrow {
  margin: 0 0 12px;
  color: var(--color-primary, #2563eb);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0;
}

.panel-copy h1 {
  margin: 0;
  color: var(--color-text-primary, #0f172a);
  font-size: 32px;
  font-weight: 600;
  line-height: 1.28;
  letter-spacing: -0.02em;
}

.panel-copy p:last-child {
  margin: 16px 0 0;
  color: var(--color-text-secondary, #475569);
  font-size: 15px;
  line-height: 1.7;
}

.workspace-preview {
  width: min(100%, 540px);
  padding: 16px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 12px;
  background: var(--color-bg-base, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 4px 12px;
  border-bottom: 1px solid var(--color-border-light, #edf2f7);
}

.preview-title {
  color: var(--color-text-primary, #0f172a);
  font-size: 13px;
  font-weight: 600;
}

.preview-meta {
  color: var(--color-text-muted, #64748b);
  font-size: 12px;
  font-family: var(--font-mono);
}

.chain-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 12px;
}

.chain-row {
  display: grid;
  grid-template-columns: 10px minmax(88px, 1.1fr) minmax(112px, 1.3fr) minmax(88px, 1fr) 56px;
  align-items: center;
  gap: 12px;
  height: 36px;
  padding: 0 10px;
  border-radius: 8px;
  background: transparent;
  font-size: 13px;
}

.chain-row.is-current {
  background: var(--color-primary-light-9, #eff6ff);
}

.chain-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-border-darker, #cbd5e1);
}

.chain-dot.is-done {
  background: var(--color-success, #047857);
}

.chain-dot.is-active {
  background: var(--color-primary, #2563eb);
}

.chain-stage {
  color: var(--color-text-primary, #0f172a);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chain-code {
  color: var(--color-text-secondary, #475569);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.chain-qty {
  color: var(--color-text-primary, #0f172a);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.chain-state {
  font-size: 12px;
  font-weight: 500;
  text-align: right;
  white-space: nowrap;
}

.chain-state.is-done {
  color: var(--color-success-dark, #065f46);
}

.chain-state.is-active {
  color: var(--color-primary-dark-2, #1e4fbc);
}

.value-list {
  width: min(100%, 540px);
  display: grid;
  gap: 8px;
}

.value-list span {
  position: relative;
  padding-left: 16px;
  color: var(--color-text-secondary, #475569);
  font-size: 13px;
  line-height: 1.6;
}

.value-list span::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0.65em;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--color-text-muted, #64748b);
}

.login-content {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  background: var(--color-bg-base, #ffffff);
}

.login-card {
  width: min(100%, 408px);
  padding: 36px 32px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 12px;
  background: var(--color-bg-base, #ffffff);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}

.form-header {
  margin-bottom: 28px;
}

.form-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 20px;
  color: var(--color-text-primary, #0f172a);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.form-brand-icon {
  width: 28px;
  height: 28px;
  color: var(--color-primary, #2563eb);
}

.form-header h2 {
  margin: 0;
  color: var(--color-text-primary, #0f172a);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.3;
}

.form-header p {
  margin: 8px 0 0;
  color: var(--color-text-secondary, #475569);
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
  min-height: 44px;
  padding: 0 12px;
  border-radius: 8px;
  background: var(--color-bg-base, #ffffff);
  box-shadow: 0 0 0 1px var(--color-border-base, #e2e8f0) inset !important;
  transition:
    box-shadow var(--transition-fast, 0.15s) cubic-bezier(0.22, 1, 0.36, 1),
    background-color var(--transition-fast, 0.15s) cubic-bezier(0.22, 1, 0.36, 1);
}

:deep(.brand-input .el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1.5px var(--color-primary, #2563eb) inset !important;
}

:deep(.brand-input .el-input__inner) {
  height: 42px;
  color: var(--color-text-primary, #0f172a);
  font-size: 14px;
}

:deep(.el-form-item) {
  margin-bottom: 20px;
}

.submit-btn {
  width: 100%;
  height: 44px;
  border-radius: 8px !important;
  color: var(--color-on-primary, var(--el-color-white)) !important;
  font-size: 15px;
  font-weight: 500;
}

.login-error-text {
  margin: -8px 0 12px;
  padding-left: 2px;
  color: var(--color-danger, #dc2626);
  font-size: 13px;
}

.error-fade-enter-active,
.error-fade-leave-active {
  transition:
    opacity var(--transition-fast, 0.15s) cubic-bezier(0.22, 1, 0.36, 1),
    transform var(--transition-fast, 0.15s) cubic-bezier(0.22, 1, 0.36, 1);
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
    padding: 32px 24px;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
}
</style>
