<!--
/**
 * Login.vue
 * @description 移动端登录页面 - 现代沉浸式设计
 * @date 2026-04-25
 * @version 3.1.0 — B-07: 版本号从 APP_INFO 读取; B-17: 登录失败计数与延迟
 */
-->
<template>
  <div class="login-page">
    <!-- 动态背景 -->
    <div class="bg-layer">
      <div class="bg-orb orb-1"></div>
      <div class="bg-orb orb-2"></div>
      <div class="bg-orb orb-3"></div>
    </div>

    <!-- 主内容 -->
    <div class="login-wrapper">
      <!-- Logo 区域 -->
      <div class="logo-area fade-up">
        <div class="logo-badge">
          <svg width="32" height="32" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round"
              d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
          </svg>
        </div>
        <h1 class="app-name">KACON-ERP</h1>
        <p class="app-desc">企业资源管理系统</p>
      </div>

      <!-- 登录卡片 -->
      <div class="login-card fade-up" style="animation-delay: .12s">
        <h2 class="card-title">欢迎登录</h2>

        <form @submit.prevent="onSubmit" class="login-form">
          <!-- 用户名 -->
          <div class="input-group" :class="{ focused: focusState.username, error: errors.username }">
            <div class="input-icon">
              <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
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
              <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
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
              <svg v-if="!showPassword" width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                <path stroke-linecap="round" stroke-linejoin="round"
                  d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
              </svg>
              <svg v-else width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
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
            <span v-if="!loading">登 录</span>
            <span v-else class="loading-dots">
              <i></i><i></i><i></i>
            </span>
          </button>
        </form>
      </div>

      <!-- B-07: 底部版本号从 APP_INFO 读取 -->
      <div class="footer fade-up" style="animation-delay: .24s">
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
  /* ======================== 页面容器 ======================== */
  .login-page {
    position: relative;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-primary);
    overflow-x: hidden;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  /* ======================== 动态背景光球 ======================== */
  .bg-layer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }

  .bg-orb {
    position: absolute;
    border-radius: 50%;
    filter: blur(80px);
    opacity: 0.45;
    animation: orbFloat 12s ease-in-out infinite;
  }

  .orb-1 {
    width: 280px;
    height: 280px;
    background: radial-gradient(circle, var(--color-primary) 0%, transparent 70%);
    top: -60px;
    left: -40px;
    animation-duration: 14s;
  }

  .orb-2 {
    width: 220px;
    height: 220px;
    background: radial-gradient(circle, var(--ds-purple) 0%, transparent 70%);
    bottom: 10%;
    right: -30px;
    animation-duration: 10s;
    animation-delay: -4s;
  }

  .orb-3 {
    width: 180px;
    height: 180px;
    background: radial-gradient(circle, var(--color-info) 0%, transparent 70%);
    top: 50%;
    left: 60%;
    animation-duration: 16s;
    animation-delay: -8s;
  }

  @keyframes orbFloat {
    0%, 100% { transform: translate(0, 0) scale(1); }
    33% { transform: translate(30px, -20px) scale(1.05); }
    66% { transform: translate(-20px, 15px) scale(0.95); }
  }

  /* ======================== 主内容 ======================== */
  .login-wrapper {
    position: relative;
    z-index: 1;
    width: 100%;
    max-width: 380px;
    padding: calc(24px + var(--safe-area-top, 0px)) 24px calc(24px + var(--safe-area-bottom, 0px));
    margin: auto;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
  }

  /* ======================== Logo ======================== */
  .logo-area {
    text-align: center;
    margin-bottom: 32px;
  }

  .logo-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 64px;
    height: 64px;
    border-radius: 20px;
    background: var(--color-primary);
    color: var(--color-on-primary);
    box-shadow: var(--shadow-glow);
    margin-bottom: 16px;
  }

  .app-name {
    font-size: 1.75rem;
    font-weight: 800;
    color: var(--text-primary);
    letter-spacing: 1px;
    margin: 0 0 6px;
  }

  .app-desc {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    margin: 0;
    letter-spacing: 2px;
  }

  /* ======================== 登录卡片 ======================== */
  .login-card {
    width: 100%;
    background: var(--bg-secondary);
    backdrop-filter: blur(24px);
    -webkit-backdrop-filter: blur(24px);
    border: 1px solid var(--surface-border);
    border-radius: 20px;
    padding: 32px 24px 28px;
  }

  .card-title {
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--text-primary);
    text-align: center;
    margin: 0 0 28px;
  }

  /* ======================== 输入框 ======================== */
  .login-form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .input-group {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0 16px;
    height: 52px;
    border-radius: 14px;
    background: var(--bg-tertiary);
    border: 1.5px solid var(--surface-border-hover);
    transition:
      background-color 0.25s ease,
      border-color 0.25s ease,
      box-shadow 0.25s ease;

    &.focused {
      border-color: var(--color-primary);
      background: var(--bg-secondary);
      box-shadow: 0 0 0 3px var(--color-primary-bg);
    }

    &.error {
      border-color: var(--color-error);
      animation: shake 0.35s ease;
    }
  }

  .input-icon {
    flex-shrink: 0;
    color: var(--text-secondary);
    display: flex;
    transition: color 0.25s;

    .focused & {
      color: var(--color-primary-text);
    }
  }

  .input-group input {
    flex: 1;
    min-width: 0;
    width: 100%;
    background: transparent;
    border: none;
    outline: none;
    color: var(--text-primary);
    font-size: 0.9375rem;
    font-weight: 500;
    height: 100%;

    &::placeholder {
      color: var(--text-tertiary);
      font-weight: 400;
    }
  }

  .toggle-pw {
    flex-shrink: 0;
    background: none;
    border: none;
    min-width: 32px;
    height: 44px;
    align-items: center;
    justify-content: center;
    color: var(--text-secondary);
    cursor: pointer;
    display: flex;
    transition: color 0.2s;

    &:active {
      color: var(--text-primary);
    }
  }

  /* ======================== B-17: 锁定提示 ======================== */
  .lockout-tip {
    text-align: center;
    color: var(--color-error-text);
    font-size: 0.8125rem;
    padding: 8px 0;
    animation: fadeUp 0.3s ease-out;
  }

  /* ======================== 登录按钮 ======================== */
  .submit-btn {
    width: 100%;
    height: 52px;
    border: none;
    border-radius: 14px;
    background: var(--color-primary);
    color: var(--color-on-primary, #fff);
    font-size: 1rem;
    font-weight: 700;
    letter-spacing: 4px;
    cursor: pointer;
    margin-top: 8px;
    position: relative;
    overflow: hidden;
    transition: transform 0.15s, box-shadow 0.25s;
    box-shadow: var(--shadow-glow);

    &:active:not(:disabled) {
      transform: scale(0.97);
    }

    &:disabled {
      opacity: 0.7;
      cursor: not-allowed;
    }

    /* 光泽扫过动画 */
    &::after {
      content: '';
      position: absolute;
      top: 0;
      left: -100%;
      width: 60%;
      height: 100%;
      background: linear-gradient(
        90deg,
        transparent,
        rgba(255, 255, 255, 0.15),
        transparent
      );
      animation: shimmer 3s ease-in-out infinite;
    }
  }

  @keyframes shimmer {
    0% { left: -100%; }
    100% { left: 200%; }
  }

  /* 加载动画小点 */
  .loading-dots {
    display: flex;
    gap: 6px;
    justify-content: center;

    i {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: currentColor;
      animation: dotBounce 0.6s ease-in-out infinite;

      &:nth-child(2) { animation-delay: 0.1s; }
      &:nth-child(3) { animation-delay: 0.2s; }
    }
  }

  @keyframes dotBounce {
    0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
    40% { transform: scale(1); opacity: 1; }
  }

  /* ======================== 底部 ======================== */
  .footer {
    margin-top: 28px;
    text-align: center;
    color: var(--text-tertiary);
    font-size: 0.6875rem;
    letter-spacing: 1px;
  }

  /* ======================== 动画 ======================== */
  .fade-up {
    animation: fadeUp 0.6s ease-out both;
  }

  @keyframes fadeUp {
    from {
      opacity: 0;
      transform: translateY(24px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  @keyframes shake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-6px); }
    40% { transform: translateX(6px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }

  /* ======================== 全局控制 ======================== */
  :global(.login-page-active) {
    height: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
  }
</style>
