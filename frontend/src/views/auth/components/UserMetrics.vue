<template>
  <div class="stats-container">
    <!-- 顶部标题卡片 -->
    <div class="stats-header">
      <div class="stats-header-left">
        <div class="stats-icon-wrapper">
          <el-icon class="stats-icon"><DataAnalysis /></el-icon>
        </div>
        <div class="stats-title-group">
          <h2 class="stats-title">个人数据统计</h2>
          <p class="stats-subtitle">全面了解您的工作表现和活跃情况</p>
        </div>
      </div>
      <div class="stats-header-right">
        <el-tag type="success" effect="dark" size="large">
          <el-icon><Trophy /></el-icon>
          综合评分: {{ efficiencyScore }}分
        </el-tag>
      </div>
    </div>

    <!-- 核心指标卡片 -->
    <el-row :gutter="20" class="core-metrics">
      <el-col :xs="24" :sm="12" :md="8">
        <div class="metric-card metric-card-1">
          <div class="metric-bg-decoration"></div>
          <div class="metric-content">
            <div class="metric-icon-wrapper">
              <el-icon class="metric-icon"><TrendCharts /></el-icon>
            </div>
            <div class="metric-info">
              <div class="metric-label">效率评分</div>
              <div class="metric-value">{{ efficiencyScore }}<span class="metric-unit">分</span></div>
              <div class="metric-desc">
                <el-icon><InfoFilled /></el-icon>
                任务完成效率指标
              </div>
            </div>
          </div>
          <div class="metric-progress">
            <el-progress :percentage="efficiencyScore" :show-text="false" :stroke-width="4" />
          </div>
        </div>
      </el-col>
      <el-col :xs="24" :sm="12" :md="8">
        <div class="metric-card metric-card-2">
          <div class="metric-bg-decoration"></div>
          <div class="metric-content">
            <div class="metric-icon-wrapper">
              <el-icon class="metric-icon"><Timer /></el-icon>
            </div>
            <div class="metric-info">
              <div class="metric-label">平均响应</div>
              <div class="metric-value">{{ averageResponseTime }}</div>
              <div class="metric-desc">
                <el-icon><InfoFilled /></el-icon>
                处理任务平均用时
              </div>
            </div>
          </div>
          <div class="metric-trend">
            <el-icon><Promotion /></el-icon>
            <span>效率提升</span>
          </div>
        </div>
      </el-col>
      <el-col :xs="24" :sm="12" :md="8">
        <div class="metric-card metric-card-3">
          <div class="metric-bg-decoration"></div>
          <div class="metric-content">
            <div class="metric-icon-wrapper">
              <el-icon class="metric-icon"><Calendar /></el-icon>
            </div>
            <div class="metric-info">
              <div class="metric-label">活跃天数</div>
              <div class="metric-value">{{ daysActive }}<span class="metric-unit">天</span></div>
              <div class="metric-desc">
                <el-icon><InfoFilled /></el-icon>
                本月累计活跃
              </div>
            </div>
          </div>
          <div class="metric-badge">
            <el-icon><StarFilled /></el-icon>
            活跃用户
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 图表统计区 -->
    <el-row :gutter="20" class="stat-charts">
      <el-col :xs="24" :sm="24" :md="12">
        <div class="chart-card chart-card-1">
          <div class="chart-card-header">
            <div class="chart-title-group">
              <el-icon class="chart-icon"><CircleCheck /></el-icon>
              <div>
                <h3 class="chart-title">待办事项完成率</h3>
                <p class="chart-subtitle">任务执行情况统计</p>
              </div>
            </div>
            <el-tag :type="todoCompletionRate >= 80 ? 'success' : todoCompletionRate >= 60 ? 'warning' : 'danger'" effect="dark">
              {{ todoCompletionRate >= 80 ? '优秀' : todoCompletionRate >= 60 ? '良好' : '待提升' }}
            </el-tag>
          </div>
          <div class="chart-body">
            <div class="chart-progress-wrapper">
              <el-progress
                type="dashboard"
                :percentage="todoCompletionRate"
                :width="180"
                :stroke-width="15"
                :color="[
                  { color: 'var(--color-danger)', percentage: 40 },
                  { color: 'var(--color-warning)', percentage: 70 },
                  { color: 'var(--color-success)', percentage: 100 }
                ]"
              >
                <template #default="{ percentage }">
                  <div class="progress-content">
                    <span class="percentage-value">{{ percentage }}%</span>
                    <span class="percentage-label">完成度</span>
                  </div>
                </template>
              </el-progress>
            </div>
            <div class="chart-stats-grid">
              <div class="stat-grid-item">
                <div class="stat-grid-icon stat-grid-icon--success">
                  <el-icon><CircleCheck /></el-icon>
                </div>
                <div class="stat-grid-info">
                  <div class="stat-grid-label">已完成</div>
                  <div class="stat-grid-value">{{ completedTodos }}</div>
                </div>
              </div>
              <div class="stat-grid-item">
                <div class="stat-grid-icon stat-grid-icon--primary">
                  <el-icon><Document /></el-icon>
                </div>
                <div class="stat-grid-info">
                  <div class="stat-grid-label">总计</div>
                  <div class="stat-grid-value">{{ totalTodos }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-col>
      <el-col :xs="24" :sm="24" :md="12">
        <div class="chart-card chart-card-2">
          <div class="chart-card-header">
            <div class="chart-title-group">
              <el-icon class="chart-icon"><Promotion /></el-icon>
              <div>
                <h3 class="chart-title">本月活跃度</h3>
                <p class="chart-subtitle">工作活跃情况分析</p>
              </div>
            </div>
            <el-tag :type="monthlyActivity >= 80 ? 'success' : monthlyActivity >= 60 ? 'warning' : 'info'" effect="dark">
              {{ monthlyActivity >= 80 ? '非常活跃' : monthlyActivity >= 60 ? '较活跃' : '一般' }}
            </el-tag>
          </div>
          <div class="chart-body">
            <div class="chart-progress-wrapper">
              <el-progress
                type="dashboard"
                :percentage="monthlyActivity"
                :width="180"
                :stroke-width="15"
                :color="[
                  { color: 'var(--color-text-secondary)', percentage: 40 },
                  { color: 'var(--color-warning)', percentage: 70 },
                  { color: 'var(--color-success)', percentage: 100 }
                ]"
              >
                <template #default="{ percentage }">
                  <div class="progress-content">
                    <span class="percentage-value">{{ percentage }}%</span>
                    <span class="percentage-label">活跃度</span>
                  </div>
                </template>
              </el-progress>
            </div>
            <div class="chart-stats-grid">
              <div class="stat-grid-item">
                <div class="stat-grid-icon stat-grid-icon--danger">
                  <el-icon><User /></el-icon>
                </div>
                <div class="stat-grid-info">
                  <div class="stat-grid-label">登录次数</div>
                  <div class="stat-grid-value">{{ loginCount }}</div>
                </div>
              </div>
              <div class="stat-grid-item">
                <div class="stat-grid-icon stat-grid-icon--info">
                  <el-icon><CircleCheck /></el-icon>
                </div>
                <div class="stat-grid-info">
                  <div class="stat-grid-label">完成任务</div>
                  <div class="stat-grid-value">{{ tasksCompleted }}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import {
  DataAnalysis, Trophy, TrendCharts, Timer, Calendar, InfoFilled,
  Promotion, StarFilled, CircleCheck, Document, User
} from '@element-plus/icons-vue'

