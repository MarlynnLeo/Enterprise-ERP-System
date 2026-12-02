<template>
  <div class="module-page budget-ai-container">
    <!-- 页头卡片 -->
    <PageHeader title="AI预算建议" subtitle="基于统一 AI 大模型服务 · 智能预算编制 · 异常检测 · 优化建议">
      <template #actions>
        <div class="token-stats flex-row gap-sm" v-if="usageStats.callCount > 0">
          <el-tag type="primary" effect="plain" round>调用 <strong>{{ usageStats.callCount }}</strong> 次</el-tag>
          <el-tag type="success" effect="plain" round>消耗 <strong>{{ formatTokens(usageStats.totalTokens) }}</strong> Tokens</el-tag>
        </div>
      </template>
    </PageHeader>
    <el-alert v-if="budgetOptionsError" type="error" title="预算选项未完整加载，请重试" :closable="false" />
    <el-button v-if="budgetOptionsError" :loading="budgetOptionsLoading" @click="fetchBudgetList">重试加载预算</el-button>

    <!-- 功能标签页 -->
    <el-alert v-if="!canAnalyze" type="info" title="AI预算分析需要金额查看权限" :closable="false" />
    <el-tabs v-else v-model="activeTab" type="border-card" class="ai-tabs">

      <!-- ==================== 智能预算建议 ==================== -->
      <el-tab-pane label="智能预算建议" name="recommendation">
        <div class="tab-header">
          <el-form :inline="true" class="search-form" >
            <el-form-item label="目标年度">
              <el-date-picker v-model="recYear" :disabled="loading.createBudget" type="year" placeholder="选择年度" value-format="YYYY" />
            </el-form-item>
            <el-form-item>
              <el-button type="primary" @click="fetchRecommendation" :loading="loading.recommendation">
                <el-icon><MagicStick /></el-icon> AI 生成预算建议
              </el-button>
            </el-form-item>
          </el-form>
          <UsageBadge :usage="recommendation?.usage" />
        </div>

        <!-- AI思考动画 -->
        <AiThinking v-if="loading.recommendation" text="AI正在分析历史数据并生成预算建议" @cancel="cancelAnalysis('recommendation')" />

        <el-alert v-if="recommendation?.aiSummary && !loading.recommendation" title="预算建议暂无数据" type="info"
          :description="recommendation.aiSummary" show-icon :closable="false" />
        <div v-if="recommendation?.recommendations?.length && !loading.recommendation">
          <!-- 汇总卡片 -->
          <el-row :gutter="20" class="summary-row">
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-blue">
                <div class="stat-label">建议总预算</div>
                <div class="stat-value">{{ formatMoney(recommendation.totalRecommendedBudget) }}</div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-purple">
                <div class="stat-label">分析科目数</div>
                <div class="stat-value">{{ recommendation.summary?.totalAccounts || 0 }} <small>个</small></div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-green">
                <div class="stat-label">高置信度</div>
                <div class="stat-value">{{ recommendation.summary?.highConfidence || 0 }} <small>个</small></div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-orange">
                <div class="stat-label">数据来源</div>
                <div class="stat-value-sm">{{ recommendation.dataSource }}</div>
                <div class="ai-model-tag"><el-icon class="icon-mid-sm"><Cpu /></el-icon> {{ recommendation.aiModel }}</div>
              </el-card>
            </el-col>
          </el-row>

          <!-- AI 整体分析 -->
          <el-alert v-if="recommendation.overallAnalysis" title="AI 整体分析" type="info"
            :description="recommendation.overallAnalysis" show-icon :closable="false" class="ai-alert" />
          <el-alert v-if="recommendation.trendAnalysis" title="趋势研判" type="success"
            :description="recommendation.trendAnalysis" show-icon :closable="false" class="ai-alert" />

          <!-- 图表区 -->
          <el-row :gutter="20" class="mt-md">
            <el-col :span="14">
              <el-card class="dashboard-card" shadow="hover"><template #header>预算建议 vs 历史平均</template>
                <div ref="recBarChart" class="chart-box-350"></div>
              </el-card>
            </el-col>
            <el-col :span="10">
              <el-card class="dashboard-card" shadow="hover"><template #header>预算构成分布</template>
                <div ref="recPieChart" class="chart-box-350"></div>
              </el-card>
            </el-col>
          </el-row>

          <!-- 建议明细表 -->
          <el-card shadow="hover" class="mt-md">
            <template #header>
              <div class="flex-between">
                <span><el-icon class="icon-mid"><List /></el-icon> 科目预算建议明细</span>
                <el-button v-if="canCreateBudget" v-permission="'finance:budgets:create'" type="success" size="small" @click="createBudgetFromAI" :loading="loading.createBudget" :disabled="!selectedRecs.length || loading.recommendation || recommendedYear !== recYear">
                  <el-icon><Promotion /></el-icon> 一键生成预算 ({{ selectedRecs.length }}项)
                </el-button>
              </div>
            </template>
            <el-table :data="recommendation.recommendations" border stripe max-height="400" class="journal-table w-full" @selection-change="(rows) => selectedRecs = rows" ref="recTableRef">
              <el-table-column type="selection" width="50" />
              <el-table-column prop="accountCode" label="科目代码" width="100" />
              <el-table-column prop="accountName" label="科目名称" min-width="130" />
              <el-table-column label="建议预算" width="130">
                <template #default="{ row }"><strong class="text-blue">{{ formatMoney(row.recommendedBudget) }}</strong></template>
              </el-table-column>
              <el-table-column label="历史均值" width="120">
                <template #default="{ row }">{{ formatMoney(row.historicalAvg) }}</template>
              </el-table-column>
              <el-table-column label="增长率" width="100">
                <template #default="{ row }">
                  <span v-if="toNumberOrNull(row.growthRate) !== null" :class="row.growthRate > 0 ? 'text-red' : 'text-green'">
                    {{ row.growthRate > 0 ? '↑' : '↓' }}{{ Math.abs(row.growthRate) }}%
                  </span>
                  <span v-else class="text-muted">不适用</span>
                </template>
              </el-table-column>
              <el-table-column label="置信度" width="80">
                <template #default="{ row }">
                  <el-tag :type="row.confidence === '高' ? 'success' : row.confidence === '中' ? 'warning' : 'info'" size="small" effect="dark">{{ row.confidence }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="reasoning" label="AI 分析理由" min-width="220" show-overflow-tooltip />
            </el-table>
          </el-card>

          <!-- 风险提示 & 优化建议 -->
          <el-row :gutter="20" class="mt-md" v-if="recommendation.riskWarnings?.length || recommendation.optimizationTips?.length">
            <el-col :span="12" v-if="recommendation.riskWarnings?.length">
              <el-card shadow="hover" class="tip-card risk dashboard-card"><template #header><span><el-icon class="icon-mid-warning"><Warning /></el-icon> 风险提示</span></template>
                <ul class="tip-list"><li v-for="(w, i) in recommendation.riskWarnings" :key="i">{{ w }}</li></ul>
              </el-card>
            </el-col>
            <el-col :span="12" v-if="recommendation.optimizationTips?.length">
              <el-card shadow="hover" class="tip-card success dashboard-card"><template #header><span><el-icon class="icon-mid-primary"><InfoFilled /></el-icon> 优化建议</span></template>
                <ul class="tip-list"><li v-for="(t, i) in recommendation.optimizationTips" :key="i">{{ t }}</li></ul>
              </el-card>
            </el-col>
          </el-row>
        </div>
        <EmptyState v-else-if="!loading.recommendation && !recommendation" description="请选择年度并点击生成建议" />
      </el-tab-pane>

      <!-- ==================== 异常检测 ==================== -->
      <el-tab-pane label="异常检测" name="anomalies">
        <div class="tab-header">
          <el-form :inline="true" class="search-form" >
            <el-form-item label="选择预算">
              <el-select v-model="anomalyBudgetId" placeholder="请选择预算">
                <el-option v-for="b in budgetList" :key="b.id" :label="b.budgetName" :value="b.id" />
              </el-select>
            </el-form-item>
            <el-form-item>
              <el-button type="warning" @click="fetchAnomalies" :loading="loading.anomalies" :disabled="!anomalyBudgetId">
                <el-icon><Warning /></el-icon> AI 异常检测
              </el-button>
            </el-form-item>
          </el-form>
          <UsageBadge :usage="anomalies?.usage" />
        </div>

        <AiThinking v-if="loading.anomalies" text="AI正在扫描预算数据，识别异常模式" @cancel="cancelAnalysis('anomalies')" />

        <el-alert v-if="anomalies?.aiSummary && !loading.anomalies" title="异常检测暂无数据" type="info"
          :description="anomalies.aiSummary" show-icon :closable="false" />
        <div v-if="anomalies && !loading.anomalies && !anomalies.aiSummary">
          <el-row :gutter="20" class="summary-row">
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-blue">
                <div class="stat-label">平均执行率</div>
                <div class="stat-value">{{ anomalies.statistics?.meanExecutionRate || 0 }}%</div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-red">
                <div class="stat-label">风险评分</div>
                <div class="stat-value">{{ anomalies.riskScore || 0 }}<small>/100</small></div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-orange">
                <div class="stat-label">发现异常</div>
                <div class="stat-value">{{ anomalies.summary?.total || 0 }} <small>项</small></div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-purple">
                <div class="stat-label">严重问题</div>
                <div class="stat-value text-red">{{ anomalies.summary?.critical || 0 }} <small>项</small></div>
              </el-card>
            </el-col>
          </el-row>

          <el-alert v-if="anomalies.overallAssessment" title="AI 整体评估" type="warning"
            :description="anomalies.overallAssessment" show-icon :closable="false" class="ai-alert" />

          <!-- 散点图 -->
          <el-card shadow="hover" class="mt-md"><template #header>执行率 vs 预算金额 散点分析</template>
            <div ref="anomalyScatterChart" class="chart-box-350"></div>
          </el-card>

          <!-- 异常列表 -->
          <el-card shadow="hover" class="mt-md"><template #header>异常清单</template>
            <el-table :data="anomalies.anomalies" border stripe max-height="400" class="journal-table w-full">
              <el-table-column type="selection" width="45" fixed="left" />
              <el-table-column label="严重度" width="80">
                <template #default="{ row }">
                  <el-tag :type="row.severity === '严重' ? 'danger' : row.severity === '警告' ? 'warning' : 'info'" effect="dark" size="small">{{ row.severity }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="accountCode" label="科目" width="90" />
              <el-table-column prop="accountName" label="名称" width="130" />
              <el-table-column prop="department" label="部门" width="80" />
              <el-table-column label="预算/已用" width="160">
                <template #default="{ row }">
                  <div>预算: {{ formatMoney(row.budgetAmount) }}</div>
                  <div>已用: {{ formatMoney(row.usedAmount) }}</div>
                </template>
              </el-table-column>
              <el-table-column label="执行率" width="85">
                <template #default="{ row }">
                  <span
                    class="font-weight-700"
                    :class="row.executionRate > 100 ? 'text-danger' : row.executionRate < 20 ? 'text-warning' : 'text-success'"
                  >{{ row.executionRate }}%</span>
                </template>
              </el-table-column>
              <el-table-column prop="type" label="类型" width="80">
                <template #default="{ row }"><el-tag size="small" :type="row.type === '超支' ? 'danger' : 'warning'">{{ row.type }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="diagnosis" label="AI 诊断" min-width="170" show-overflow-tooltip />
              <el-table-column prop="suggestion" label="AI 建议" min-width="170" show-overflow-tooltip />
            </el-table>
          </el-card>

          <el-card v-if="anomalies.managementAdvice?.length" shadow="hover" class="mt-md tip-card info">
            <template #header><span><el-icon class="icon-mid"><Memo /></el-icon> 管理层建议</span></template>
            <ul class="tip-list"><li v-for="(a, i) in anomalies.managementAdvice" :key="i">{{ a }}</li></ul>
          </el-card>
        </div>
        <EmptyState v-else-if="!loading.anomalies && !anomalies" description="请选择预算并点击 AI 异常检测" />
      </el-tab-pane>

      <!-- ==================== 优化建议 ==================== -->
      <el-tab-pane label="优化建议" name="optimization">
        <div class="tab-header">
          <el-form :inline="true" class="search-form" >
            <el-form-item label="选择预算">
              <el-select v-model="optBudgetId" placeholder="请选择预算">
                <el-option v-for="b in budgetList" :key="b.id" :label="b.budgetName" :value="b.id" />
              </el-select>
            </el-form-item>
            <el-form-item>
              <el-button type="success" @click="fetchOptimization" :loading="loading.optimization" :disabled="!optBudgetId">
                <el-icon><Promotion /></el-icon> AI 优化分析
              </el-button>
            </el-form-item>
          </el-form>
          <UsageBadge :usage="optimization?.usage" />
        </div>

        <AiThinking v-if="loading.optimization" text="AI正在评估预算健康度并制定调配方案" @cancel="cancelAnalysis('optimization')" />

        <el-alert v-if="optimization?.aiAnalysis && !loading.optimization" title="优化分析暂无数据" type="info"
          :description="optimization.aiAnalysis" show-icon :closable="false" />
        <div v-if="optimization && !loading.optimization && !optimization.aiAnalysis">
          <el-row :gutter="20" class="summary-row">
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card health-card">
                <div ref="healthGaugeChart" class="chart-box-140"></div>
                <div class="health-title">预算健康度</div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-green">
                <div class="stat-label">可调配资金</div>
                <div class="stat-value">{{ formatMoney(optimization.transferableAmount) }}</div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-red">
                <div class="stat-label">资金缺口</div>
                <div class="stat-value">{{ formatMoney(optimization.shortfallAmount) }}</div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover" class="stat-card gradient-blue">
                <div class="stat-label">整体执行率</div>
                <div class="stat-value">{{ optimization.summary?.overallRate || 0 }}%</div>
                <div class="ai-model-tag"><el-icon class="icon-mid-sm"><Cpu /></el-icon> {{ optimization.aiModel }}</div>
              </el-card>
            </el-col>
          </el-row>

          <el-alert v-if="optimization.overallAnalysis" title="AI 整体诊断" type="success"
            :description="optimization.overallAnalysis" show-icon :closable="false" class="ai-alert" />

          <!-- 桑基图 -->
          <el-card v-if="optimization.sankeyData" shadow="hover" class="mt-md">
            <template #header>资金调配流向图</template>
            <div ref="sankeyChart" class="chart-box-350"></div>
          </el-card>

          <!-- 资金调配方案 -->
          <el-card shadow="hover" class="mt-md"><template #header>
            <div class="flex-between"><span>资金调配方案</span><el-button size="small" @click="goToOptimizationBudget">查看预算明细</el-button></div>
          </template>
            <el-table :data="optimization.adjustments" border stripe max-height="350" class="journal-table w-full">
              <el-table-column label="优先级" width="70">
                <template #default="{ row }"><el-tag :type="row.priority === '高' ? 'danger' : row.priority === '中' ? 'warning' : 'info'" size="small">{{ row.priority }}</el-tag></template>
              </el-table-column>
              <el-table-column label="方向" width="70">
                <template #default="{ row }"><el-tag :type="row.direction === '调入' ? 'success' : 'warning'" effect="dark" size="small">{{ row.direction }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="accountCode" label="科目" width="90" />
              <el-table-column prop="accountName" label="名称" width="130" />
              <el-table-column prop="department" label="部门" width="80" />
              <el-table-column label="当前预算" width="110">
                <template #default="{ row }">{{ formatMoney(row.currentBudget) }}</template>
              </el-table-column>
              <el-table-column label="执行率" width="80">
                <template #default="{ row }">{{ row.executionRate?.toFixed?.(1) || row.executionRate }}%</template>
              </el-table-column>
              <el-table-column label="建议调配" width="120">
                <template #default="{ row }">
                  <strong :class="row.suggestedAmount > 0 ? 'text-green' : 'text-red'">
                    {{ formatSignedMoney(row.suggestedAmount) }}
                  </strong>
                </template>
              </el-table-column>
              <el-table-column prop="reason" label="AI 理由" min-width="200" show-overflow-tooltip />
            </el-table>
          </el-card>

          <!-- 战略建议 -->
          <el-row :gutter="16" class="mt-md" v-if="optimization.strategicSuggestions?.length">
            <el-col :span="8" v-for="(s, i) in optimization.strategicSuggestions" :key="i">
              <el-card shadow="hover" class="suggestion-card dashboard-card">
                <div class="suggestion-header">
                  <span class="suggestion-title">{{ s.title }}</span>
                  <el-tag :type="s.impact === '高' ? 'danger' : s.impact === '中' ? 'warning' : 'info'" size="small">{{ s.impact }}影响</el-tag>
                </div>
                <p class="suggestion-content">{{ s.content }}</p>
              </el-card>
            </el-col>
          </el-row>
        </div>
        <EmptyState v-else-if="!loading.optimization && !optimization" description="请选择预算并点击 AI 优化分析" />
      </el-tab-pane>

      <!-- ==================== 年度对比 ==================== -->
      <el-tab-pane label="年度对比" name="comparison">
        <div class="tab-header">
          <el-form :inline="true" class="search-form" >
            <el-form-item label="对比年度">
              <el-date-picker v-model="cmpYear1" type="year" placeholder="第一年" value-format="YYYY" />
              <span class="vs-sep">vs</span>
              <el-date-picker v-model="cmpYear2" type="year" placeholder="第二年" value-format="YYYY" />
            </el-form-item>
            <el-form-item>
              <el-button type="primary" @click="fetchComparison" :loading="loading.comparison" :disabled="!cmpYear1 || !cmpYear2">
                <el-icon><TrendCharts /></el-icon> AI 对比分析
              </el-button>
            </el-form-item>
          </el-form>
          <UsageBadge :usage="comparison?.usage" />
        </div>

        <AiThinking v-if="loading.comparison" text="AI正在对比两个年度的预算执行数据" @cancel="cancelAnalysis('comparison')" />

        <div v-if="comparison && !loading.comparison">
          <el-row :gutter="20" class="summary-row">
            <el-col :span="6"><el-card shadow="hover" class="stat-card gradient-blue">
              <div class="stat-label">{{ cmpYear1 }}年总预算</div>
              <div class="stat-value-sm">{{ formatMoney(comparison.summary?.year1TotalBudget) }}</div>
            </el-card></el-col>
            <el-col :span="6"><el-card shadow="hover" class="stat-card gradient-purple">
              <div class="stat-label">{{ cmpYear2 }}年总预算</div>
              <div class="stat-value-sm">{{ formatMoney(comparison.summary?.year2TotalBudget) }}</div>
            </el-card></el-col>
            <el-col :span="6"><el-card shadow="hover" class="stat-card gradient-green">
              <div class="stat-label">对比科目数</div>
              <div class="stat-value">{{ comparison.summary?.totalAccounts || 0 }} <small>个</small></div>
            </el-card></el-col>
            <el-col :span="6"><el-card shadow="hover" class="stat-card gradient-orange">
              <div class="stat-label">关键变化</div>
              <div class="stat-value">{{ comparison.keyChanges?.length || 0 }} <small>项</small></div>
            </el-card></el-col>
          </el-row>

          <el-alert v-if="comparison.comparisonScope?.description" title="年度比较口径" type="info"
            :description="comparison.comparisonScope.description" :closable="false" />
          <el-alert v-if="comparison.overallComparison" title="AI 对比分析" type="info"
            :description="comparison.overallComparison" show-icon :closable="false" class="ai-alert" />

          <el-card shadow="hover" class="mt-md"><template #header>年度预算对比图</template>
            <div ref="comparisonBarChart" class="chart-box-380"></div>
          </el-card>

          <el-row :gutter="20" class="mt-md">
            <el-col :span="12" v-if="comparison.keyChanges?.length">
              <el-card shadow="hover" class="tip-card info dashboard-card"><template #header><span><el-icon class="icon-mid"><Refresh /></el-icon> 关键变化</span></template>
                <div v-for="(c, i) in comparison.keyChanges" :key="i" class="change-item">
                  <el-tag size="small" :type="c.changeType === '大幅增长' ? 'danger' : c.changeType === '大幅下降' ? 'success' : 'info'">{{ c.changeType }}</el-tag>
                  <strong>{{ c.accountName }}</strong>: {{ c.description }}
                </div>
              </el-card>
            </el-col>
            <el-col :span="12">
              <el-card shadow="hover" class="tip-card success dashboard-card" v-if="comparison.trendInsights?.length">
                <template #header><span><el-icon class="icon-mid"><TrendCharts /></el-icon> 趋势洞察</span></template>
                <ul class="tip-list"><li v-for="(t, i) in comparison.trendInsights" :key="i">{{ t }}</li></ul>
              </el-card>
              <el-card shadow="hover" class="tip-card risk mt-md dashboard-card" v-if="comparison.recommendations?.length">
                <template #header><span><el-icon class="icon-mid-primary"><InfoFilled /></el-icon> 改进建议</span></template>
                <ul class="tip-list"><li v-for="(r, i) in comparison.recommendations" :key="i">{{ r }}</li></ul>
              </el-card>
            </el-col>
          </el-row>
        </div>
        <EmptyState v-else-if="!loading.comparison" description="请选择两个年度并点击对比分析" />
      </el-tab-pane>

      <!-- ==================== 综合报告 ==================== -->
      <el-tab-pane label="综合报告" name="report">
        <div class="tab-header">
          <el-form :inline="true" class="search-form" >
            <el-form-item label="选择预算">
              <el-select v-model="reportBudgetId" placeholder="请选择预算">
                <el-option v-for="b in budgetList" :key="b.id" :label="b.budgetName" :value="b.id" />
              </el-select>
            </el-form-item>
            <el-form-item>
              <el-button type="danger" @click="fetchReport" :loading="loading.report" :disabled="!reportBudgetId">
                <el-icon><Document /></el-icon> 一键生成综合报告
              </el-button>
            </el-form-item>
          </el-form>
          <UsageBadge :usage="report?.usage" />
        </div>

        <AiThinking v-if="loading.report" text="AI正在全面分析预算数据并生成综合报告" @cancel="cancelAnalysis('report')" />

        <el-alert v-if="report?.report?.summary && !loading.report" title="综合报告暂无数据" type="info"
          :description="report.report.summary" show-icon :closable="false" />
        <div v-if="report && !loading.report && !report.report?.summary" class="report-container">
          <!-- 管理层摘要 -->
          <el-card shadow="hover" class="report-section">
            <template #header><span class="report-header"><el-icon class="icon-mid"><Stamp /></el-icon> 管理层摘要</span>
              <el-tag :type="report.report?.healthLevel === '健康' || report.report?.healthLevel === '良好' ? 'success' : report.report?.healthLevel === '一般' ? 'warning' : 'danger'" effect="dark">
                健康度 {{ report.report?.healthScore }}/100 · {{ report.report?.healthLevel }}
              </el-tag>
            </template>
            <p class="report-text">{{ report.report?.executiveSummary }}</p>
          </el-card>

          <!-- 分析章节 -->
          <el-card v-for="(sec, i) in report.report?.sections" :key="i" shadow="hover" class="report-section">
            <template #header><span class="report-header"><el-icon class="icon-mid"><Document /></el-icon> {{ sec.title }}</span></template>
            <p class="report-text">{{ sec.content }}</p>
            <div v-if="sec.keyMetrics?.length" class="metrics-row">
              <div v-for="(m, j) in sec.keyMetrics" :key="j" class="metric-item">
                <span class="metric-label">{{ m.label }}</span>
                <span class="metric-value" :class="m.status === '危险' ? 'text-red' : m.status === '警告' ? 'text-orange' : 'text-green'">{{ m.value }}</span>
              </div>
            </div>
          </el-card>

          <!-- 异常清单 -->
          <el-card v-if="report.report?.anomalies?.length" shadow="hover" class="report-section">
            <template #header><span class="report-header"><el-icon class="icon-mid-danger"><Warning /></el-icon> 异常项清单</span></template>
            <el-table :data="report.report.anomalies" border stripe size="small" class="journal-table w-full">
              <el-table-column prop="account" label="科目" min-width="120" />
              <el-table-column label="严重度" width="80">
                <template #default="{ row }"><el-tag :type="row.severity === '严重' ? 'danger' : row.severity === '警告' ? 'warning' : 'info'" size="small" effect="dark">{{ row.severity }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="issue" label="问题" min-width="200" />
              <el-table-column prop="action" label="建议行动" min-width="200" />
            </el-table>
          </el-card>

          <!-- 行动计划 -->
          <el-card v-if="report.report?.actionPlan?.length" shadow="hover" class="report-section">
            <template #header><span class="report-header"><el-icon class="icon-mid"><List /></el-icon> 行动计划</span></template>
            <el-table :data="report.report.actionPlan" border stripe size="small" class="journal-table w-full">
              <el-table-column label="优先级" width="80">
                <template #default="{ row }"><el-tag :type="row.priority === '紧急' ? 'danger' : row.priority === '重要' ? 'warning' : 'info'" size="small" effect="dark">{{ row.priority }}</el-tag></template>
              </el-table-column>
              <el-table-column prop="action" label="行动" min-width="200" />
              <el-table-column prop="expectedEffect" label="预期效果" min-width="180" />
              <el-table-column prop="timeline" label="时间节点" width="120" />
            </el-table>
          </el-card>

          <!-- 未来展望 -->
          <el-card v-if="report.report?.outlook" shadow="hover" class="report-section">
            <template #header><span class="report-header"><el-icon class="icon-mid"><View /></el-icon> 未来展望</span></template>
            <p class="report-text">{{ report.report.outlook }}</p>
          </el-card>
        </div>
        <EmptyState v-else-if="!loading.report && !report" description="请选择预算并点击一键生成综合报告" />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, watch, onMounted, onDeactivated, onBeforeUnmount, nextTick, h } from 'vue'
import { useRouter } from 'vue-router'
import { financeApi } from '@/api/finance'
import { loadBudgetOptions } from '@/utils/budgetOptions'
import { useAuthStore } from '@/stores/auth'
import { canViewMaterialPrices, canMaintainMaterialPrices } from '@/utils/priceVisibility'
import { API_CONFIG } from '@/config/app'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import {
  MagicStick,
  Cpu,
  InfoFilled,
  Warning,
  Promotion,
  TrendCharts,
  Document,
  List,
  Memo,
  Stamp,
  View,
  Refresh
} from '@element-plus/icons-vue'
import { loadEcharts } from '@/utils/lazyCharts'
import { alphaColor, getCssTokenValue } from '@/utils/designTokens'

const router = useRouter()
const auth = useAuthStore()
const hasPermission = code => auth.hasPermission(code)
const canAnalyze = computed(() => canViewMaterialPrices(hasPermission) || hasPermission('inventory:value:view'))
const canCreateBudget = computed(() => canAnalyze.value && hasPermission('finance:budgets:create') && canMaintainMaterialPrices(hasPermission))

// ==================== 小组件 ====================
const AiThinking = (props) => {
  return h('div', { class: 'ai-thinking' }, [
    // 旋转雷达环
    h('div', { class: 'ai-radar-wrap' }, [
      h('div', { class: 'ai-radar-ring' }),
      h('div', { class: 'ai-radar-ring ai-radar-ring-2' }),
      h('div', { class: 'ai-radar-sweep' }),
      h('div', { class: 'ai-radar-core' }, [
        h('div', { class: 'ai-radar-icon' }, [
          h('svg', { viewBox: '0 0 24 24', width: '28', height: '28', fill: 'none', stroke: 'var(--color-primary)', 'stroke-width': '1.5', 'stroke-linecap': 'round' }, [
            h('path', { d: 'M12 2a4 4 0 0 1 4 4c0 1.5-.8 2.8-2 3.5V11h2a3 3 0 0 1 3 3v1' }),
            h('path', { d: 'M8 6a4 4 0 0 1 4-4' }),
            h('path', { d: 'M5 14a3 3 0 0 1 3-3h2V9.5A4 4 0 0 1 8 6' }),
            h('path', { d: 'M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3' }),
            h('circle', { cx: '9', cy: '17', r: '1', fill: 'var(--color-primary)', stroke: 'none' }),
            h('circle', { cx: '15', cy: '17', r: '1', fill: 'var(--color-primary)', stroke: 'none' }),
          ]),
        ]),
      ]),
    ]),
    // 文字区域
    h('div', { class: 'ai-thinking-info' }, [
      h('div', { class: 'ai-thinking-title' }, props.text || 'AI 正在分析中...'),
      h('div', { class: 'ai-thinking-sub' }, '正在调用已配置的统一 AI 大模型服务，请稍候...'),
      // 进度条
      h('div', { class: 'ai-progress-bar' }, [
        h('div', { class: 'ai-progress-fill' }),
      ]),
      h('button', { type: 'button', class: 'ai-cancel', onClick: props.onCancel }, '取消分析'),
    ]),
  ])
}
AiThinking.props = ['text', 'onCancel']

const UsageBadge = (props) => {
  if (!props.usage) return null
  return h('div', { class: 'usage-badge' }, [
    h('span', null, `Token: ${props.usage.totalTokens || 0}`),
    h('span', null, `(推理:${props.usage.reasoningTokens || 0})`),
  ])
}
UsageBadge.props = ['usage']

// ==================== 状态 ====================
const activeTab = ref('recommendation')
const AI_TIMEOUT = { timeout: API_CONFIG.longTimeoutMs }
const loading = ref({ recommendation: false, anomalies: false, optimization: false, comparison: false, report: false, createBudget: false })
const budgetList = ref([])
const budgetOptionsLoading = ref(false)
const budgetOptionsError = ref(false)
let budgetOptionsVersion = 0
const usageStats = ref({ callCount: 0, totalTokens: 0 })
const selectedRecs = ref([])
const recTableRef = ref(null)

// 各功能数据
const recYear = ref(String(new Date().getFullYear() + 1))
const recommendation = ref(null)
const recommendedYear = ref(null)
let recommendationVersion = 0
const anomalyBudgetId = ref('')
const anomalies = ref(null)
const optBudgetId = ref('')
const optimization = ref(null)
const optimizationBudgetId = ref(null)
const cmpYear1 = ref(String(new Date().getFullYear() - 1))
const cmpYear2 = ref(String(new Date().getFullYear()))
const comparison = ref(null)
const reportBudgetId = ref('')
const report = ref(null)
const analysisVersions = { anomalies: 0, optimization: 0, comparison: 0, report: 0 }
const analysisControllers = new Map()
const abortAnalysisRequest = key => {
  analysisControllers.get(key)?.abort()
  analysisControllers.delete(key)
}
const beginAnalysisRequest = key => {
  abortAnalysisRequest(key)
  const controller = new AbortController()
  analysisControllers.set(key, controller)
  return controller
}
const releaseAnalysisRequest = (key, controller) => {
  if (analysisControllers.get(key) === controller) analysisControllers.delete(key)
}
const cancelAnalysis = key => {
  abortAnalysisRequest(key)
  if (key === 'recommendation') recommendationVersion++
  else analysisVersions[key]++
  loading.value[key] = false
}
const cancelAllAnalysis = () => {
  for (const key of ['recommendation', ...Object.keys(analysisVersions)]) cancelAnalysis(key)
}
watch(recYear, () => {
  abortAnalysisRequest('recommendation')
  recommendationVersion += 1
  loading.value.recommendation = false
  recommendation.value = null
  recommendedYear.value = null
  selectedRecs.value = []
})
for (const [key, source, result] of [
  ['anomalies', anomalyBudgetId, anomalies], ['optimization', optBudgetId, optimization],
  ['comparison', () => [cmpYear1.value, cmpYear2.value], comparison], ['report', reportBudgetId, report],
]) {
  watch(source, () => { abortAnalysisRequest(key); analysisVersions[key] += 1; result.value = null; loading.value[key] = false })
}
watch(canAnalyze, allowed => {
  if (allowed) return
  cancelAllAnalysis()
  recommendationVersion++
  recommendation.value = anomalies.value = optimization.value = comparison.value = report.value = null
  recommendedYear.value = null
  selectedRecs.value = []
  for (const key of Object.keys(analysisVersions)) analysisVersions[key]++
  for (const key of Object.keys(loading.value)) loading.value[key] = false
}, { flush: 'sync' })

// 图表引用
const recBarChart = ref(null)
const recPieChart = ref(null)
const anomalyScatterChart = ref(null)
const healthGaugeChart = ref(null)
const sankeyChart = ref(null)
const comparisonBarChart = ref(null)

// ==================== 工具函数 ====================
const isBlankAmount = (val) => val === null || val === undefined || val === ''
const toNumberOrNull = (val) => {
  if (isBlankAmount(val)) return null
  const number = Number(val)
  return Number.isFinite(number) ? number : null
}
const formatNum = (val) => {
  const number = toNumberOrNull(val)
  return number === null ? '-' : number.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
const formatMoney = (val) => {
  const text = formatNum(val)
  return text === '-' ? text : `¥${text}`
}
const formatSignedMoney = (val) => {
  const number = toNumberOrNull(val)
  if (number === null) return '-'
  return `${number > 0 ? '+' : ''}${formatMoney(number)}`
}
const formatTokens = (n) => n >= 10000 ? (n / 10000).toFixed(1) + '万' : n

const fetchUsageStats = async () => {
  try {
    const res = await financeApi.budgets.getAiUsageStats()
    usageStats.value = res.data || { callCount: 0, totalTokens: 0 }
  } catch { /* 静默 */ }
}

// ==================== 图表渲染 ====================
let loadedEcharts = null
let disposed = false
const ensureEcharts = async () => {
  if (!loadedEcharts) {
    loadedEcharts = await loadEcharts()
  }
  return loadedEcharts
}

const initChart = async (el) => {
  if (!el || disposed) return null
  const echarts = await ensureEcharts()
  if (!el || disposed || !echarts) return null
  const existing = echarts.getInstanceByDom(el)
  if (existing) existing.dispose()
  return echarts.init(el)
}

const renderRecCharts = () => {
  const recs = recommendation.value?.recommendations || []
  if (!recs.length) return

  nextTick(async () => {
    // 柱状图
    const bar = await initChart(recBarChart.value)
    if (bar && !disposed) {
      bar.setOption({
        tooltip: { trigger: 'axis' },
        legend: { data: ['建议预算', '历史均值'] },
        grid: { left: 80, right: 20, bottom: 80 },
        xAxis: { type: 'category', data: recs.map(r => r.accountName), axisLabel: { rotate: 30, fontSize: 11 } },
        yAxis: { type: 'value', axisLabel: { formatter: v => '¥' + (v >= 10000 ? (v/10000).toFixed(0) + '万' : v) } },
        series: [
          { name: '建议预算', type: 'bar', data: recs.map(r => r.recommendedBudget), itemStyle: { color: getCssTokenValue('primary'), borderRadius: [4,4,0,0] } },
          { name: '历史均值', type: 'bar', data: recs.map(r => r.historicalAvg || 0), itemStyle: { color: getCssTokenValue('warning'), borderRadius: [4,4,0,0] } },
        ],
      })
    }
    // 饼图
    const pie = await initChart(recPieChart.value)
    if (pie && !disposed) {
      pie.setOption({
        tooltip: { trigger: 'item', formatter: '{b}: ¥{c} ({d}%)' },
        series: [{
          type: 'pie', radius: ['35%', '65%'], center: ['50%', '50%'],
          label: { formatter: '{b}\n{d}%', fontSize: 11 },
          data: recs.map(r => ({ name: r.accountName, value: r.recommendedBudget })),
          emphasis: { itemStyle: { shadowBlur: 10, shadowColor: alphaColor('textPrimary', 0.3) } },
        }],
      })
    }
  })
}

const renderAnomalyChart = () => {
  const scatter = anomalies.value?.scatterData || []
  if (!scatter.length) return
  nextTick(async () => {
    const chart = await initChart(anomalyScatterChart.value)
    if (!chart || disposed) return
    chart.setOption({
      tooltip: { formatter: p => `${p.data[3]}<br>预算: ${formatMoney(p.data[0])}<br>执行率: ${p.data[1]}%<br>部门: ${p.data[2]}` },
      xAxis: { name: '预算金额', type: 'value', axisLabel: { formatter: v => '¥' + (v >= 10000 ? (v/10000).toFixed(0)+'万' : v) } },
      yAxis: { name: '执行率(%)', type: 'value' },
      visualMap: { min: 0, max: 150, dimension: 1, inRange: { color: [getCssTokenValue('success'), getCssTokenValue('warning'), getCssTokenValue('danger')] }, show: false },
      series: [{ type: 'scatter', symbolSize: 14, data: scatter.map(d => [d.budget, d.rate, d.department, d.name]) }],
    })
  })
}

const renderHealthGauge = () => {
  if (!optimization.value) return
  nextTick(async () => {
    const chart = await initChart(healthGaugeChart.value)
    if (!chart || disposed) return
    const score = optimization.value.healthScore || 0
    chart.setOption({
      series: [{
        type: 'gauge', radius: '90%', startAngle: 200, endAngle: -20,
        min: 0, max: 100,
        axisLine: { lineStyle: { width: 15, color: [[0.3, getCssTokenValue('danger')], [0.5, getCssTokenValue('warning')], [0.7, getCssTokenValue('primary')], [1, getCssTokenValue('success')]] } },
        axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
        pointer: { width: 4, length: '60%' },
        detail: { formatter: `${score}\n${optimization.value.healthLevel}`, fontSize: 16, offsetCenter: [0, '60%'], color: 'auto' },
        data: [{ value: score }],
      }],
    })
  })
}

const renderSankeyChart = () => {
  const sk = optimization.value?.sankeyData
  if (!sk) return
  nextTick(async () => {
    const chart = await initChart(sankeyChart.value)
    if (!chart || disposed) return
    chart.setOption({
      tooltip: { trigger: 'item', formatter: p => p.dataType === 'edge' ? `${p.data.source} → ${p.data.target}: ${formatMoney(p.data.value)}` : p.name },
      series: [{
        type: 'sankey', layout: 'none', emphasis: { focus: 'adjacency' },
        nodeAlign: 'left', orient: 'horizontal',
        data: sk.nodes, links: sk.links,
        lineStyle: { color: 'gradient', curveness: 0.5 },
        label: { fontSize: 12 },
      }],
    })
  })
}

const renderComparisonChart = () => {
  const data = comparison.value?.comparisonData || []
  if (!data.length) return
  nextTick(async () => {
    const chart = await initChart(comparisonBarChart.value)
    if (!chart || disposed) return
    chart.setOption({
      tooltip: { trigger: 'axis' },
      legend: { data: [`${cmpYear1.value}预算`, `${cmpYear1.value}实际`, `${cmpYear2.value}预算`, `${cmpYear2.value}实际`] },
      grid: { left: 80, right: 20, bottom: 80 },
      xAxis: { type: 'category', data: data.map(d => d.name), axisLabel: { rotate: 30, fontSize: 11 } },
      yAxis: { type: 'value', axisLabel: { formatter: v => '¥' + (v >= 10000 ? (v/10000).toFixed(0)+'万' : v) } },
      series: [
        { name: `${cmpYear1.value}预算`, type: 'bar', data: data.map(d => d.y1Budget || 0), itemStyle: { color: getCssTokenValue('primary') } },
        { name: `${cmpYear1.value}实际`, type: 'bar', data: data.map(d => d.y1Used || 0), itemStyle: { color: getCssTokenValue('border') } },
        { name: `${cmpYear2.value}预算`, type: 'bar', data: data.map(d => d.y2Budget || 0), itemStyle: { color: getCssTokenValue('success') } },
        { name: `${cmpYear2.value}实际`, type: 'bar', data: data.map(d => d.y2Used || 0), itemStyle: { color: getCssTokenValue('borderLight') } },
      ],
    })
  })
}

// ==================== 数据获取 ====================
const fetchBudgetList = async () => {
  const version = ++budgetOptionsVersion
  budgetOptionsLoading.value = true
  budgetOptionsError.value = false
  budgetList.value = []
  try {
    const rows = await loadBudgetOptions({}, { isCurrent: () => version === budgetOptionsVersion })
    if (version === budgetOptionsVersion && rows) budgetList.value = rows
  } catch (e) {
    if (version !== budgetOptionsVersion) return
    budgetOptionsError.value = true
    console.error('获取预算列表失败:', e)
  } finally { if (version === budgetOptionsVersion) budgetOptionsLoading.value = false }
}

const fetchRecommendation = async () => {
  if (!canAnalyze.value || loading.value.createBudget || loading.value.recommendation || !/^\d{4}$/.test(recYear.value)) return
  const year = recYear.value
  const version = ++recommendationVersion
  const controller = beginAnalysisRequest('recommendation')
  selectedRecs.value = []
  recommendedYear.value = null
  loading.value.recommendation = true; recommendation.value = null
  try {
    const res = await financeApi.budgets.getAiRecommendation({ year }, { ...AI_TIMEOUT, signal: controller.signal })
    if (version !== recommendationVersion || year !== recYear.value) return
    recommendation.value = res.data
    if (res.data?.aiSummary) { ElMessage.warning(res.data.aiSummary); return }
    recommendedYear.value = year
    ElMessage.success(`AI 已生成${res.data?.recommendations?.length || 0}个科目的预算建议`)
    renderRecCharts()
    fetchUsageStats()
  } catch (e) {
    if (version !== recommendationVersion || year !== recYear.value) return
    ElMessage.error('AI 预算建议生成失败: ' + (getApiErrorMessage(e, '未知错误')))
    console.error(e)
  }
  finally { if (version === recommendationVersion) loading.value.recommendation = false; releaseAnalysisRequest('recommendation', controller) }
}

// 一键生成预算到预算管理
const createBudgetFromAI = async () => {
  if (!canCreateBudget.value || loading.value.createBudget || loading.value.recommendation || recommendedYear.value !== recYear.value) return
  if (!selectedRecs.value.length) {
    ElMessage.warning('请先勾选需要纳入预算的科目')
    return
  }
  const year = recYear.value
  const recommendations = selectedRecs.value.map(r => ({
    accountCode: r.accountCode, accountName: r.accountName,
    recommendedBudget: r.recommendedBudget, confidence: r.confidence,
  }))
  loading.value.createBudget = true
  try {
    await ElMessageBox.confirm(
      `将为 ${year} 年创建预算，包含 ${recommendations.length} 个科目，总金额 ${formatMoney(recommendations.reduce((s, r) => s + (parseFloat(r.recommendedBudget) || 0), 0))}`,
      '确认生成预算',
      { type: 'info', confirmButtonText: '生成预算', cancelButtonText: '取消' }
    )
  } catch { loading.value.createBudget = false; return }
  if (!canCreateBudget.value || recommendedYear.value !== year) {
    loading.value.createBudget = false
    return
  }
  try {
    const res = await financeApi.budgets.createFromAi({
      budgetYear: parseInt(year),
      budgetName: `${year}年AI智能预算`,
      recommendations,
    }, AI_TIMEOUT)
    selectedRecs.value = []
    recTableRef.value?.clearSelection()
    ElMessage.success(`预算创建成功！编号: ${res.data.budgetNo}`)
    try {
      await ElMessageBox.confirm('预算已创建为草稿状态，是否立即跳转到预算管理页面？', '创建成功', {
        type: 'success', confirmButtonText: '去查看', cancelButtonText: '留在当前页'
      })
      await router.push('/finance/budget/list')
    } catch { /* 用户选择留在当前页 */ }
  } catch (e) {
    ElMessage.error('预算创建失败: ' + (getApiErrorMessage(e, '未知错误')))
  } finally {
    loading.value.createBudget = false
  }
}

const fetchAnomalies = async () => {
  if (!canAnalyze.value) return
  if (!anomalyBudgetId.value || loading.value.anomalies) return
  const version = ++analysisVersions.anomalies
  const controller = beginAnalysisRequest('anomalies')
  const budgetId = anomalyBudgetId.value
  loading.value.anomalies = true; anomalies.value = null
  try {
    const res = await financeApi.budgets.getAiAnomalies(budgetId, { ...AI_TIMEOUT, signal: controller.signal })
    if (version !== analysisVersions.anomalies || budgetId !== anomalyBudgetId.value) return
    anomalies.value = res.data
    if (res.data?.aiSummary) { ElMessage.warning(res.data.aiSummary); return }
    const count = res.data?.summary?.total || 0
    count > 0 ? ElMessage.warning(`AI 检测到${count}个异常项`) : ElMessage.success('AI 未检测到异常')
    renderAnomalyChart()
    fetchUsageStats()
  } catch (e) { if (version === analysisVersions.anomalies) ElMessage.error('AI 异常检测失败: ' + getApiErrorMessage(e, '未知错误')) }
  finally { if (version === analysisVersions.anomalies) loading.value.anomalies = false; releaseAnalysisRequest('anomalies', controller) }
}

const fetchOptimization = async () => {
  if (!canAnalyze.value) return
  if (!optBudgetId.value || loading.value.optimization) return
  const version = ++analysisVersions.optimization
  const controller = beginAnalysisRequest('optimization')
  const budgetId = optBudgetId.value
  loading.value.optimization = true; optimization.value = null
  optimizationBudgetId.value = null
  try {
    const res = await financeApi.budgets.getAiOptimization(budgetId, { ...AI_TIMEOUT, signal: controller.signal })
    if (version !== analysisVersions.optimization || budgetId !== optBudgetId.value) return
    optimization.value = res.data
    optimizationBudgetId.value = budgetId
    if (res.data?.aiAnalysis) { ElMessage.warning(res.data.aiAnalysis); return }
    ElMessage.success(`AI 评估完成: 健康度 ${res.data?.healthScore || 0}分 (${res.data?.healthLevel || ''})`)
    renderHealthGauge()
    renderSankeyChart()
    fetchUsageStats()
  } catch (e) { if (version === analysisVersions.optimization) ElMessage.error('AI 优化分析失败: ' + getApiErrorMessage(e, '未知错误')) }
  finally { if (version === analysisVersions.optimization) loading.value.optimization = false; releaseAnalysisRequest('optimization', controller) }
}

const goToOptimizationBudget = () => {
  if (!canAnalyze.value || !optimization.value || String(optimizationBudgetId.value) !== String(optBudgetId.value)) return
  const budgetId = Number(optimizationBudgetId.value)
  if (Number.isSafeInteger(budgetId) && budgetId > 0) router.push(`/finance/budget/detail/${budgetId}`)
}

const fetchComparison = async () => {
  if (!canAnalyze.value) return
  if (loading.value.comparison || !/^\d{4}$/.test(cmpYear1.value) || !/^\d{4}$/.test(cmpYear2.value)) return
  const version = ++analysisVersions.comparison
  const controller = beginAnalysisRequest('comparison')
  const year1 = cmpYear1.value, year2 = cmpYear2.value
  loading.value.comparison = true; comparison.value = null
  try {
    const res = await financeApi.budgets.getAiYearComparison({ year1, year2 }, { ...AI_TIMEOUT, signal: controller.signal })
    if (version !== analysisVersions.comparison || year1 !== cmpYear1.value || year2 !== cmpYear2.value) return
    comparison.value = res.data
    if (!res.data?.comparisonData?.length) { ElMessage.warning(res.data?.overallComparison || '没有可比较的已审批年度预算。'); return }
    if (res.data?.fallback) {
      ElMessage.warning('AI分析暂不可用，已根据系统数据生成年度对比。')
      renderComparisonChart()
      return
    }
    ElMessage.success(`AI 已完成${cmpYear1.value}vs${cmpYear2.value}对比分析`)
    renderComparisonChart()
    fetchUsageStats()
  } catch (e) { if (version === analysisVersions.comparison) ElMessage.error('AI 年度对比失败: ' + getApiErrorMessage(e, '未知错误')) }
  finally { if (version === analysisVersions.comparison) loading.value.comparison = false; releaseAnalysisRequest('comparison', controller) }
}

const fetchReport = async () => {
  if (!canAnalyze.value) return
  if (!reportBudgetId.value || loading.value.report) return
  const version = ++analysisVersions.report
  const controller = beginAnalysisRequest('report')
  const budgetId = reportBudgetId.value
  loading.value.report = true; report.value = null
  try {
    const res = await financeApi.budgets.getAiComprehensiveReport(budgetId, { ...AI_TIMEOUT, signal: controller.signal })
    if (version !== analysisVersions.report || budgetId !== reportBudgetId.value) return
    report.value = res.data
    if (res.data?.report?.summary) { ElMessage.warning(res.data.report.summary); return }
    ElMessage.success('AI 综合报告已生成')
    fetchUsageStats()
  } catch (e) { if (version === analysisVersions.report) ElMessage.error('AI 综合报告失败: ' + getApiErrorMessage(e, '未知错误')) }
  finally { if (version === analysisVersions.report) loading.value.report = false; releaseAnalysisRequest('report', controller) }
}

// 统一的 resize 处理函数
const handleResize = () => {
  if (!loadedEcharts) return
  const chartEls = [
    recBarChart.value, recPieChart.value,
    anomalyScatterChart.value, healthGaugeChart.value,
    sankeyChart.value, comparisonBarChart.value
  ]
  chartEls.forEach(el => {
    if (el) {
      const instance = loadedEcharts.getInstanceByDom(el)
      instance?.resize()
    }
  })
}

onMounted(() => {
  fetchBudgetList()
  fetchUsageStats()
  window.addEventListener('resize', handleResize)
})

onDeactivated(cancelAllAnalysis)
onBeforeUnmount(() => {
  disposed = true
  cancelAllAnalysis()
  budgetOptionsVersion += 1
  recommendationVersion += 1
  for (const key of Object.keys(analysisVersions)) analysisVersions[key] += 1
  window.removeEventListener('resize', handleResize)
  if (!loadedEcharts) return
  // 销毁所有 ECharts 实例
  const chartEls = [
    recBarChart.value, recPieChart.value,
    anomalyScatterChart.value, healthGaugeChart.value,
    sankeyChart.value, comparisonBarChart.value
  ]
  chartEls.forEach(el => {
    if (el) {
      const instance = loadedEcharts.getInstanceByDom(el)
      instance?.dispose()
    }
  })
})
</script>

<style scoped>
/* ===== 全局容器（匹配生产看板） ===== */
.budget-ai-container { padding: 20px; }
.ai-cancel { margin-top: 10px; padding: 4px 12px; border: 1px solid var(--color-border); border-radius: 4px; background: transparent; color: var(--color-text-secondary); cursor: pointer; }

/* ===== 页头布局 ===== */
.header-card { margin-bottom: 20px; }
.header-left { display: flex; flex-direction: column; gap: 4px; }
.header-desc { font-size: 12px; color: var(--color-text-secondary); }
.header-right { display: flex; align-items: center; }
.token-stats { display: flex; gap: 8px; }
.token-stats :deep(.el-tag) { font-size: 12px; }
.token-stats strong { margin-left: 2px; }

/* ===== 标签页内容布局（表面与间距由共享主题提供） ===== */
.ai-tabs :deep(.el-tabs__item) {
  transition: background-color 0.3s, border-color 0.3s, color 0.3s, box-shadow 0.3s, opacity 0.3s, transform 0.3s;
}
.tab-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; flex-wrap: wrap; gap: 8px; }

/* ===== 统计卡片 ===== */
.summary-row { margin-bottom: 16px; }
.summary-row :deep(.el-col) { display: flex; }
.stat-card { text-align: center; padding: 16px; transition: border-color .2s ease, background-color .2s ease; width: 100%; box-shadow: 0 2px 12px 0 color-mix(in srgb, var(--ds-black) 5%, transparent); display: flex; flex-direction: column; justify-content: center; min-height: 110px; }
.stat-card:hover { box-shadow: 0 2px 12px 0 color-mix(in srgb, var(--ds-black) 5%, transparent); transform: none; background: var(--color-bg-section); }
.stat-label { font-size: 13px; color: var(--color-text-secondary); margin-bottom: 8px; }
.stat-value { font-size: 24px; font-weight: 700; color: var(--color-text-primary); }
.stat-value small { font-size: 14px; font-weight: 400; color: var(--color-text-secondary); margin-left: 2px; }
.stat-value-sm { font-size: 16px; font-weight: 600; color: var(--color-text-primary); }
.ai-model-tag { font-size: 12px; color: var(--color-text-secondary); margin-top: 4px; }

/* ===== 渐变卡片 ===== */
.gradient-blue { border-top: 3px solid var(--color-primary); }
.gradient-blue .stat-value { color: var(--color-primary); }
.gradient-purple { border-top: 3px solid var(--color-info); }
.gradient-purple .stat-value { color: var(--color-info); }
.gradient-green { border-top: 3px solid var(--color-success); }
.gradient-green .stat-value { color: var(--color-success); }
.gradient-orange { border-top: 3px solid var(--color-warning); }
.gradient-orange .stat-value { color: var(--color-warning); }
.gradient-red { border-top: 3px solid var(--color-danger); }
.gradient-red .stat-value { color: var(--color-danger); }

/* ===== 颜色工具 ===== */
.text-blue { color: var(--color-primary); }
.text-red { color: var(--color-danger); }
.text-green { color: var(--color-success); }
.text-orange { color: var(--color-warning); }

/* ===== AI 提示/诊断 ===== */
.ai-alert { margin-top: 12px; margin-bottom: 4px; border-radius: 8px; }
.ai-alert :deep(.el-alert__description) { font-size: 14px; line-height: 1.8; white-space: pre-wrap; }

/* ===== AI 思考动画（浅色科技风） ===== */
.ai-thinking {
  display: flex; align-items: center; justify-content: center;
  flex-direction: column; padding: 50px 20px;
  border-radius: 16px;
  background: linear-gradient(135deg, var(--ds-blue-bg) 0%, var(--ds-blue-bg) 50%, var(--ds-blue-bg) 100%);
  border: 1px solid var(--color-primary-light-8);
  min-height: 240px;
  gap: 28px;
}

/* 雷达环 */
.ai-radar-wrap {
  position: relative; width: 100px; height: 100px;
  display: flex; align-items: center; justify-content: center;
}
.ai-radar-ring {
  position: absolute; inset: 0;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--color-primary) 15%, transparent);
  animation: radar-spin 6s linear infinite;
}
.ai-radar-ring::before {
  content: ''; position: absolute;
  top: -2px; left: 50%; width: 8px; height: 8px;
  background: var(--color-primary); border-radius: 50%;
  transform: translateX(-50%);
  box-shadow: 0 0 12px color-mix(in srgb, var(--color-primary) 60%, transparent);
}
.ai-radar-ring-2 {
  inset: 10px;
  border-color: color-mix(in srgb, var(--color-primary) 25%, transparent);
  animation-direction: reverse;
  animation-duration: 4s;
}
.ai-radar-ring-2::before {
  background: var(--color-success);
  box-shadow: 0 0 12px color-mix(in srgb, var(--color-success) 60%, transparent);
}
@keyframes radar-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

