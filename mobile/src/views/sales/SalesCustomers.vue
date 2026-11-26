<template>
  <div class="page-container">
    <NavBar title="客户管理" left-arrow @click-left="$router.go(-1)" />
    <div class="page-body">
      <Search v-model="keyword" placeholder="搜索客户名称/编号" @search="onSearch" @clear="onSearch" />
      <VanList
        v-model:loading="loading"
        :finished="finished"
        :immediate-check="false"
        finished-text="没有更多客户"
        @load="fetchData(false)"
      >
        <div v-for="cust in list" :key="cust.id" class="cust-card" @click="$router.push(`/basedata/customers/${cust.id}`)">
          <div class="cust-header">
            <span class="cust-name">{{ cust.name }}</span>
            <Tag v-if="cust.level" type="primary" size="medium">{{ cust.level }}</Tag>
          </div>
          <div class="cust-meta">{{ cust.customerCode || cust.code || '--' }}</div>
          <div class="cust-meta">
            <span v-if="cust.contactPerson || cust.contact">联系人: {{ cust.contactPerson || cust.contact }}</span>
            <span v-if="cust.contactPhone || cust.phone">
              {{ (cust.contactPerson || cust.contact) ? ' | ' : '' }}{{ cust.contactPhone || cust.phone }}
            </span>
          </div>
          <div class="cust-meta" v-if="cust.address">{{ cust.address }}</div>
        </div>
        <Empty v-if="list.length === 0 && !loading" description="暂无客户数据" />
      </VanList>
    </div>
  </div>
</template>

<script setup>
  import { ref, onMounted, onActivated } from 'vue'
  import { NavBar, Search, List as VanList, Empty, Tag } from 'vant'
  import { salesApi } from '@/api'
  import { extractApiPaginated } from '@/utils/apiHelper'

  const loading = ref(false)
  const finished = ref(false)
  const page = ref(1)
  const pageSize = 20
  const keyword = ref('')
  const list = ref([])
  let customerRequestSeq = 0
  let activatedOnce = false

  const fetchData = async (reset = false) => {
    if (!reset && (loading.value || finished.value)) return
    const seq = ++customerRequestSeq
    if (reset) {
      page.value = 1
      finished.value = false
    }
    loading.value = true
    try {
      const res = await salesApi.getCustomers({
        keyword: keyword.value.trim() || undefined,
        page: page.value,
        pageSize
      })
      if (seq !== customerRequestSeq) return
      const { list: rows, total } = extractApiPaginated(res)
      if (reset) {
        list.value = rows
      } else {
        const seen = new Set(list.value.map((c) => c.id))
        list.value.push(...rows.filter((c) => !seen.has(c.id)))
      }
      if (rows.length < pageSize || (total >= 0 && list.value.length >= total)) {
        finished.value = true
      } else {
        page.value += 1
      }
    } catch {
      if (seq === customerRequestSeq) {
        if (reset) list.value = []
        finished.value = true
      }
    } finally {
      if (seq === customerRequestSeq) loading.value = false
    }
  }

  const onSearch = () => fetchData(true)

  onMounted(() => fetchData(true))
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    fetchData(true)
  })
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 0 12px var(--app-bottom-space); }
  .cust-card {
    background: var(--van-background);
    border: 1px solid var(--van-border-color);
    border-radius: 10px; padding: 12px; margin-bottom: 8px;
  }
  .cust-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
  .cust-name { font-weight: 600; font-size: 0.9375rem; color: var(--text-primary); }
  .cust-meta { font-size: 0.75rem; color: var(--text-secondary); margin-top: 2px; }
</style>