const props = defineProps({
  efficiencyScore: {
    type: Number,
    default: 0
  },
  averageResponseTime: {
    type: String,
    default: '暂无'
  },
  daysActive: {
    type: Number,
    default: 0
  },
  completedTodos: {
    type: Number,
    default: 0
  },
  totalTodos: {
    type: Number,
    default: 0
  },
  monthlyActivity: {
    type: Number,
    default: null
  },
  loginCount: {
    type: Number,
    default: 0
  },
  tasksCompleted: {
    type: Number,
    default: 0
  }
})

const todoCompletionRate = computed(() => {
  if (props.totalTodos === 0) return 0
  return Math.round((props.completedTodos / props.totalTodos) * 100)
})

// 优先使用后端真实统计的本月活跃度（daysActive / 30 * 100）
const monthlyActivity = computed(() => {
  if (props.monthlyActivity !== null && props.monthlyActivity !== undefined) {
    return Math.min(Math.max(Math.round(Number(props.monthlyActivity) || 0), 0), 100)
  }
  return Math.min(Math.round(((props.daysActive || 0) / 30) * 100), 100)
})
</script>

<style scoped>
.stats-container {
  padding: 10px;
}

.stats-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 24px;
  background: var(--color-bg-base);
  padding: 20px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-lighter);
}