/* 扫描扇形 */
.ai-radar-sweep {
  position: absolute; inset: 0;
  border-radius: 50%;
  background: conic-gradient(from 0deg, transparent 0deg, color-mix(in srgb, var(--color-primary) 12%, transparent) 60deg, transparent 120deg);
  animation: radar-spin 3s linear infinite;
}

/* 中心核心 */
.ai-radar-core {
  width: 44px; height: 44px; border-radius: 50%;
  background: var(--color-bg-base);
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 16px color-mix(in srgb, var(--color-primary) 20%, transparent);
  z-index: 2;
  animation: core-breathe 2s ease-in-out infinite;
}
.ai-radar-icon { display: flex; align-items: center; justify-content: center; }
@keyframes core-breathe {
  0%, 100% { box-shadow: 0 2px 16px color-mix(in srgb, var(--color-primary) 20%, transparent); }
  50% { box-shadow: 0 2px 24px color-mix(in srgb, var(--color-primary) 40%, transparent), 0 0 40px color-mix(in srgb, var(--color-primary) 10%, transparent); }
}

/* 文字区 */
.ai-thinking-info {
  display: flex; flex-direction: column; align-items: center; gap: 8px;
}
.ai-thinking-title {
  font-size: 16px; font-weight: 600; color: var(--color-text-primary);
  letter-spacing: 0.5px;
}
.ai-thinking-sub {
  font-size: 13px; color: var(--color-text-secondary);
}

