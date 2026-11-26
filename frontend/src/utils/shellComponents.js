import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const SHELL_COMPONENTS = {
  FinanceQueryCard,
  BusinessTable,
  BatchActionBar,
  PageHeader,
  EmptyState,
  AppDialog
}

/**
 * 在已登录主框架（Layout）挂载阶段同步注册高频公共业务外壳组件：
 * 1. 避免在 main.js 首屏导入拖慢 /login；
 * 2. 避免 global defineAsyncComponent 在首次进入业务路由时触发二次异步请求闪烁。
 */
export function registerShellComponents(app) {
  if (!app || typeof app.component !== 'function') return
  for (const [name, component] of Object.entries(SHELL_COMPONENTS)) {
    if (!app.component(name)) {
      app.component(name, component)
    }
  }
}
