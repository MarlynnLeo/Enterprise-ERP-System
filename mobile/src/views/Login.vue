<!--
/**
 * Login.vue
 * @description 移动端登录页面 - 克制冷灰工业风设计
 * @version 3.2.0 — B-07: 版本号从 APP_INFO 读取; B-17: 登录失败计数与延迟
 */
-->
<template>
  <div class="login-page">
    <div class="login-wrapper">
      <!-- Logo 区域 -->
      <div class="logo-area">
        <div class="logo-badge">
          <svg width="28" height="28" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M75 25 H25 V75 H75 V55 H45 V45 H75 V25 Z" fill="currentColor" />
            <circle cx="60" cy="50" r="5" fill="currentColor" />
          </svg>
        </div>
        <h1 class="app-name">KACON ERP</h1>
        <p class="app-desc">移动制造与仓储协同终端</p>
      </div>

      <!-- 登录卡片 -->
      <div class="login-card">
        <h2 class="card-title">账号登录</h2>

        <form @submit.prevent="onSubmit" class="login-form">
          <!-- 用户名 -->
          <div class="input-group" :class="{ focused: focusState.username, error: errors.username }">
            <div class="input-icon">
              <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.6">
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </div>
            <input
              v-model="username"
              type="text"
              placeholder="请输入用户名"
              aria-label="用户名"
              :aria-invalid="errors.username"
              autocomplete="username"
              @focus="focusState.username = true"
              @blur="focusState.username = false"
            />
          </div>

          <!-- 密码 -->
          <div class="input-group" :class="{ focused: focusState.password, error: errors.password }">
            <div class="input-icon">
              <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.6">
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              placeholder="请输入密码"
              aria-label="密码"
              :aria-invalid="errors.password"
              autocomplete="current-password"
              @focus="focusState.password = true"
              @blur="focusState.password = false"
            />
            <button type="button" class="toggle-pw" @click="showPassword = !showPassword" :aria-label="showPassword ? '隐藏密码' : '显示密码'" :aria-pressed="showPassword">
              <svg v-if="!showPassword" width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.6">
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
              </svg>
              <svg v-else width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.6">
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
              </svg>
            </button>
          </div>

          <!-- B-17: 登录失败延迟提示 -->
          <div v-if="lockoutRemaining > 0" class="lockout-tip" role="status">
            登录失败次数过多，请等待 {{ lockoutRemaining }} 秒后重试
          </div>

          <!-- 登录按钮 -->
          <button type="submit" class="submit-btn" :disabled="loading || loginCompleted || lockoutRemaining > 0" :aria-label="loading ? '正在登录' : '登录'" :aria-busy="loading">
            <span v-if="!loading">登录</span>
            <span v-else>登录中...</span>
          </button>
        </form>
      </div>

      <!-- B-07: 底部版本号从 APP_INFO 读取 -->
      <div class="footer">
        <span>v{{ appVersion }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import { showToast } from 'vant'
  import { useAuthStore } from '@/stores/auth'
  import { APP_INFO } from '@/config/app'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const route = useRoute()
  const authStore = useAuthStore()

  const username = ref('')
  const password = ref('')
  const loading = ref(false)
  const loginCompleted = ref(false)
  const showPassword = ref(false)
  let disposed = false

  const errors = reactive({ username: false, password: false })
  const focusState = reactive({ username: false, password: false })

  // B-07: 版本号从配置读取
  const appVersion = computed(() => APP_INFO.version)

  // B-17: 登录失败计数与递增延迟
  const failCount = ref(0)
  const lockoutRemaining = ref(0)
  let lockoutTimer = null

  /** 与后端五次锁定阈值对齐：前四次不增加客户端等待。 */
  const getLockoutSeconds = (count) => {
    if (count < 5) return 0
    return 5 * Math.pow(2, count - 5)
  }

  const startLockoutCountdown = (seconds) => {
    lockoutRemaining.value = seconds
    if (lockoutTimer) clearInterval(lockoutTimer)
    lockoutTimer = setInterval(() => {
      lockoutRemaining.value--
      if (lockoutRemaining.value <= 0) {
        clearInterval(lockoutTimer)
        lockoutTimer = null
      }
    }, 1000)
  }

  onMounted(() => {
    document.body.classList.add('login-page-active')
  })

  onBeforeUnmount(() => {
    disposed = true
    document.body.classList.remove('login-page-active')
    if (lockoutTimer) {
      clearInterval(lockoutTimer)
      lockoutTimer = null
    }
  })

  const onSubmit = async () => {
    // B-17: 如果处于锁定状态，不允许提交
    if (loading.value || loginCompleted.value || disposed || lockoutRemaining.value > 0) return

    errors.username = !username.value
    errors.password = !password.value

    if (!username.value) {
      showToast('请输入用户名')
      return
    }
    if (!password.value) {
      showToast('请输入密码')
      return
    }

    loading.value = true
    try {
      await authStore.login({ username: username.value, password: password.value })
      if (disposed) return
      loginCompleted.value = true
      await completeLogin()
    } catch (error) {
      if (disposed) return
      console.error('登录失败:', error)
      showToast(getApiErrorMessage(error, '登录失败，请重试'))
      // B-17: 记录失败次数，第 5 次起才启用客户端延迟
      failCount.value++
      const lockoutSeconds = getLockoutSeconds(failCount.value)
      if (lockoutSeconds > 0) {
        startLockoutCountdown(lockoutSeconds)
      }
    } finally {
      loading.value = false
    }
  }

  const completeLogin = async () => {
    failCount.value = 0
    lockoutRemaining.value = 0
    const generation = authStore.getSessionGeneration?.()
    showToast({
      type: 'success',
      message: '登录成功',
      duration: 800,
      onClose: () => {
        if (disposed || generation !== authStore.getSessionGeneration?.()) return
        const raw = route.query.redirect
        const redirect = Array.isArray(raw) ? raw[0] : raw
        if (authStore.mustChangePassword) {
          Promise.resolve(router.replace('/profile/password?forced=1')).catch(() => { loginCompleted.value = false })
          return
        }
        const safe =
          typeof redirect === 'string' &&
          redirect.startsWith('/') &&
          !redirect.startsWith('//') &&
          !redirect.includes('\\') &&
          !/^\/login(?:[/?#]|$)/.test(redirect) &&
          !redirect.includes('://')
            ? redirect
            : '/'
        Promise.resolve(router.replace(safe)).catch(() => { loginCompleted.value = false })
      }
    })
  }
</script>

<style lang="scss" scoped>
  .login-page {
    position: relative;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-primary, #f8fafc);
    overflow-x: hidden;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .login-wrapper {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 384px;
    padding: calc(24px + var(--safe-area-top, 0px)) 20px calc(24px + var(--safe-area-bottom, 0px));
    margin: auto;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  .logo-area {
    text-align: center;
    margin-bottom: 24px;
  }

  .logo-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 12px;
    background: var(--color-primary, #2563eb);
    color: var(--color-on-primary, #ffffff);
    margin-bottom: 12px;
  }

  .app-name {
    font-size: 1.375rem;
    font-weight: 600;
    color: var(--text-primary, #0f172a);
    letter-spacing: -0.01em;
    margin: 0 0 4px;
  }

  .app-desc {
    font-size: 0.8125rem;
    color: var(--text-secondary, #475569);
    margin: 0;
    letter-spacing: 0;
  }

  .login-card {
    width: 100%;
    background: var(--bg-secondary, #ffffff);
    border: 1px solid var(--surface-border, #e2e8f0);
    border-radius: 16px;
    padding: 28px 20px 24px;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  }

  .card-title {
    font-size: 1.125rem;
    font-weight: 600;
    color: var(--text-primary, #0f172a);
    text-align: left;
    margin: 0 0 20px;
  }

  .login-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .input-group {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 12px;
    height: 44px;
    border-radius: 8px;
    background: var(--bg-secondary, #ffffff);
    border: 1px solid var(--surface-border, #e2e8f0);
    transition:
      background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 0.15s cubic-bezier(0.22, 1, 0.36, 1);

    &.focused {
      border-color: var(--color-primary, #2563eb);
      box-shadow: 0 0 0 2px var(--color-primary-bg, #eff6ff);
    }

    &.error {
      border-color: var(--color-error, #dc2626);
    }
  }

  .input-icon {
    flex-shrink: 0;
    color: var(--text-tertiary, #64748b);
    display: flex;
    transition: color 0.15s ease;

    .focused & {
      color: var(--color-primary, #2563eb);
    }
  }

  .input-group input {
    flex: 1;
    min-width: 0;
    width: 100%;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary, #0f172a);
    font-size: 0.9375rem;
    font-weight: 400;
    height: 100%;

    &::placeholder {
      color: var(--text-tertiary, #64748b);
      font-weight: 400;
    }
  }

  .toggle-pw {
    flex-shrink: 0;
    background: none;
    border: none;
    min-width: 32px;
    height: 40px;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary, #475569);
    cursor: pointer;
    display: flex;
    transition: color 0.15s ease;

    &:active {
      color: var(--text-primary, #0f172a);
    }
  }

  .lockout-tip {
    text-align: center;
    color: var(--color-error, #dc2626);
    font-size: 0.8125rem;
    padding: 4px 0;
    font-variant-numeric: tabular-nums;
  }

  .submit-btn {
    width: 100%;
    height: 44px;
    border: none;
    border-radius: 8px;
    background: var(--color-primary, #2563eb);
    color: var(--color-on-primary, #ffffff);
    font-size: 0.9375rem;
    font-weight: 500;
    letter-spacing: 0;
    cursor: pointer;
    margin-top: 8px;
    transition:
      background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);

    &:active:not(:disabled) {
      transform: scale(0.98);
    }

    &:disabled {
      opacity: 0.65;
      cursor: not-allowed;
    }
  }

  .footer {
    margin-top: 24px;
    text-align: center;
    color: var(--text-tertiary, #64748b);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  :global(.login-page-active) {
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
  }
</style>