/* 进度条 */
.ai-progress-bar {
  width: 200px; height: 3px; border-radius: 3px;
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
  margin-top: 4px; overflow: hidden;
}
.ai-progress-fill {
  width: 40%; height: 100%; border-radius: 3px;
  background: linear-gradient(90deg, var(--color-primary), var(--color-success));
  animation: progress-slide 2s ease-in-out infinite;
}
@keyframes progress-slide {
  0% { width: 20%; margin-left: 0; }
  50% { width: 50%; margin-left: 30%; }
  100% { width: 20%; margin-left: 80%; }
}

/* ===== Token 用量徽章 ===== */
.usage-badge { display: inline-flex; gap: 8px; font-size: 12px; color: var(--color-primary); background: var(--color-primary-light-9); padding: 4px 12px; border-radius: 12px; border: 1px solid var(--color-primary-light-8); }

/* ===== 提示卡片 ===== */
.tip-card { border-radius: 4px !important; }
.tip-card.risk :deep(.el-card__header) { color: var(--color-danger); }
.tip-card.success :deep(.el-card__header) { color: var(--color-success); }
.tip-card.info :deep(.el-card__header) { color: var(--color-primary); }
.tip-list { margin: 0; padding-left: 20px; line-height: 2; color: var(--color-text-regular); font-size: 14px; }
.tip-list li { margin-bottom: 4px; }