.stats-header-left {
  display: flex;
  align-items: center;
  gap: 16px;
}

.stats-icon-wrapper {
  width: 48px;
  height: 48px;
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
}

.stats-title {
  font-size: 18px;
  font-weight: 600;
  margin: 0 0 4px 0;
  color: var(--color-text-primary);
}

.stats-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}

/* 核心指标卡片（经典紧凑横向摘要条） */
.core-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 0 !important;
  margin: 0 0 16px !important;
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-lg, 12px);
  background: var(--color-bg-base);
  overflow: hidden;
}

.core-metrics > :deep(.el-col) {
  flex: 1 1 180px;
  max-width: none;
  padding: 0 !important;
}

.core-metrics > :deep(.el-col + .el-col) .metric-card {
  border-left: 1px solid var(--color-border-light, var(--color-border-base));
}

.metric-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px 16px;
  border-radius: 0;
  background: var(--color-bg-base);
  border: 0;
  transition: background-color var(--transition-fast, 0.15s);
  height: 100%;
  box-sizing: border-box;
  position: relative;
  overflow: hidden;
}

.metric-card:hover {
  background: var(--color-bg-light, var(--color-bg-hover));
}

.metric-bg-decoration,
.metric-icon-wrapper {
  display: none;
}

.metric-card-1 { --metric-color: var(--color-primary); color: var(--color-primary-text, var(--color-primary)); }
.metric-card-2 { --metric-color: var(--color-success); color: var(--color-success-text, var(--color-success)); }
.metric-card-3 { --metric-color: var(--color-warning); color: var(--color-warning-text, var(--color-warning)); }

.metric-content {
  display: flex;
  gap: 12px;
  z-index: 1;
}

.metric-info {
  flex: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
  min-width: 0;
}

.metric-label {
  order: 1;
  font-size: var(--font-size-xs, 12px);
  color: var(--color-text-secondary);
  margin-bottom: 0;
}

.metric-value {
  order: 2;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums lining-nums;
  font-size: var(--font-size-xl, 18px);
  font-weight: 600;
  color: var(--color-text-primary);
  line-height: 1.4;
}

.metric-unit {
  font-size: var(--font-size-xs, 12px);
  font-weight: 400;
  margin-left: 2px;
  color: var(--color-text-secondary);
}

.metric-desc {
  order: 3;
  flex-basis: 100%;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-xs, 12px);
  color: var(--color-text-muted, var(--color-text-placeholder));
  margin-top: 2px;
}

.metric-progress {
  margin-top: 8px;
}

.metric-trend {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: var(--font-size-xs, 12px);
  color: var(--color-success-text, var(--color-success));
  font-weight: 500;
}

.metric-badge {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: var(--font-size-xs, 12px);
  color: var(--color-warning-text, var(--color-warning));
  background: var(--color-warning-light);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
}

/* 图表统计区 */
.stat-charts {
  margin-bottom: 30px;
}

.chart-card {
  background: var(--color-bg-base);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-lighter);
  padding: 24px;
  height: 100%;
  margin-bottom: 20px;
}

.chart-card-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 30px;
}

.chart-title-group {
  display: flex;
  gap: 12px;
}

.chart-icon {
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 21px;
  color: var(--color-on-primary);
  background: var(--color-primary);
  border-radius: 50%;
}

.chart-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.chart-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.chart-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 30px;
}

.chart-progress-wrapper {
  position: relative;
}

.progress-content {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.percentage-value {
  font-size: 28px;
  font-weight: 700;
  color: var(--color-text-primary);
}

.percentage-label {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-top: 4px;
}

.chart-stats-grid {
  display: flex;
  gap: 40px;
  width: 100%;
  justify-content: center;
}

.stat-grid-item {
  display: flex;
  align-items: center;
  gap: 12px;
}

.stat-grid-icon {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-on-primary);
  font-size: 18px;
}

.stat-grid-icon--success {
  background: var(--color-success);
}

.stat-grid-icon--primary {
  background: var(--color-primary);
}

.stat-grid-icon--danger {
  background: var(--color-danger);
}

.stat-grid-icon--info {
  background: var(--color-info);
}

.stat-grid-info {
  display: flex;
  flex-direction: column;
}

.stat-grid-label {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.stat-grid-value {
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

/* 响应式调整 */
@media (max-width: 768px) {
  .chart-stats-grid {
    flex-direction: column;
    gap: 16px;
    align-items: center;
  }
}
</style>
