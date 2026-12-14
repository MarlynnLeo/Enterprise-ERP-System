/**
 * index.js
 * @description 应用程序路由配置入口
 * @date 2025-08-27
 * @version 2.0.0 — 模块化重构
 */

import { createRouter, createWebHistory } from 'vue-router'
import { getActivePinia } from 'pinia'
import { useAuthStore } from '../stores/auth'
import { useDictionaryStore } from '../stores/dictionary'
import { useThemeStore } from '../stores/theme'
import { useUiPreferenceStore } from '../stores/uiPreferences'
import { ElMessage } from 'element-plus/es/components/message/index'
import 'element-plus/es/components/message/style/css'
import { runWhenIdle } from '@/utils/performanceMode'
import i18n from '../locales'

// 导入路由模块
import basedataRoute from './modules/basedata'
import inventoryRoute from './modules/inventory'
import financeRoute from './modules/finance'
import dataoverviewRoute from './modules/dataoverview'
import salesRoute from './modules/sales'
import purchaseRoute from './modules/purchase'
import productionRoutes from './modules/production'
import qualityRoute from './modules/quality'
import systemRoute from './modules/system'
import equipmentRoute from './modules/equipment'
import hrRoute from './modules/hr'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/auth/Login.vue'),
      meta: { requiresAuth: false }
    },
    {
      path: '/diagnose',
      name: 'NetworkDiagnosis',
      component: () => import('../views/system/NetworkDiagnosis.vue'),
      meta: { requiresAuth: false, title: '客户端网络与性能体检' }
    },
    {
      path: '/diagnosis',
      redirect: '/diagnose'
    },
    {
      path: '/force-password',
      name: 'forcePassword',
      component: () => import('../views/auth/ForceChangePassword.vue'),
      meta: { requiresAuth: true, title: '修改初始密码' }
    },
    {
      path: '/production-board',
      name: 'production-board',
      component: () => import('../views/public/ProductionBoard.vue'),
      meta: {
        requiresAuth: true,
        title: '生产流程可视化看板',
        permission: [
          'production:data-view',
          'production:plans:view',
          'production:tasks:view',
          'production:process:view'
        ]
      }
    },
    {
      path: '/',
      component: () => import('../views/Layout.vue'),
      meta: { requiresAuth: true },
      children: [
        {
          path: '',
          name: 'dashboard',
          component: () => import('../views/dashboard/Dashboard.vue'),
          meta: {
            requiresAuth: true,
            permission: 'dashboard'
          }
        },
        {
          path: 'dashboard',
          redirect: '/'
        },
        // 业务模块路由（从模块文件导入）
        basedataRoute,
        inventoryRoute,
        financeRoute,
        dataoverviewRoute,
        salesRoute,
        purchaseRoute,
        ...productionRoutes, // 生产路由是平级数组，需要展开
        qualityRoute,
        // 个人中心
        {
          path: 'profile',
          name: 'userProfile',
          component: () => import('../views/UserProfile.vue'),
          meta: {
            requiresAuth: true,
            title: '个人中心',
            titleKey: 'user.profile'
          },
          beforeEnter: async () => {
            const authStore = useAuthStore()
            try {
              if (!authStore.user) {
                await authStore.fetchUserProfile()
              }
            } catch (error) {
              console.error('加载用户信息失败:', error)
              ElMessage.error('加载用户信息失败，请重新登录')
              return '/login'
            }
          }
        },
        {
          path: 'workflow/approvals',
          name: 'workflowApprovals',
          component: () => import('../views/system/WorkflowApprovals.vue'),
          meta: {
            requiresAuth: true,
            title: '我的审批',
            permission: ['system:workflow:use', 'system:workflow']
          }
        },
        systemRoute,
        equipmentRoute,
        hrRoute
      ]
    },
    // 404 兜底路由显示独立错误页，保留用户当前错误路径语义
    {
      path: '/:pathMatch(.*)*',
      name: 'NotFound',
      component: () => import('@/views/NotFound.vue'),
      meta: { requiresAuth: false }
    }
  ]
})