/* ===== 健康度卡片 ===== */
.health-card { align-items: center; }
.health-title { text-align: center; margin-top: 4px; color: var(--color-text-secondary); font-size: 13px; }

/* ===== 战略建议卡片（等高） ===== */
.suggestion-card { height: 100%; display: flex; flex-direction: column; }
.suggestion-card :deep(.el-card__body) { flex: 1; display: flex; flex-direction: column; }
.suggestion-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--color-bg-hover); }
.suggestion-title { font-weight: 600; color: var(--color-text-primary); font-size: 15px; }
.suggestion-content { color: var(--color-text-regular); font-size: 13px; line-height: 1.7; margin: 0; flex: 1; }

/* ===== 年度对比 ===== */
.change-item { padding: 8px 0; border-bottom: 1px solid var(--color-border-lighter); display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--color-text-regular); }
.change-item:last-child { border-bottom: none; }

/* ===== 综合报告 ===== */
.report-container { max-width: 1000px; }
.report-section { margin-bottom: 16px; border-radius: 4px; }
.report-section :deep(.el-card__header) { display: flex; justify-content: space-between; align-items: center; }
.report-header { font-size: 16px; font-weight: 600; color: var(--color-text-primary); }
.report-text { font-size: 14px; line-height: 1.9; color: var(--color-text-regular); white-space: pre-wrap; margin: 0; }
.metrics-row { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--color-border-lighter); }
.metric-item { display: flex; flex-direction: column; align-items: center; min-width: 100px; }
.metric-label { font-size: 12px; color: var(--color-text-secondary); }
.metric-value { font-size: 16px; font-weight: 700; }

</style>
