import { beforeEach, describe, expect, test, vi } from 'vitest'
import { showToast } from 'vant'
import '@/router'
import { apPayWithPricePermissions } from './helpers/apPaymentApprovalFixture'

const state = vi.hoisted(() => ({ routes: [], guard: null, permissions: [] }))
vi.mock('vue-router', () => ({
  createWebHistory: vi.fn(),
  createRouter: ({ routes }) => {
    state.routes = routes
    return { beforeEach: guard => { state.guard = guard }, onError: vi.fn() }
  }
}))
vi.mock('vant', () => ({ showToast: vi.fn() }))
vi.mock('@/composables/useTheme', () => ({ loadThemeForUser: vi.fn(async () => {}) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  isAuthenticated: true, profileLoaded: true, permissionsLoaded: true, userId: 1,
  hasPermission(permission) {
    if (Array.isArray(permission)) return permission.some(code => this.hasPermission(code))
    return state.permissions.some(value => value === '*' || value === permission ||
      (value.endsWith(':*') && permission.startsWith(value.slice(0, -1))))
  },
  hasChildPermission: permission => state.permissions.some(value => value.startsWith(`${permission}:`)),
  refreshPermissions: vi.fn(async () => {})
}) }))

beforeEach(() => { state.permissions = []; showToast.mockClear() })

describe('mobile final route permission contracts', () => {
  test.each(['finance:ap:view', 'finance:ap:pay', 'finance:ap:create', 'finance:ap:approve'])(
    'allows scoped AP approval reads with %s', async permission => {
      state.permissions = [permission]
      for (const path of ['/finance/ap/payment-approvals', '/finance/ap/payment-approvals/:id']) {
        const route = state.routes.find(item => item.path === path)
        expect(await state.guard({ ...route, fullPath: path.replace(':id', '5') })).toBe(true)
      }
    }
  )
  test('allows create or pay for AP applications while normal payment creation requires pay', async () => {
    const application = state.routes.find(route => route.path === '/finance/ap/payment-approvals/create')
    const payment = state.routes.find(route => route.path === '/finance/ap/payments/create')
    expect(application.props).toEqual({ approvalMode: true })
    expect(application.meta.permission).toEqual(['finance:ap:create', 'finance:ap:pay'])
    expect(payment.meta.permission).toBe('finance:ap:pay')
    state.permissions = ['finance:ap:approve']
    expect(await state.guard({ ...application, fullPath: application.path })).toBe('/')
    expect(await state.guard({ ...payment, fullPath: payment.path })).toBe('/')
    state.permissions = ['finance:ap:create']
    expect(await state.guard({ ...application, fullPath: application.path })).toBe(true)
    expect(await state.guard({ ...payment, fullPath: payment.path })).toBe('/')
  })
  test('AP pay with lawful price grants and no AP create can enter the exact application route', async () => {
    state.permissions = [...apPayWithPricePermissions]
    expect(state.permissions).not.toContain('finance:ap:create')
    expect(state.permissions).not.toContain('finance:ap:approve')
    expect(state.permissions).not.toContain('*')
    for (const path of ['/finance/ap/payment-approvals', '/finance/ap/payment-approvals/create', '/finance/ap/payments/create']) {
      const route = state.routes.find(item => item.path === path)
      expect(await state.guard({ ...route, fullPath: path })).toBe(true)
    }
    expect(showToast).not.toHaveBeenCalled()
  })
  test.each([
    ['AP view with prices', ['finance:ap:view', 'finance:price:view', 'finance:price:update']],
    ['price and payment alias only', ['finance:price:view', 'finance:price:update', 'finance:payments:create']]
  ])('%s cannot enter either application or normal payment creation', async (_label, permissions) => {
    state.permissions = permissions
    for (const path of ['/finance/ap/payment-approvals/create', '/finance/ap/payments/create']) {
      const route = state.routes.find(item => item.path === path)
      expect(await state.guard({ ...route, fullPath: path })).toBe('/')
    }
    expect(showToast).toHaveBeenCalledWith('您没有权限访问此页面')
  })
  test.each(['/quality/rework', '/quality/rework/:id'])('keeps the dedicated permission after central rules for %s', path => {
    expect(state.routes.find(route => route.path === path).meta.permission).toBe('quality:rework:view')
  })

  test.each(['quality:incoming:view', 'quality:reports:view', 'quality:nonconforming:view'])(
    'denies rework navigation with only unrelated %s permission', async permission => {
      state.permissions = [permission]
      const route = state.routes.find(route => route.path === '/quality/rework/:id')
      expect(await state.guard({ ...route, fullPath: '/quality/rework/5' })).toBe('/')
      expect(showToast).toHaveBeenCalledWith('您没有权限访问此页面')
    }
  )

  test.each(['quality:rework:view', 'quality:*', '*'])('allows authorized rework navigation for %s', async permission => {
    state.permissions = [permission]
    const route = state.routes.find(route => route.path === '/quality/rework')
    expect(await state.guard({ ...route, fullPath: route.path })).toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })

  test('applies dedicated first-article route permissions and blocks unrelated permissions', async () => {
    expect(state.routes.find(route => route.path === '/quality/first-article').meta.permission).toEqual([
      'quality:first-article:view',
      'quality:inspections:view'
    ])
    expect(state.routes.find(route => route.path === '/quality/first-article/create').meta.permission).toEqual([
      'quality:first-article:create',
      'quality:inspections:create'
    ])

    state.permissions = ['quality:incoming:view']
    const detailRoute = state.routes.find(route => route.path === '/quality/first-article/:id')
    expect(await state.guard({ ...detailRoute, fullPath: '/quality/first-article/9' })).toBe('/')
    expect(showToast).toHaveBeenCalledWith('您没有权限访问此页面')

    showToast.mockClear()
    state.permissions = ['quality:inspections:view']
    expect(await state.guard({ ...detailRoute, fullPath: '/quality/first-article/9' })).toBe(true)
    expect(showToast).not.toHaveBeenCalled()
  })
})
