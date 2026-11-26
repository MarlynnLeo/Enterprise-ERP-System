<template>
  <el-card class="profile-card activity-card" shadow="hover">
    <template #header>
      <div class="card-header">
        <div class="header-left">
          <el-icon class="header-icon"><Clock /></el-icon>
          <span class="header-title">活动记录</span>
        </div>
        <el-button type="primary" size="small" @click="exportActivities">
          <el-icon><Download /></el-icon> 导出
        </el-button>
      </div>
    </template>

    <div class="activity-filters">
      <el-select v-model="filterType" placeholder="筛选类型" @change="handleFilterChange">
        <el-option label="全部" value="all" />
        <el-option label="登录" value="login" />
        <el-option label="系统" value="system" />
        <el-option label="资料" value="profile" />
        <el-option label="任务" value="task" />
      </el-select>
      <el-date-picker
        v-model="dateRange"
        type="daterange"
        value-format="YYYY-MM-DD"
        range-separator="至"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        @change="handleFilterChange"
      />
    </div>

    <EmptyState
      v-if="displayActivities.length === 0"
      description="暂无真实业务操作记录"
      :image-size="96"
    />
    <el-timeline v-else class="activity-timeline">
      <el-timeline-item
        v-for="activity in displayActivities"
        :key="activity.id || `${activity.timestamp}-${activity.content}`"
        :timestamp="activity.timestamp"
        :color="getActivityColor(activity.category)"
        placement="top"
      >
        <el-card class="activity-item-card" shadow="hover">
          <div class="activity-content">
            <el-icon class="activity-icon" :color="getActivityColor(activity.category)">
              <component :is="getActivityIconComponent(activity.category)" />
            </el-icon>
            <div class="activity-text">
              <div class="activity-title">{{ activity.content }}</div>
              <div class="activity-category">{{ getActivityCategoryName(activity.category) }}</div>
            </div>
          </div>
        </el-card>
      </el-timeline-item>
    </el-timeline>

    <div class="load-more" v-if="props.hasMore && displayActivities.length > 0">
      <el-button type="primary" text :loading="props.loading" :disabled="props.loading" @click="loadMore">
        <el-icon><More /></el-icon> 加载更多活动
      </el-button>
    </div>
  </el-card>
</template>

<script setup>
import { ref, computed } from 'vue'
import {
  Clock, Download, More, User, Setting, Edit, CircleCheck, InfoFilled
} from '@element-plus/icons-vue'

const props = defineProps({
  activities: {
    type: Array,
    default: () => []
  },
  hasMore: {
    type: Boolean,
    default: false
  },
  loading: {
    type: Boolean,
    default: false
  },
  serverFiltered: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['export', 'load-more', 'filter-change'])

const filterType = ref('all')
const dateRange = ref([])

const displayActivities = computed(() => {
  if (props.serverFiltered) return props.activities

  let result = props.activities

  if (filterType.value !== 'all') {
    result = result.filter(a => a.category === filterType.value)
  }

  if (dateRange.value && dateRange.value.length === 2) {
    const start = new Date(`${dateRange.value[0]}T00:00:00`).getTime()
    const end = new Date(`${dateRange.value[1]}T00:00:00`).getTime() + 86400000
    result = result.filter(a => {
      const time = new Date(a.timestamp).getTime()
      return time >= start && time < end
    })
  }

  return result
})

const handleFilterChange = () => {
  const [startDate, endDate] = Array.isArray(dateRange.value) && dateRange.value.length === 2
    ? dateRange.value
    : [undefined, undefined]
  emit('filter-change', {
    category: filterType.value === 'all' ? undefined : filterType.value,
    startDate,
    endDate
  })
}

const loadMore = () => {
  if (!props.loading && props.hasMore) {
    emit('load-more')
  }
}

const exportActivities = () => {
  const [startDate, endDate] = Array.isArray(dateRange.value) && dateRange.value.length === 2
    ? dateRange.value
    : [undefined, undefined]
  emit('export', {
    category: filterType.value === 'all' ? undefined : filterType.value,
    startDate,
    endDate
  })
}

const getActivityColor = (category) => {
  const map = {
    login: 'var(--color-primary)',
    system: 'var(--color-warning)',
    profile: 'var(--color-success)',
    task: 'var(--color-danger)'
  }
  return map[category] || 'var(--color-text-secondary)'
}

const getActivityIconComponent = (category) => {
  const map = {
    login: User,
    system: Setting,
    profile: Edit,
    task: CircleCheck
  }
  return map[category] || InfoFilled
}

const getActivityCategoryName = (category) => {
  const map = {
    login: '登录活动',
    system: '系统通知',
    profile: '资料更新',
    task: '任务操作'
  }
  return map[category] || '其他活动'
}
</script>

<style scoped>
.profile-card {
  border-radius: var(--radius-md);
  background: var(--color-bg-base);
  border: 1px solid var(--color-border-lighter);
  box-shadow: var(--shadow-sm);
}

.profile-card :deep(.el-card__header) {
  padding: 16px 18px;
}

.profile-card :deep(.el-card__body) {
  padding: 20px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.header-icon {
  width: 40px;
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  color: var(--color-on-primary);
  background: var(--color-primary);
  border-radius: 50%;
  box-sizing: border-box;
}

.header-title {
  font-size: 16px;
  font-weight: 800;
  color: var(--color-text-primary);
}

.activity-filters {
  display: flex;
  gap: 12px;
  margin-bottom: 24px;
  flex-wrap: wrap;
  padding: 14px;
  border: 1px solid var(--color-border-lighter);
  border-radius: var(--radius-md);
  background: var(--color-bg-hover);
}

.activity-timeline {
  padding-left: 2px;
}

.activity-item-card {
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-lighter);
  box-shadow: none;
}

.activity-content {
  display: flex;
  align-items: center;
  gap: 16px;
}

.activity-icon {
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  background: var(--color-bg-hover);
  border: 1px solid var(--color-border-lighter);
  border-radius: 50%;
  box-sizing: border-box;
}

.activity-text {
  flex: 1;
}

.activity-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}

.activity-category {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.load-more {
  text-align: center;
  margin-top: 20px;
  padding-top: 20px;
  border-top: 1px solid var(--color-border-lighter);
}

@media (max-width: 768px) {
  .profile-card :deep(.el-card__body) {
    padding: 16px;
  }

  .card-header {
    align-items: stretch;
    flex-direction: column;
    gap: 12px;
  }

  .card-header :deep(.el-button) {
    width: 100%;
  }

  .activity-filters :deep(.el-select),
  .activity-filters :deep(.el-date-editor) {
    width: 100%;
  }
}
</style>