let statCardIconsModulePromise = null

function scheduleStatCardEnhancement() {
  // Statistic icons are a legacy visual enhancement. Load and scan only the
  // current route after the browser has had time to paint the page; there is no
  // document-wide observer competing with menu interactions.
  runWhenIdle(async () => {
    const contentRoot = document.querySelector('.main-content')
    if (!contentRoot) return

    try {
      statCardIconsModulePromise ||= import('@/plugins/statCardIcons')
      const { initStatCardIcons } = await statCardIconsModulePromise
      initStatCardIcons(contentRoot)
    } catch (error) {
      // A decorative enhancement must never affect route navigation.
      console.error('统计卡片增强功能初始化失败:', error)
    }
  }, 1800)
}

router.afterEach((to) => {
  if (to.matched.some((record) => record.meta?.requiresAuth)) {
    scheduleStatCardEnhancement()
  }
})

function hasRoutePermission(authStore, requiredPermission) {
  if (!requiredPermission) return true
  if (authStore.hasPermission(requiredPermission)) {
    return true
  }
  return authStore.hasChildPermission(requiredPermission)
}

function findFirstAccessibleRoute(authStore, excludedPath) {
  const routes = router.getRoutes()
  const accessible = routes.find((route) => {
    if (!route.name || route.redirect || !route.meta?.requiresAuth || !route.meta.permission) return false
    if (!route.path || route.path.includes(':') || route.path === excludedPath) return false
    // This legacy route itself redirects home. Choosing it as the fallback
    // for a denied dashboard traps accounts without business permissions.
    if (route.path === '/force-password') return false
    return hasRoutePermission(authStore, route.meta.permission)
  })

  return accessible?.path || '/profile'
}

