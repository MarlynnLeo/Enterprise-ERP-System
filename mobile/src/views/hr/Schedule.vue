<template>
  <div class="page-container">
    <NavBar title="考勤规则与花名册" left-arrow @click-left="$router.go(-1)" />
    <div class="page-body">
      <CellGroup inset title="考勤规则">
        <Loading v-if="rulesLoading" size="24px" vertical>加载规则中...</Loading>
        <Cell v-else-if="rulesError" title="规则读取失败，点击重试" is-link @click="fetchRules" />
        <template v-else>
          <Cell v-for="rule in rules" :key="rule.id" :title="rule.ruleName" :value="formatRule(rule.ruleValue)" :label="rule.description" />
          <Cell v-if="!rules.length" title="暂无考勤规则" />
        </template>
      </CellGroup>
      <CellGroup v-if="canEmployees" inset title="员工花名册">
        <Search v-model="keyword" placeholder="搜索员工姓名或工号" @search="searchEmployees" @clear="searchEmployees" />
        <List v-model:loading="loading" v-model:error="error" :finished="finished" error-text="加载失败，点击重试" finished-text="没有更多员工" @load="loadEmployees">
          <Cell v-for="emp in employees" :key="emp.id" :title="emp.name" :value="emp.departmentName || '--'" :label="emp.employeeNo" />
        </List>
        <Empty v-if="!loading && !error && !employees.length" description="暂无员工数据" />
      </CellGroup>
    </div>
  </div>
</template>

<script setup>
  import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
  import { NavBar, CellGroup, Cell, Loading, List, Search, Empty } from 'vant'
  import { hrApi } from '@/api'
  import { extractApiList } from '@/utils/apiHelper'
  import { usePagination } from '@/composables/usePagination'
  import { useAuthStore } from '@/stores/auth'

  const authStore = useAuthStore()
  const canEmployees = computed(() => authStore.hasPermission('hr:employees:view'))
  const rulesLoading = ref(false)
  const rulesError = ref(false)
  const rules = ref([])
  const keyword = ref('')
  let disposed = false
  let requestId = 0
  onBeforeUnmount(() => { disposed = true; requestId++ })
  const { list: employees, loading, finished, error, onLoad, onRefresh } = usePagination(params => hrApi.getEmployees(params), { immediate: false })
  const loadEmployees = () => canEmployees.value ? onLoad() : Promise.resolve()
  const searchEmployees = () => canEmployees.value ? onRefresh({ keyword: keyword.value.trim() || undefined }) : Promise.resolve()
  const formatRule = value => {
    let parsed = value
    if (typeof value === 'string') { try { parsed = JSON.parse(value) } catch { return value } }
    if (!parsed || typeof parsed !== 'object') return String(parsed ?? '--')
    const labels = { days: '天数', fine: '罚款', amount: '金额', count: '次数', cancel: '取消满勤', min_minutes: '最短分钟', max_minutes: '最长分钟', desc: '说明' }
    return Object.entries(parsed).map(([key, entry]) => `${labels[key] || key}: ${typeof entry === 'boolean' ? entry ? '是' : '否' : entry}`).join('；')
  }

  const fetchRules = async () => {
    const request = ++requestId
    rulesLoading.value = true; rulesError.value = false; rules.value = []
    try {
      const response = await hrApi.getAttendanceRules()
      if (!disposed && request === requestId) rules.value = extractApiList(response)
    } catch { if (!disposed && request === requestId) rulesError.value = true }
    finally { if (request === requestId) rulesLoading.value = false }
  }

  onMounted(() => { fetchRules(); loadEmployees() })
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 0 12px var(--app-bottom-space); }
</style>