// 路由守卫 - 验证登录状态和权限
router.beforeEach(async (to) => {
  const authStore = useAuthStore()

  // 设置页面标题
  if (to.meta.title) {
    // i18n 就绪时用 meta.titleKey，否则回退中文 title
    const t = i18n?.global?.t
    const titleKey = to.meta.titleKey
    const pageTitle =
      (titleKey && t ? t(titleKey) : null) || to.meta.title || 'ERP'
    document.title = `${pageTitle} - ERP`
  } else {
    document.title = 'ERP'
  }

  // Already on login: do not bounce authenticated users through profile probes
  // that can race with a dying cookie session and thrash the browser.
  if (to.path === '/login') {
    if (authStore.isAuthenticated && authStore.sessionProbed && !authStore.mustChangePassword) {
      return '/'
    }
    return true
  }

  // 检查用户是否登录。PC 端认证令牌在 HttpOnly Cookie 中。
  // 冷启动即使本地有 user 缓存，也定期/首次向后端探测会话，避免 Cookie 失效仍显示已登录。
  const needSessionProbe = Boolean(
    to.meta.requiresAuth && (!authStore.isAuthenticated || !authStore.user || !authStore.sessionProbed)
  )
  const needPermissions = Boolean(
    to.path !== '/force-password' && to.meta.requiresAuth && !authStore.permissionsLoaded
  )

  const activePinia = getActivePinia()
  const ensureDictionaryReady = () => {
    if (!activePinia) return Promise.resolve()
    const dictionaryStore = useDictionaryStore(activePinia)
    if (dictionaryStore.isLoaded || typeof dictionaryStore.fetchDictionary !== 'function') {
      return Promise.resolve()
    }
    return dictionaryStore.fetchDictionary().catch(() => {})
  }

  if (needSessionProbe) {
    const canParallelBootstrap = Boolean(authStore.isAuthenticated && authStore.user && needPermissions)
    if (canParallelBootstrap) {
      const [profileOutcome, permissionsOutcome] = await Promise.allSettled([
        authStore.fetchUserProfile(false, false, true),
        authStore.fetchUserPermissions(),
        ensureDictionaryReady()
      ])
      if (profileOutcome.status === 'rejected' || !authStore.isAuthenticated) {
        return '/login'
      }
      if (permissionsOutcome.status === 'rejected') {
        console.error('加载权限数据失败:', permissionsOutcome.reason)
        ElMessage.error('权限数据加载失败，请重新登录')
        try {
          if (typeof authStore.clearClientSession === 'function') {
            authStore.clearClientSession()
          }
        } catch {
          // ignore
        }
        return '/login'
      }
    } else {
      try {
        // The guard handles an invalid session with an in-app redirect. Mark this
        // probe so the Axios fallback does not reload the entire application first.
        await authStore.fetchUserProfile(false, false, true)
      } catch {
        return '/login'
      }
      if (!authStore.isAuthenticated) {
        return '/login'
      }
    }
  }

  if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    return '/login'
  }

  if (authStore.isAuthenticated && to.path === '/force-password') {
    return '/'
  }

  // 如果用户已登录，按用户维度异步加载主题设置，避免同页切换账号时沿用旧主题
  if (authStore.isAuthenticated && to.path !== '/login') {
    const themeOwner = authStore.user?.id || authStore.user?.username || authStore.user?.name || 'authenticated'
    const themeStore = useThemeStore()
    if (themeStore.loadedForUser !== themeOwner) {
      runWhenIdle(() => {
        if (!authStore.isAuthenticated) return
        const currentOwner = authStore.user?.id || authStore.user?.username || authStore.user?.name || 'authenticated'
        if (currentOwner !== themeOwner) return
        themeStore.loadThemeForUser(themeOwner).catch(() => {})
      }, 3000)
    }
    if (activePinia) {
      const uiPrefStore = useUiPreferenceStore(activePinia)
      const prefOwner = authStore.user?.id ? String(authStore.user.id) : null
      if (prefOwner && (!uiPrefStore.loaded || uiPrefStore.loadedUserId !== prefOwner)) {
        uiPrefStore.loadForUser().catch(() => {})
      }
    }
  }

  // ✅ 修复: 不再基于 user.role 跳过权限检查
  // 所有用户都需要加载权限数据,由后端决定是否给予管理员权限

  // 确保权限与业务状态字典已就绪 — 在所有需要认证的路由中统一预加载
  // 避免 Cookie 恢复或 F5 刷新时业务页面在字典未就绪状态下渲染英文状态码
  if (to.path !== '/force-password' && to.meta.requiresAuth && authStore.isAuthenticated) {
    if (!authStore.permissionsLoaded) {
      const [permissionsOutcome] = await Promise.allSettled([
        authStore.fetchUserPermissions(),
        ensureDictionaryReady()
      ])
      if (permissionsOutcome.status === 'rejected') {
        console.error('加载权限数据失败:', permissionsOutcome.reason)
        ElMessage.error('权限数据加载失败，请重新登录')
        // fail-closed：权限未知时禁止进入受控页，避免半会话越权
        try {
          if (typeof authStore.clearClientSession === 'function') {
            authStore.clearClientSession()
          }
        } catch {
          // ignore
        }
        return '/login'
      }
    } else {
      await ensureDictionaryReady()
    }
  }

  // 检查用户是否有权限访问该路由
  // 统一复用 authStore.hasPermission，消除重复的权限判断逻辑
  if (to.meta.permission && authStore.isAuthenticated) {
    // 权限未成功加载时不得放行
    if (!authStore.permissionsLoaded) {
      ElMessage.error('权限未就绪，请重新登录')
      return '/login'
    }
    const requiredPermission = to.meta.permission

    const hasPermission = hasRoutePermission(authStore, requiredPermission)

    if (!hasPermission) {
      const fallback = findFirstAccessibleRoute(authStore, to.path)
      if (to.path !== '/' || fallback === '/profile') {
        ElMessage.error('您没有权限访问此页面')
      }
      return fallback
    }
  }
})

export default router
