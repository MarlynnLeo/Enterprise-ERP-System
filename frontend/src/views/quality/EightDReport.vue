<template>
  <div class="module-page eight-d-report-container">
    <PageHeader title="8D问题解决报告" subtitle="闭环跟踪质量问题纠正与预防">
      <template #actions>
        <el-button v-permission="'quality:8d:create'" type="primary" @click="handleCreate">
            <el-icon><Plus /></el-icon>新增8D报告
          </el-button>
      </template>
    </PageHeader>

    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statistics.total || 0 }}</div>
        <div class="stat-label">全部报告</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-warning">{{ statistics.inProgressCount || 0 }}</div>
        <div class="stat-label">进行中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ statistics.reviewCount || 0 }}</div>
        <div class="stat-label">待审核</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ statistics.completedCount || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">{{ statistics.criticalCount || 0 }}</div>
        <div class="stat-label">紧急</div>
      </el-card>
    </div>
    <el-card class="data-card journal-card">

      <!-- 搜索栏 -->
      <FinanceQueryCard :model="searchForm" @search="handleSearch" @reset="handleReset">
        <template #basic>
          <el-form-item label="关键词">
            <el-input v-model="searchForm.keyword" placeholder="编号/标题/物料/负责人" clearable @keyup.enter="handleSearch" />
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="searchForm.status" placeholder="状态" clearable>
              <el-option label="草稿" value="draft" />
              <el-option label="进行中" value="in_progress" />
              <el-option label="待审核" value="review" />
              <el-option label="已完成" value="completed" />
              <el-option label="已关闭" value="closed" />
            </el-select>
          </el-form-item>
        </template>
        <template #advanced>
          <el-form-item label="优先级">
            <el-select v-model="searchForm.priority" placeholder="优先级" clearable>
              <el-option label="低" value="low" />
              <el-option label="中" value="medium" />
              <el-option label="高" value="high" />
              <el-option label="紧急" value="critical" />
            </el-select>
          </el-form-item>
          <el-form-item label="时间范围">
            <el-date-picker v-model="dateRange" type="daterange" range-separator="至" start-placeholder="开始" end-placeholder="结束" value-format="YYYY-MM-DD" />
          </el-form-item>
        </template>
      </FinanceQueryCard>
      <!-- 表格 -->
      <BusinessTable ref="detailTableRef" title="8D问题解决报告" :loading="loading" :data="tableData" border v-loading="loading" class="table-row-click w-full mt-md" :batch-actions="batchActions" :batch-loading="submitLoading || detailActionLoading" :batch-refresh="refreshBatchData"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <el-table-column prop="reportNo" label="报告编号" width="140" show-overflow-tooltip />
        <el-table-column prop="title" label="标题" min-width="160" show-overflow-tooltip />
        <el-table-column prop="ncpNo" label="关联NCP" width="120" show-overflow-tooltip />
        <el-table-column prop="materialName" label="物料名称" width="120" show-overflow-tooltip />
        <el-table-column prop="initiatedBy" label="发起人" width="90" show-overflow-tooltip />
        <el-table-column prop="owner" label="主负责人" width="90" show-overflow-tooltip />
        <el-table-column prop="priority" label="优先级" width="80">
          <template #default="{ row }">
            <el-tag :type="getPriorityType(row.priority)" size="small">{{ getPriorityLabel(row.priority) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="currentPhase" label="当前阶段" width="100">
          <template #default="{ row }">
            <el-tag v-if="!['completed', 'closed'].includes(row.currentPhase)" :type="getPhaseType(row.currentPhase)" size="small">{{ getPhaseLabel(row.currentPhase) }}</el-tag>
            <span v-else class="text-muted text-md">-</span>
          </template>
        </el-table-column>
        <el-table-column label="进度" width="130" :sort-by="getProgress">
          <template #default="{ row }">
            <el-progress :percentage="getProgress(row)" :stroke-width="8" :color="getProgressColor(row)" />
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="getStatusType(row.status)">{{ getStatusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="targetCloseDate" label="目标关闭" width="100">
          <template #default="{ row }">
            <span :class="{ 'text-danger': isOverdue(row) }">{{ formatDate(row.targetCloseDate) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建时间" width="100">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <template #actions="{ row }">

            <el-button v-permission="'quality:8d:view'" size="small" @click="_viewLogs(row)">日志</el-button>
            <el-button v-permission="'quality:8d:view'" size="small" @click="_printCustomerReport(row)">打印</el-button>
            <el-button size="small" type="primary" @click="handleEdit(row)" v-if="canEditReport(row)"
              v-permission="'quality:8d:update'">编辑</el-button>
            <!-- 根据当前阶段显示不同的流程按钮 -->
            <el-button v-permission="'quality:8d:update'" size="small" type="warning" @click="handleSubmitReview(row)" v-if="['draft', 'in_progress'].includes(row.status) && ['draft', 'd1_d3'].includes(row.currentPhase)">提交初审</el-button>
            <el-button v-permission="'quality:8d:update'" size="small" type="warning" @click="handleSubmitPhase2(row)" v-if="row.status === 'in_progress' && row.currentPhase === 'd4_d7'">提交结案</el-button>
            <el-button v-permission="'quality:8d:approve'" size="small" type="success" @click="handleReview(row)" v-if="row.status === 'review'">审核</el-button>
            <el-button v-permission="'quality:8d:update'" size="small" type="success" @click="handleComplete(row)" v-if="row.currentPhase === 'd8' && row.status === 'in_progress'">完成</el-button>
            <el-button v-permission="'quality:8d:update'" size="small" type="info" @click="handleClose(row)" v-if="row.status === 'completed'">归档</el-button>
            <el-button v-permission="'quality:8d:delete'" size="small" type="danger" @click="handleDelete(row)" v-if="row.status === 'draft'">删除</el-button>
          </template>
      </BusinessTable>
      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination v-model:current-page="pagination.current" v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS" :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="(val) => { pagination.current = 1; pagination.pageSize = val; fetchData() }" @current-change="fetchData" />
      </div>
    </el-card>
    <!-- 创建/编辑对话框 -->
    <AppDialog
      v-model="formDialogVisible"
      :title="isEdit ? '编辑8D报告' : '创建8D报告'"
      mode="form"
      wide
    >
      <el-alert v-if="formLoadError" :title="formLoadError" type="error" :closable="false" />
      <el-button v-if="formLoadError && editingReportId" @click="handleEdit({ id: editingReportId })">重新加载报告</el-button>
      <el-alert v-for="(warning, index) in aiWarnings" :key="index" :title="warning" type="warning" :closable="false" show-icon class="mb-md" />
      <el-alert v-if="firstStageApproved" title="已审核章节保留原值，请完善当前阶段内容。" type="info" :closable="false" class="mb-md" />
      <!-- 阶段进度指示器 -->
      <div class="phase-indicator" v-if="isEdit">
        <el-steps :active="getPhaseStep(formData.currentPhase)" finish-status="success" align-center size="small">
          <el-step title="立案" description="D1-D3" />
          <el-step title="初审" />
          <el-step title="整改" description="D4-D7" />
          <el-step title="结案审核" />
          <el-step title="总结" description="D8" />
          <el-step title="完成" />
        </el-steps>
      </div>
      <el-tabs v-model="activeTab" type="border-card" v-loading="formLoading">
        <!-- 基本信息 -->
        <el-tab-pane label="基本信息" name="basic">
          <el-form :disabled="!formReady || submitLoading" :model="formData" :rules="formRules" ref="formRef" label-width="120px">
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="报告标题" prop="title">
                  <el-input v-model="formData.title" :disabled="firstStageApproved" placeholder="请输入报告标题" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="优先级">
                  <el-select v-model="formData.priority" class="w-full">
                    <el-option label="低" value="low" />
                    <el-option label="中" value="medium" />
                    <el-option label="高" value="high" />
                    <el-option label="紧急" value="critical" />
                  </el-select>
                </el-form-item>
              </el-col>
            </el-row>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="发起人" prop="initiatedBy">
                  <el-select v-model="formData.initiatedBy" filterable placeholder="谁发现/上报了此问题" class="w-full" clearable>
                    <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="主负责人" prop="owner">
                  <el-select v-model="formData.owner" filterable placeholder="整个8D流程推进负责人" class="w-full" clearable>
                    <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
                  </el-select>
                </el-form-item>
              </el-col>
            </el-row>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="关联NCP单据">
                  <el-select
                    v-model="formData.ncpId"
                    :disabled="firstStageApproved"
                    filterable
                    remote
                    reserve-keyword
                    placeholder="请输入NCP编号搜索..."
                    :remote-method="debouncedFetchNcpList"
                    :loading="loadingNcp"
                    @change="handleNcpSelect"
                    class="w-full"
                    clearable
                  >
                    <el-option
                      v-for="item in ncpList"
                      :key="item.id"
                      :label="`${item.ncpNo} - ${item.materialName}`"
                      :value="item.id"
                    >
                      <span class="option-row--split">
                        <span class="option-code">{{ item.ncpNo }}</span>
                        <span class="option-name">{{ item.materialName }}</span>
                      </span>
                    </el-option>
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="目标关闭日期">
                  <el-date-picker v-model="formData.targetCloseDate" value-format="YYYY-MM-DD" placeholder="选择目标完成日期" class="w-full" />
                </el-form-item>
              </el-col>
            </el-row>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="客户">
                  <el-input v-model="formData.supplierName" :disabled="firstStageApproved" placeholder="投诉客户名称" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="客户联系人">
                  <el-input v-model="formData.customerContact" placeholder="客诉触发时填写客户联系人" />
                </el-form-item>
              </el-col>
            </el-row>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="物料编码">
                  <el-input v-model="formData.materialCode" :disabled="firstStageApproved" placeholder="物料编码" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="物料名称">
                  <el-input v-model="formData.materialName" :disabled="firstStageApproved" placeholder="物料名称" />
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
        </el-tab-pane>
        <!-- D1: 团队 -->
        <el-tab-pane label="D1 团队" name="d1">
          <el-form :disabled="!formReady || submitLoading || firstStageApproved" :model="formData" label-width="120px">
            <el-form-item label="团队组长">
              <el-select v-model="formData.d1TeamLeader" filterable placeholder="请选择团队组长" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
            <el-form-item label="团队成员">
              <el-input v-model="formData.d1TeamMembersStr" type="textarea" :rows="3" placeholder="团队成员（每行一人）" />
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D2: 问题描述 -->
        <el-tab-pane label="D2 问题描述" name="d2">
          <el-form :disabled="!formReady || submitLoading || firstStageApproved" :model="formData" label-width="120px">
            <el-form-item label="问题描述">
              <el-input v-model="formData.d2ProblemDescription" type="textarea" :rows="4" placeholder="详细描述问题现象..." />
            </el-form-item>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="发生日期">
                  <el-date-picker v-model="formData.d2OccurrenceDate" value-format="YYYY-MM-DD" class="w-full" />
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="影响数量">
                  <el-input-number v-model="formData.d2QuantityAffected" :min="0" class="w-full" />
                </el-form-item>
              </el-col>
            </el-row>
            <el-form-item label="缺陷类型">
              <el-input v-model="formData.d2DefectType" placeholder="缺陷类型分类" />
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d2ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D3: 遏制措施 -->
        <el-tab-pane label="D3 遏制措施" name="d3">
          <el-form :disabled="!formReady || submitLoading || firstStageApproved" :model="formData" label-width="120px">
            <el-form-item label="遏制措施">
              <el-input v-model="formData.d3ContainmentActionsStr" type="textarea" :rows="4" placeholder="临时遏制措施（每行一条）" />
            </el-form-item>
            <el-form-item label="生效日期">
              <el-date-picker v-model="formData.d3EffectiveDate" value-format="YYYY-MM-DD" class="w-full" />
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d3ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D4: 根因分析 -->
        <el-tab-pane label="D4 根因分析" name="d4">
          <el-alert v-if="formData.currentPhase === 'd1_d3'" title="当前处于D1-D3阶段，请先完成初审后再填写D4" type="info" :closable="false" show-icon class="mb-md" />
          <el-form :disabled="!formReady || submitLoading || secondStageApproved" :model="formData" label-width="120px">
            <el-form-item label="根本原因">
              <el-input v-model="formData.d4RootCause" type="textarea" :rows="4" placeholder="经分析得出的根本原因..." />
            </el-form-item>
            <el-form-item label="分析方法">
              <el-select v-model="formData.d4AnalysisMethod" class="w-full">
                <el-option label="5 Why 分析法" value="5why" />
                <el-option label="鱼骨图（因果图）" value="fishbone" />
                <el-option label="FMEA 失效模式分析" value="fmea" />
                <el-option label="帕累托分析" value="pareto" />
                <el-option label="其他" value="other" />
              </el-select>
            </el-form-item>
            <el-form-item label="促成因素">
              <el-input v-model="formData.d4ContributingFactorsStr" type="textarea" :rows="3" placeholder="其他促成因素（每行一条）" />
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d4ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D5: 纠正措施 -->
        <el-tab-pane label="D5 纠正措施" name="d5">
          <el-form :disabled="!formReady || submitLoading || secondStageApproved" :model="formData" label-width="120px">
            <el-form-item label="纠正措施">
              <el-input v-model="formData.d5CorrectiveActionsStr" type="textarea" :rows="4" placeholder="永久纠正措施（每行一条）" />
            </el-form-item>
            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="责任人">
                  <el-select v-model="formData.d5ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                    <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="12">
                <el-form-item label="目标完成日期">
                  <el-date-picker v-model="formData.d5TargetDate" value-format="YYYY-MM-DD" class="w-full" />
                </el-form-item>
              </el-col>
            </el-row>
          </el-form>
        </el-tab-pane>
        <!-- D6: 验证 -->
        <el-tab-pane label="D6 实施验证" name="d6">
          <el-form :disabled="!formReady || submitLoading || secondStageApproved" :model="formData" label-width="120px">
            <el-form-item label="实施结果">
              <el-input v-model="formData.d6ImplementationResults" type="textarea" :rows="4" placeholder="实施结果记录..." />
            </el-form-item>
            <el-form-item label="验证方法">
              <el-input v-model="formData.d6VerificationMethod" placeholder="使用的验证方法" />
            </el-form-item>
            <el-form-item label="验证结果">
              <el-select v-model="formData.d6VerificationResult" class="w-full">
                <el-option label="待验证" value="pending" />
                <el-option label="通过" value="pass" />
                <el-option label="未通过" value="fail" />
              </el-select>
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d6ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D7: 预防 -->
        <el-tab-pane label="D7 预防措施" name="d7">
          <el-form :disabled="!formReady || submitLoading || secondStageApproved" :model="formData" label-width="120px">
            <el-form-item label="预防措施">
              <el-input v-model="formData.d7PreventiveActionsStr" type="textarea" :rows="4" placeholder="预防再发生措施（每行一条）" />
            </el-form-item>
            <el-form-item label="标准化内容">
              <el-input v-model="formData.d7Standardization" type="textarea" :rows="3" placeholder="需要标准化/制度化的内容" />
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d7ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- D8: 总结 -->
        <el-tab-pane label="D8 总结关闭" name="d8">
          <el-alert v-if="formData.currentPhase !== 'd8' && formData.currentPhase !== 'completed'" title="请先通过D4-D7结案审核后再填写D8总结" type="info" :closable="false" show-icon class="mb-md" />
          <el-form :disabled="!formReady || submitLoading" :model="formData" label-width="120px">
            <el-form-item label="总结">
              <el-input v-model="formData.d8Summary" type="textarea" :rows="4" placeholder="8D报告总结..." />
            </el-form-item>
            <el-form-item label="经验教训">
              <el-input v-model="formData.d8LessonsLearned" type="textarea" :rows="3" placeholder="经验教训总结" />
            </el-form-item>
            <el-form-item label="团队表彰">
              <el-input v-model="formData.d8TeamRecognition" type="textarea" :rows="2" placeholder="团队贡献表彰" />
            </el-form-item>
            <el-form-item label="责任人">
              <el-select v-model="formData.d8ResponsiblePerson" filterable placeholder="请选择责任人" class="w-full" clearable>
                <el-option v-for="user in userList" :key="user.id" :label="`${user.realName || user.username}`" :value="user.realName || user.username" />
              </el-select>
            </el-form-item>
          </el-form>
        </el-tab-pane>
      </el-tabs>
      <template #footer>
        <div class="flex-between w-full">
          <div>
            <el-button v-permission="'quality:8d:create'" type="success" plain @click="openAiDialog" :disabled="!formReady || submitLoading" v-if="!isEdit">
              <el-icon class="el-icon--left"><MagicStick /></el-icon>AI辅助生成
            </el-button>
          </div>
          <div>
            <el-button @click="formDialogVisible = false" :disabled="submitLoading">取消</el-button>
            <el-button v-permission="isEdit ? 'quality:8d:update' : 'quality:8d:create'" type="primary" @click="submitForm" :loading="submitLoading" :disabled="!formReady">{{ isEdit ? '保存' : '创建' }}</el-button>
          </div>
        </div>
      </template>
        </AppDialog>
    <!-- 详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="8D报告详情"
      mode="view"
      content-width="wide"
      :loading="detailLoading"
      :detail-navigation="detailNavigation"
      :detail-source="detailTableRef"
      :detail-record="detailData"
      :detail-loading="detailBusy"
      @closed="!detailDialogVisible && (detailData = null)"
    >
      <div v-if="detailData" id="pdf-detail-content" class="detail-print-area">
        <!-- 角色信息卡片 -->
        <el-row :gutter="16" class="mb-md">
          <el-col :span="8">
            <el-card shadow="never" class="role-card">
              <div class="role-icon role-icon-success"><el-icon><List /></el-icon></div>
              <div class="role-info">
                <div class="role-title">发起人</div>
                <div class="role-name">{{ detailData.initiatedBy || detailData.createdBy || '-' }}</div>
              </div>
            </el-card>
          </el-col>
          <el-col :span="8">
            <el-card shadow="never" class="role-card">
              <div class="role-icon role-icon-warning">👤</div>
              <div class="role-info">
                <div class="role-title">主负责人 (Champion)</div>
                <div class="role-name">{{ detailData.owner || '-' }}</div>
              </div>
            </el-card>
          </el-col>
          <el-col :span="8">
            <el-card shadow="never" class="role-card">
              <div class="role-icon role-icon-info">👥</div>
              <div class="role-info">
                <div class="role-title">D1团队组长</div>
                <div class="role-name">{{ detailData.d1TeamLeader || '-' }}</div>
              </div>
            </el-card>
          </el-col>
        </el-row>
        <!-- 阶段进度 -->
        <el-steps :active="getPhaseStep(detailData.currentPhase)" finish-status="success" align-center size="small" class="mb-20">
          <el-step title="立案" description="D1-D3" />
          <el-step title="初审" />
          <el-step title="整改" description="D4-D7" />
          <el-step title="结案审核" />
          <el-step title="总结" description="D8" />
          <el-step title="完成" />
        </el-steps>
        <el-descriptions :column="2" border>
          <el-descriptions-item label="报告编号">{{ detailData.reportNo }}</el-descriptions-item>
          <el-descriptions-item label="标题">{{ detailData.title }}</el-descriptions-item>
          <el-descriptions-item label="关联NCP">{{ detailData.ncpNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(detailData.status)">{{ getStatusLabel(detailData.status) }}</el-tag>
            <el-tag v-if="!['completed', 'closed'].includes(detailData.currentPhase)" :type="getPhaseType(detailData.currentPhase)" class="ml-sm">{{ getPhaseLabel(detailData.currentPhase) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="物料">{{ detailData.materialName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="客户">{{ detailData.supplierName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="目标关闭日期">
            <span :class="{ 'text-danger': isOverdue(detailData) }">{{ formatDate(detailData.targetCloseDate) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="客户联系人">{{ detailData.customerContact || '-' }}</el-descriptions-item>
        </el-descriptions>
        <el-timeline class="row-mt-20">
          <el-timeline-item :type="detailData.d1CompletedAt ? 'success' : 'info'" timestamp="D1 - 组建团队">
            <p><strong>组长:</strong> {{ detailData.d1TeamLeader || '-' }}</p>
            <p><strong>成员:</strong> {{ Array.isArray(detailData.d1TeamMembers) ? detailData.d1TeamMembers.join(', ') : (detailData.d1TeamMembers || '-') }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d2CompletedAt ? 'success' : 'info'" timestamp="D2 - 问题描述">
            <p><strong>责任人:</strong> {{ detailData.d2ResponsiblePerson || '-' }}</p>
            <p>{{ detailData.d2ProblemDescription || '未填写' }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d3CompletedAt ? 'success' : 'info'" timestamp="D3 - 遏制措施">
            <p><strong>责任人:</strong> {{ detailData.d3ResponsiblePerson || '-' }}</p>
            <p>{{ Array.isArray(detailData.d3ContainmentActions) ? detailData.d3ContainmentActions.join('；') : (detailData.d3ContainmentActions || '未填写') }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d4CompletedAt ? 'success' : 'info'" timestamp="D4 - 根因分析">
            <p><strong>责任人:</strong> {{ detailData.d4ResponsiblePerson || '-' }}</p>
            <p><strong>根因:</strong> {{ detailData.d4RootCause || '未填写' }}</p>
            <p><strong>方法:</strong> {{ detailData.d4AnalysisMethod || '-' }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d5CompletedAt ? 'success' : 'info'" timestamp="D5 - 纠正措施">
            <p><strong>责任人:</strong> {{ detailData.d5ResponsiblePerson || '-' }}</p>
            <p>{{ Array.isArray(detailData.d5CorrectiveActions) ? detailData.d5CorrectiveActions.join('；') : (detailData.d5CorrectiveActions || '未填写') }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d6CompletedAt ? 'success' : 'info'" timestamp="D6 - 验证">
            <p><strong>责任人:</strong> {{ detailData.d6ResponsiblePerson || '-' }}</p>
            <p><strong>结果:</strong> {{ detailData.d6ImplementationResults || '未填写' }}</p>
            <p><strong>验证:</strong> {{ detailData.d6VerificationResult === 'pass' ? '通过' : detailData.d6VerificationResult === 'fail' ? '未通过' : '待验证' }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d7CompletedAt ? 'success' : 'info'" timestamp="D7 - 预防措施">
            <p><strong>责任人:</strong> {{ detailData.d7ResponsiblePerson || '-' }}</p>
            <p>{{ Array.isArray(detailData.d7PreventiveActions) ? detailData.d7PreventiveActions.join('；') : (detailData.d7PreventiveActions || '未填写') }}</p>
          </el-timeline-item>
          <el-timeline-item :type="detailData.d8CompletedAt ? 'success' : 'info'" timestamp="D8 - 总结关闭">
            <p><strong>责任人:</strong> {{ detailData.d8ResponsiblePerson || '-' }}</p>
            <p>{{ detailData.d8Summary || '未填写' }}</p>
          </el-timeline-item>
        </el-timeline>
      </div>
      <!-- 审核信息 -->
      <el-descriptions :column="2" border class="mt-md" v-if="detailData && (detailData.phase1ApprovedBy)">
        <el-descriptions-item label="初审人" v-if="detailData.phase1ApprovedBy">{{ detailData.phase1ApprovedBy }}</el-descriptions-item>
        <el-descriptions-item label="初审时间" v-if="detailData.phase1ApprovedAt">{{ formatDate(detailData.phase1ApprovedAt) }}</el-descriptions-item>
        <el-descriptions-item label="结案审核人" v-if="detailData.phase2ApprovedBy">{{ detailData.phase2ApprovedBy }}</el-descriptions-item>
        <el-descriptions-item label="结案审核时间" v-if="detailData.phase2ApprovedAt">{{ formatDate(detailData.phase2ApprovedAt) }}</el-descriptions-item>
        <el-descriptions-item label="审核意见" :span="2" v-if="detailData.reviewComments">{{ detailData.reviewComments }}</el-descriptions-item>
      </el-descriptions>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="detailDialogVisible = false">关闭</el-button>
          <el-button type="success" @click="exportDetailToPdf" :loading="exportPdfLoading" :disabled="detailLoading || !detailData">
            <el-icon class="mr-sm"><Download /></el-icon> 导出 PDF
          </el-button>
        </span>
      </template>
    </AppDialog>
    <!-- 审核对话框 -->
    <AppDialog v-model="reviewDialogVisible" title="审核8D报告" mode="form" width="500px">
      <el-alert
        :title="currentRow?.currentPhase === 'd1_d3' ? '当前审核：D1-D3初审（审核通过后将进入D4-D7整改阶段）' : '当前审核：D4-D7结案审核（审核通过后将进入D8总结阶段）'"
        type="info" :closable="false" show-icon class="mb-md" />
      <el-form :disabled="submitLoading" :model="reviewForm" label-width="100px">
        <el-form-item label="审核结果" required>
          <el-radio-group v-model="reviewForm.approved">
            <el-radio :value="true">通过</el-radio>
            <el-radio :value="false">驳回</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="审核意见">
          <el-input v-model="reviewForm.comments" type="textarea" :rows="3" placeholder="请输入审核意见" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reviewDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:8d:approve'" type="primary" @click="submitReview" :loading="submitLoading">提交</el-button>
      </template>
    </AppDialog>
    <!-- AI生成对话框 -->
    <AppDialog
      v-model="aiDialogVisible"
      title="AI智能分析生成"
      mode="form"
      width="600px"
    >
      <el-alert title="根据原输入事实生成待核实草稿。根因是待验证假设，措施尚未实施；未知日期留空，验证结果保持待验证，请按原业务流程核实和审核。" type="success" :closable="false" show-icon class="mb-20" />
      <el-form :model="aiForm" label-width="100px" v-loading="aiLoading" element-loading-text="AI正在生成待核实草稿，可取消生成...">
        <el-form-item label="问题描述" required>
          <el-input v-model="aiForm.problemDescription" type="textarea" :rows="5" placeholder="请详细描述问题（5W2H）：什么时候，在哪里，发现了什么缺陷，影响了多少数量，临时是怎么处理的..." />
        </el-form-item>
        <el-form-item label="发生日期">
          <el-date-picker v-model="aiForm.occurrenceDate" type="date" value-format="YYYY-MM-DD" placeholder="未知时留空" class="w-full" />
        </el-form-item>
        <el-form-item label="物料/零件">
          <el-input v-model="aiForm.materialName" placeholder="(选填) 例如: 压铸铝外壳" />
        </el-form-item>
        <el-form-item label="客户">
          <el-input v-model="aiForm.supplierName" placeholder="(选填) 例如: 某某自动化科技有限公司" />
        </el-form-item>
        <el-form-item label="缺陷类型">
          <el-input v-model="aiForm.defectType" placeholder="(选填) 例如: 尺寸超差、外观划伤" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="aiDialogVisible = false">{{ aiLoading ? '取消生成' : '取消' }}</el-button>
        <el-button v-permission="'quality:8d:create'" type="primary" @click="submitAiGenerate" :loading="aiLoading">开始生成</el-button>
      </template>
        </AppDialog>

    <!-- 流转审计日志弹窗 / 客户报告打印 -->
    <AppDialog
      v-model="logsDialogVisible"
      :title="isPrintMode ? '客户报告打印预览' : '8D生命周期审计流转记录'"
      mode="view"
      content-width="wide"
    >
      <div v-if="!isPrintMode">
        <el-timeline>
          <el-timeline-item v-for="(log, idx) in auditLogs" :key="idx" :timestamp="dayjs(log.createdAt).format('YYYY-MM-DD HH:mm:ss')" :type="log.action.includes('reject') ? 'danger' : 'success'">
            <h4>[{{ log.action }}] 由 {{ log.operator }} 触发</h4>
            <p>阶段变化: {{ log.oldPhase || '起步' }} -> {{ log.newPhase }}</p>
            <p v-if="log.comments">意见/备注: {{ log.comments }}</p>
          </el-timeline-item>
        </el-timeline>
      </div>
      <div v-else class="print-container" id="printable-8d-report">
        <!-- 打印视图 -->
        <h1 class="print-title">8D 纠正预防措施报告</h1>
        <div class="print-meta-row">
          <span><strong>报告编号:</strong> {{ currentPrintRow?.reportNo }}</span>
          <span><strong>发生日期:</strong> {{ currentPrintRow?.d2OccurrenceDate ? dayjs(currentPrintRow.d2OccurrenceDate).format('YYYY-MM-DD') : '' }}</span>
          <span><strong>缺陷描述:</strong> {{ currentPrintRow?.d2DefectType }}</span>
        </div>
        <table border="1" class="print-table" cellpadding="8">
          <tbody>
            <tr>
              <th width="20%">D1 团队组建</th>
              <td>组长: {{ currentPrintRow?.d1TeamLeader }} | 成员: {{ formatList(currentPrintRow?.d1TeamMembers) }}</td>
            </tr>
            <tr>
              <th>D2 问题描述</th>
              <td>{{ currentPrintRow?.d2ProblemDescription }}<br/><strong>影响数量:</strong> {{ currentPrintRow?.d2QuantityAffected }}</td>
            </tr>
            <tr>
              <th>D3 临时遏制措施</th>
              <td>
                 <p>{{ formatList(currentPrintRow?.d3ContainmentActions) }}</p>
                 <div v-if="currentPrintRow?.d3Attachments && currentPrintRow.d3Attachments !== '[]'">
                    <p>附图：已归档至服务器</p>
                 </div>
              </td>
            </tr>
            <tr>
              <th>D4 根本原因分析</th>
              <td>{{ currentPrintRow?.d4RootCause }}</td>
            </tr>
            <tr>
              <th>D5 永久纠正措施</th>
              <td>{{ formatList(currentPrintRow?.d5CorrectiveActions) }}</td>
            </tr>
            <tr>
              <th>D6 实施与效果验证</th>
              <td>{{ currentPrintRow?.d6VerificationMethod }}<br/>验证结果: {{ currentPrintRow?.d6VerificationResult }}</td>
            </tr>
            <tr>
              <th>D7 预防与标准化</th>
              <td>{{ currentPrintRow?.d7Standardization }}</td>
            </tr>
            <tr>
              <th>D8 团队认可与结案</th>
              <td>{{ currentPrintRow?.d8Summary }}<br/><strong>经验教训:</strong> {{ currentPrintRow?.d8LessonsLearned }}</td>
            </tr>
          </tbody>
        </table>
        <div class="print-footer">自动生成自 MES/ERP 系统 - {{ dayjs().format('YYYY-MM-DD HH:mm') }}</div>
      </div>
      <template #footer>
        <el-button @click="logsDialogVisible = false">关闭</el-button>
        <el-button v-permission="'quality:8d:view'" type="primary" v-if="isPrintMode" @click="handlePrintCommand">确认打印 (A4)</el-button>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, reactive, computed, onMounted, onDeactivated, onBeforeUnmount, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, MagicStick, Download, List } from '@element-plus/icons-vue'
import { eightDReportApi } from '@/api/quality'
import nonconformingProductApi from '@/api/nonconformingProductApi'
import { commonApi } from '@/api/common'
import dayjs from 'dayjs'
import { formatDate } from '@/utils/helpers/dateUtils'
import printService from '@/services/printService'
import { buildResourceUrl } from '@/config/app'
import { loadHtml2Pdf } from '@/utils/lazyVendors'
import { parseResponseData } from '@/utils/responseParser'
import { loadUserListOptions } from '@/utils/optionLoaders'
import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
// 响应式状态
const logsDialogVisible = ref(false)
const isPrintMode = ref(false)
const auditLogs = ref([])
const currentPrintRow = ref(null)
const _viewLogs = async (row) => {
  try {
    const res = await eightDReportApi.getReportLogs(row.id)
    auditLogs.value = parseResponseData(res)
    isPrintMode.value = false
    logsDialogVisible.value = true
  } catch {
    ElMessage.error('获取审计日志失败')
  }
}
const _printCustomerReport = async (row) => {
  currentPrintRow.value = row
  isPrintMode.value = true
  logsDialogVisible.value = true
}
const handlePrintCommand = async () => {
  const row = currentPrintRow.value
  if (!row) {
    ElMessage.error('无法获取打印数据')
    return
  }

  try {
    const printData = {
      report_no: row.reportNo || '',
      title: row.title || '',
      ncp_no: row.ncpNo || '',
      occurrence_date: row.d2OccurrenceDate ? dayjs(row.d2OccurrenceDate).format('YYYY-MM-DD') : '',
      defect_type: row.d2DefectType || '',
      status: getStatusLabel(row.status),
      current_phase: getPhaseLabel(row.currentPhase),
      materialName: row.materialName || row.productName || '',
      customer_name: row.supplierName || row.customerName || '',
      targetCloseDate: row.targetCloseDate ? dayjs(row.targetCloseDate).format('YYYY-MM-DD') : '',
      team_leader: row.d1TeamLeader || '',
      team_members: formatList(row.d1TeamMembers),
      problem_description: row.d2ProblemDescription || '',
      quantity_affected: row.d2QuantityAffected || '',
      containment_actions: formatList(row.d3ContainmentActions),
      root_cause: row.d4RootCause || '',
      corrective_actions: formatList(row.d5CorrectiveActions),
      verification_method: row.d6VerificationMethod || '',
      verification_result: row.d6VerificationResult || '',
      preventive_actions: formatList(row.d7PreventiveActions),
      standardization: row.d7Standardization || '',
      summary: row.d8Summary || '',
      lessons_learned: row.d8LessonsLearned || '',
      print_time: new Date().toLocaleString(),
      items: [
        { index: 1, phase: 'D1 团队', owner: row.d1TeamLeader || '', action: formatList(row.d1TeamMembers), result: row.d1CompletedAt ? '完成' : '' },
        { index: 2, phase: 'D2 问题描述', owner: row.d2ResponsiblePerson || '', action: row.d2ProblemDescription || '', result: row.d2CompletedAt ? '完成' : '' },
        { index: 3, phase: 'D3 遏制措施', owner: row.d3ResponsiblePerson || '', action: formatList(row.d3ContainmentActions), result: row.d3CompletedAt ? '完成' : '' },
        { index: 4, phase: 'D4 根因分析', owner: row.d4ResponsiblePerson || '', action: row.d4RootCause || '', result: row.d4CompletedAt ? '完成' : '' },
        { index: 5, phase: 'D5 纠正措施', owner: row.d5ResponsiblePerson || '', action: formatList(row.d5CorrectiveActions), result: row.d5CompletedAt ? '完成' : '' },
        { index: 6, phase: 'D6 效果验证', owner: row.d6ResponsiblePerson || '', action: `${row.d6VerificationMethod || ''} ${row.d6ImplementationResults || ''}`.trim(), result: row.d6VerificationResult || '' },
        { index: 7, phase: 'D7 预防措施', owner: row.d7ResponsiblePerson || '', action: formatList(row.d7PreventiveActions), result: row.d7CompletedAt ? '完成' : '' },
        { index: 8, phase: 'D8 总结关闭', owner: row.d8ResponsiblePerson || '', action: row.d8Summary || '', result: row.d8CompletedAt ? '完成' : '' }
      ]
    }
    const html = await printService.generateByDefaultTemplate('quality', 'eight_d_report', printData)
    printService.previewDocument(html)
    logsDialogVisible.value = false
    ElMessage.success('打印预览已打开')
  } catch (error) {
    console.error('打印8D报告失败:', error)
    ElMessage.error('打印8D报告失败')
  }
}
const exportPdfLoading = ref(false)
const exportDetailToPdf = async () => {
  const element = document.getElementById('pdf-detail-content');
  if (!element) return;
  const opt = {
    margin:       10,
    filename:     `8D_Report_${detailData.value?.reportNo || 'Detail'}.pdf`,
    image:        { type: 'jpeg', quality: 0.98 },
    html2canvas:  { scale: 2, useCORS: true },
    jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
  };

  exportPdfLoading.value = true;
  const html2pdf = await loadHtml2Pdf();
  html2pdf().set(opt).from(element).save().then(() => {
    exportPdfLoading.value = false;
    ElMessage.success('PDF导出成功');
  }).catch(err => {
    exportPdfLoading.value = false;
    ElMessage.error('PDF导出失败');
    console.error('PDF Export error:', err);
  });
}
const loading = ref(false)
const submitLoading = ref(false)
const loadingNcp = ref(false)
const loadingUsers = ref(false)
const formDialogVisible = ref(false)
const formLoading = ref(false)
const formReady = ref(false)
const formLoadError = ref('')
const editingReportId = ref(null)
const aiWarnings = ref([])
let formLoadController = null
const detailDialogVisible = ref(false)
const reviewDialogVisible = ref(false)
const aiDialogVisible = ref(false)
const aiLoading = ref(false)
let formRevision = 0
let aiRequestRevision = 0
let aiRequestController = null
const cancelAiRequest = () => {
  aiRequestController?.abort()
  aiRequestController = null
  aiRequestRevision++
  aiLoading.value = false
}
const invalidateAiGeneration = () => {
  formRevision++
  cancelAiRequest()
  formLoadController?.abort()
  formLoadController = null
  formLoading.value = false
  formReady.value = false
}
watch(formDialogVisible, visible => {
  if (!visible) {
    aiDialogVisible.value = false
    invalidateAiGeneration()
  }
}, { flush: 'sync' })
watch(aiDialogVisible, visible => { if (!visible) cancelAiRequest() }, { flush: 'sync' })
onDeactivated(() => { formDialogVisible.value = false; reviewDialogVisible.value = false; invalidateAiGeneration() })
onBeforeUnmount(invalidateAiGeneration)
onBeforeUnmount(() => { reviewDialogVisible.value = false })
const isEdit = ref(false)
const activeTab = ref('basic')
const currentRow = ref(null)
const tableData = ref([])
const statistics = ref({})
const detailData = ref(null)
const detailTableRef = ref(null)
const detailLoading = ref(false)
const detailActionLoading = ref(false)
let detailRequest = 0
let detailReady = false
const { previousItem: previousReport, nextItem: nextReport, hasPrevious, hasNext, setCurrentItem } = useListDetailNavigation(tableData)
const detailBusy = computed(() => loading.value || detailLoading.value || detailActionLoading.value || exportPdfLoading.value || formDialogVisible.value || reviewDialogVisible.value || logsDialogVisible.value)
const detailNavigation = computed(() => ({
  hasPrevious: hasPrevious.value, hasNext: hasNext.value, loading: detailBusy.value,
  previous: () => { if (!detailBusy.value && previousReport.value) handleView(previousReport.value) },
  next: () => { if (!detailBusy.value && nextReport.value) handleView(nextReport.value) }
}))
const invalidateDetail = () => { detailRequest += 1; detailLoading.value = false; detailReady = false }
watch(detailDialogVisible, visible => { if (!visible) invalidateDetail() }, { flush: 'sync' })
onDeactivated(() => { detailDialogVisible.value = false; invalidateDetail() })
onBeforeUnmount(invalidateDetail)
const dateRange = ref([])
const ncpList = ref([])
const userList = ref([])
const formRef = ref(null)
// 搜索表单
const searchForm = reactive({
  keyword: '',
  status: '',
  priority: ''
})
// 分页
const pagination = reactive({
  current: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
})
// 表单校验规则
const formRules = {
  title: [{ required: true, message: '请输入报告标题', trigger: 'blur' }],
  initiatedBy: [{ required: true, message: '请选择发起人', trigger: 'change' }],
  owner: [{ required: true, message: '请选择主负责人', trigger: 'change' }]
}
// AI表单
const aiForm = reactive({
  problemDescription: '',
  materialName: '',
  supplierName: '',
  defectType: '',
  quantityAffected: 0,
  occurrenceDate: '',
  priority: 'high'
})
watch(aiForm, () => { if (aiLoading.value) cancelAiRequest() }, { flush: 'sync' })
// 表单数据
const createFormData = () => ({
  title: '',
  priority: 'medium',
  status: 'draft',
  currentPhase: 'draft',
  ncpId: '',
  ncpNo: '',
  inspectionId: '',
  inspectionNo: '',
  materialId: '',
  materialCode: '',
  materialName: '',
  supplierId: '',
  supplierName: '',
  // 角色字段
  initiatedBy: '',
  owner: '',
  ownerDepartment: '',
  customerContact: '',
  targetCloseDate: '',
  // D1
  d1TeamLeader: '',
  d1TeamMembersStr: '',
  d1CompletedAt: '',
  // D2
  d2ProblemDescription: '',
  d2OccurrenceDate: '',
  d2QuantityAffected: 0,
  d2DefectType: '',
  d2ResponsiblePerson: '',
  d2CompletedAt: '',
  // D3
  d3ContainmentActionsStr: '',
  d3EffectiveDate: '',
  d3ResponsiblePerson: '',
  d3CompletedAt: '',
  d3Attachments: [],
  // D4
  d4RootCause: '',
  d4AnalysisMethod: '',
  d4ContributingFactorsStr: '',
  d4ResponsiblePerson: '',
  d4CompletedAt: '',
  // D5
  d5CorrectiveActionsStr: '',
  d5ResponsiblePerson: '',
  d5TargetDate: '',
  d5CompletedAt: '',
  d5Attachments: [],
  // D6
  d6ImplementationResults: '',
  d6VerificationMethod: '',
  d6VerificationResult: 'pending',
  d6ResponsiblePerson: '',
  d6CompletedAt: '',
  d6Attachments: [],
  // D7
  d7PreventiveActionsStr: '',
  d7Standardization: '',
  d7ResponsiblePerson: '',
  d7CompletedAt: '',
  // D8
  d8Summary: '',
  d8LessonsLearned: '',
  d8TeamRecognition: '',
  d8ResponsiblePerson: '',
  d8CompletedAt: ''
})
const formData = reactive(createFormData())
const firstStageApproved = computed(() => isEdit.value && ['d4_d7', 'd8'].includes(formData.currentPhase))
const secondStageApproved = computed(() => isEdit.value && formData.currentPhase === 'd8')
const isApprovedField = field => (firstStageApproved.value && (/^d[1-3][A-Z]/.test(field) ||
  ['title', 'ncpId', 'ncpNo', 'inspectionId', 'inspectionNo', 'materialId', 'materialCode', 'materialName', 'supplierId', 'supplierName'].includes(field))) ||
  (secondStageApproved.value && /^d[4-7][A-Z]/.test(field))
const resetForm = () => {
  const defaults = createFormData()
  for (const key of Object.keys(formData)) if (!(key in defaults)) delete formData[key]
  Object.assign(formData, defaults)
  aiWarnings.value = []
  formLoadError.value = ''
}
// 审核表单
const reviewForm = reactive({
  approved: true,
  comments: ''
})
// ===================== 数据获取 =====================
const fetchUsers = async () => {
  try {
    loadingUsers.value = true
    userList.value = (await loadUserListOptions()).filter(user => String(user.status ?? 1) === '1')
  } catch (error) {
    console.error('加载用户列表失败:', error)
  } finally {
    loadingUsers.value = false
  }
}
const fetchNcpList = async (query = '') => {
  try {
    loadingNcp.value = true
    const res = await nonconformingProductApi.getList({
      page: 1,
      pageSize: 50,
      keyword: query,
      allYears: true
    }, { headers: { 'X-Data-Year': 'all' } })
    const data = parseResponseData(res, {})
    const rows = data.items || data.list || data.records || []
    ncpList.value = rows.filter(item => ['pending', 'processing'].includes(item.status))
  } catch (error) {
    console.error('加载不良品列表失败:', error)
  } finally {
    loadingNcp.value = false
  }
}
const debouncedFetchNcpList = createDebouncedRemoteSearch(fetchNcpList)
const handleNcpSelect = (val) => {
  if (!val) {
    formData.ncpId = ''
    formData.ncpNo = ''
    formData.inspectionId = ''
    formData.inspectionNo = ''
    formData.materialId = ''
    formData.materialCode = ''
    formData.materialName = ''
    formData.supplierId = ''
    formData.supplierName = ''
    formData.d2ProblemDescription = ''
    formData.d2QuantityAffected = 0
    formData.d2DefectType = ''
    return
  }
  const selectedNcp = ncpList.value.find(item => item.id === val)
  if (selectedNcp) {
    formData.ncpNo = selectedNcp.ncpNo || ''
    formData.inspectionId = selectedNcp.inspectionId || ''
    formData.inspectionNo = selectedNcp.inspectionNo || ''
    formData.materialId = selectedNcp.materialId || ''
    formData.materialCode = selectedNcp.materialCode || ''
    formData.materialName = selectedNcp.materialName || ''
    formData.supplierId = selectedNcp.supplierId || ''
    formData.supplierName = selectedNcp.supplierName || ''
    if (!formData.d2ProblemDescription) formData.d2ProblemDescription = selectedNcp.defectDescription || ''
    if (!formData.d2QuantityAffected) formData.d2QuantityAffected = selectedNcp.defectQuantity || selectedNcp.quantity || 0
    if (!formData.d2DefectType) formData.d2DefectType = selectedNcp.defectType || ''
  }
}
const fetchData = async () => {
  try {
    loading.value = true
    const params = { page: pagination.current, pageSize: pagination.pageSize, ...searchForm }
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dayjs(dateRange.value[0]).format('YYYY-MM-DD')
      params.endDate = dayjs(dateRange.value[1]).format('YYYY-MM-DD')
    }
    const response = await eightDReportApi.getReports(params)
    const resData = parseResponseData(response, {})
    if (Array.isArray(resData)) {
      tableData.value = resData
      pagination.total = resData.length
    } else {
      tableData.value = resData.list || []
      pagination.total = Number(resData.total || 0)
    }
  } catch (error) {
    console.error('获取8D报告列表失败:', error)
    ElMessage.error('获取8D报告列表失败')
  } finally {
    loading.value = false
  }
}
const fetchStatistics = async () => {
  try {
    const response = await eightDReportApi.getStatistics()
    statistics.value = parseResponseData(response, {})
  } catch (error) {
    console.error('获取统计数据失败:', error)
  }
}
// ===================== AI 辅助生成 =====================
const openAiDialog = () => {
  if (!formReady.value || submitLoading.value) return
  aiForm.problemDescription = formData.d2ProblemDescription || ''
  aiForm.materialName = formData.materialName || ''
  aiForm.supplierName = formData.supplierName || ''
  aiForm.defectType = formData.d2DefectType || ''
  aiForm.quantityAffected = formData.d2QuantityAffected || 0
  aiForm.priority = formData.priority || 'medium'
  aiForm.occurrenceDate = formData.d2OccurrenceDate ? dayjs(formData.d2OccurrenceDate).format('YYYY-MM-DD') : ''
  aiDialogVisible.value = true
}
const submitAiGenerate = async () => {
  if (aiLoading.value || !formDialogVisible.value || !formReady.value || submitLoading.value) return
  if (!aiForm.problemDescription || aiForm.problemDescription.trim().length < 5) {
    ElMessage.warning('请输入至少5个字的详细问题描述')
    return
  }
  const request = ++aiRequestRevision
  const generation = formRevision
  const isCurrent = () => request === aiRequestRevision && generation === formRevision && formDialogVisible.value
  const params = { ...aiForm }
  const controller = new AbortController()
  aiRequestController = controller
  aiLoading.value = true
  try {
    const hasReportContent = ['title', 'd1TeamLeader', 'd1TeamMembersStr', 'd2ProblemDescription',
      'd3ContainmentActionsStr', 'd4RootCause', 'd4ContributingFactorsStr', 'd5CorrectiveActionsStr',
      'd6ImplementationResults', 'd6VerificationMethod', 'd7PreventiveActionsStr', 'd7Standardization',
      'd8Summary', 'd8LessonsLearned'].some(field => String(formData[field] || '').trim())
    if (hasReportContent) {
      try {
        const overwriteMessage = firstStageApproved.value
          ? 'AI生成将更新当前可编辑阶段的内容，已审核章节保留，是否继续？'
          : '您已经填写了部分报告数据，使用AI生成会覆盖当前的D1-D8表单内容，是否确认继续？'
        await ElMessageBox.confirm(overwriteMessage, '确认覆盖', {
          confirmButtonText: '覆盖', cancelButtonText: '取消生成', type: 'warning'
        })
      } catch { return }
    }
    if (!isCurrent()) return
    const response = await eightDReportApi.aiAnalyze(params, { signal: controller.signal })
    if (!isCurrent()) return
    const result = parseResponseData(response)
    const requiredText = ['d2ProblemDescription', 'd4RootCause', 'd6VerificationMethod', 'd7Standardization', 'd8Summary', 'd8LessonsLearned']
    const requiredLists = ['d3ContainmentActions', 'd5CorrectiveActions', 'd7PreventiveActions']
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        requiredText.some(field => typeof result[field] !== 'string' || !result[field].trim()) ||
        requiredLists.some(field => !Array.isArray(result[field]) || !result[field].length ||
          result[field].some(value => typeof value !== 'string' || !value.trim()))) {
      throw new Error('AI未返回有效的8D报告内容，请重试')
    }
    for (const field of ['title', 'd1TeamLeader', 'd2ProblemDescription', 'd2DefectType',
      'd4RootCause', 'd4AnalysisMethod', 'd6VerificationMethod', 'd7Standardization', 'd8Summary', 'd8LessonsLearned']) {
      if (!isApprovedField(field) && typeof result[field] === 'string' && result[field].trim()) formData[field] = result[field].trim()
    }
    for (const field of ['d1TeamMembers', 'd3ContainmentActions', 'd4ContributingFactors', 'd5CorrectiveActions', 'd7PreventiveActions']) {
      if (!isApprovedField(field) && Array.isArray(result[field])) {
        const values = result[field].filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean)
        if (values.length) formData[`${field}Str`] = values.join('\n')
      }
    }
    if (!firstStageApproved.value) formData.d2QuantityAffected = params.quantityAffected || 0
    const occurrenceDate = params.occurrenceDate || (!formData.d2OccurrenceDate ? result.d2OccurrenceDate : '')
    if (!firstStageApproved.value && typeof occurrenceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(occurrenceDate) &&
        dayjs(occurrenceDate).format('YYYY-MM-DD') === occurrenceDate) {
      formData.d2OccurrenceDate = occurrenceDate
    }
    if (!secondStageApproved.value && Number.isInteger(result.d5TargetDateDays) && result.d5TargetDateDays > 0) {
      formData.d5TargetDate = dayjs().add(result.d5TargetDateDays, 'day').format('YYYY-MM-DD')
      formData.targetCloseDate = formData.d5TargetDate
    }
    // AI supplies a proposal, never evidence that corrective actions passed.
    if (!secondStageApproved.value) {
      formData.d6ImplementationResults = ''
      formData.d6VerificationResult = 'pending'
    }
    aiWarnings.value = Array.isArray(response?.data?.warnings)
      ? response.data.warnings.filter(value => typeof value === 'string' && value.trim()) : []
    ElMessage.success('AI已生成8D报告初稿，请检查并完善')
    aiDialogVisible.value = false
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, 'AI生成失败，请稍后重试'))
  } finally {
    if (request === aiRequestRevision) aiLoading.value = false
    if (aiRequestController === controller) aiRequestController = null
  }
}
// ===================== 附件上传 =====================
const _handleFileUpload = async (options, targetArray) => {
  try {
    const fd = new FormData()
    fd.append('file', options.file)
    const res = await commonApi.uploadFile(fd)
    const fileInfo = parseResponseData(res)
    if (fileInfo && fileInfo.url) {
      targetArray.push({
        name: fileInfo.filename || options.file.name,
        url: fileInfo.url, // save raw url for db, prepend base URL for viewing
      })
      options.onSuccess(fileInfo)
      ElMessage.success('上传成功')
    } else {
      throw new Error('Upload config err')
    }
  } catch (error) {
    options.onError(error)
    ElMessage.error('上传失败')
  }
}
const _handleRemoveFile = (file, targetArray) => {
  const index = targetArray.findIndex(item => item.name === file.name || item.uid === file.uid)
  if (index !== -1) targetArray.splice(index, 1)
}
const _getFullUrl = (url) => {
  if (!url) return '';
  return buildResourceUrl(url);
}
const formatList = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean).join(', ')
  if (typeof value !== 'string') return value || ''
  const text = value.trim()
  if (!text || text === '[]') return ''
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.filter(Boolean).join(', ') : text
  } catch {
    return text
  }
}
// ===================== CRUD 操作 =====================
const handleCreate = () => {
  if (submitLoading.value) return
  invalidateAiGeneration()
  detailDialogVisible.value = false
  isEdit.value = false
  editingReportId.value = null
  currentRow.value = null
  activeTab.value = 'basic'
  resetForm()
  formReady.value = true
  formDialogVisible.value = true
}
const handleEdit = async (row) => {
  if (submitLoading.value || row?.id == null) return
  invalidateAiGeneration()
  const revision = formRevision
  const reportId = row.id
  const controller = new AbortController()
  formLoadController = controller
  detailDialogVisible.value = false
  isEdit.value = true
  editingReportId.value = reportId
  activeTab.value = 'basic'
  currentRow.value = { ...row }
  resetForm()
  formLoading.value = true
  formDialogVisible.value = true
  const isCurrent = () => revision === formRevision && formDialogVisible.value && String(editingReportId.value) === String(reportId)
  try {
    const response = await eightDReportApi.getReportById(reportId, { signal: controller.signal })
    if (!isCurrent()) return
    const data = parseResponseData(response)
    if (!data || typeof data !== 'object' || String(data.id) !== String(reportId)) throw new Error('报告详情身份不一致，请重新加载')
    Object.keys(formData).forEach(key => {
      if (key.endsWith('Str')) return
      if (data[key] !== undefined) formData[key] = data[key]
    })
    // 数组字段转为文本
    formData.d1TeamMembersStr = Array.isArray(data.d1TeamMembers) ? data.d1TeamMembers.join('\n') : (data.d1TeamMembers || '')
    formData.d3ContainmentActionsStr = Array.isArray(data.d3ContainmentActions) ? data.d3ContainmentActions.join('\n') : (data.d3ContainmentActions || '')
    formData.d4ContributingFactorsStr = Array.isArray(data.d4ContributingFactors) ? data.d4ContributingFactors.join('\n') : (data.d4ContributingFactors || '')
    formData.d5CorrectiveActionsStr = Array.isArray(data.d5CorrectiveActions) ? data.d5CorrectiveActions.join('\n') : (data.d5CorrectiveActions || '')
    formData.d7PreventiveActionsStr = Array.isArray(data.d7PreventiveActions) ? data.d7PreventiveActions.join('\n') : (data.d7PreventiveActions || '')

    // 附件数组解析
    try { formData.d3Attachments = typeof data.d3Attachments === 'string' ? JSON.parse(data.d3Attachments) : (data.d3Attachments || []) } catch { formData.d3Attachments = [] }
    try { formData.d5Attachments = typeof data.d5Attachments === 'string' ? JSON.parse(data.d5Attachments) : (data.d5Attachments || []) } catch { formData.d5Attachments = [] }
    try { formData.d6Attachments = typeof data.d6Attachments === 'string' ? JSON.parse(data.d6Attachments) : (data.d6Attachments || []) } catch { formData.d6Attachments = [] }
    currentRow.value = { ...row, ...data }
    formReady.value = true
  } catch (error) {
    if (isCurrent()) {
      formLoadError.value = getApiErrorMessage(error, '获取报告详情失败')
      ElMessage.error(formLoadError.value)
    }
  } finally {
    if (isCurrent()) {
      formLoading.value = false
      formLoadController = null
    }
  }
}
const submitForm = async () => {
  if (submitLoading.value || !formReady.value || !formDialogVisible.value) return
  const revision = formRevision
  const reportId = editingReportId.value
  const editing = isEdit.value
  const snapshot = JSON.parse(JSON.stringify(formData))
  const isCurrent = () => revision === formRevision && formDialogVisible.value && isEdit.value === editing &&
    String(editingReportId.value) === String(reportId)
  submitLoading.value = true
  try {
    if (formRef.value) {
      try { await formRef.value.validate() }
      catch {
        if (isCurrent()) { activeTab.value = 'basic'; ElMessage.warning('请完善基本信息中的必填项') }
        return
      }
    }
    if (!isCurrent()) return
    const submitData = { ...snapshot }
    // 文本转数组
    for (const field of ['d1TeamMembers', 'd3ContainmentActions', 'd4ContributingFactors', 'd5CorrectiveActions', 'd7PreventiveActions']) {
      submitData[field] = snapshot[`${field}Str`] ? snapshot[`${field}Str`].split('\n').map(value => value.trim()).filter(Boolean) : []
    }
    // 移除文本编辑辅助字段
    delete submitData.d1TeamMembersStr
    delete submitData.d3ContainmentActionsStr
    delete submitData.d4ContributingFactorsStr
    delete submitData.d5CorrectiveActionsStr
    delete submitData.d7PreventiveActionsStr
    delete submitData.status
    delete submitData.currentPhase
    for (let phase = 1; phase <= 8; phase++) {
      const field = `d${phase}CompletedAt`
      if (!submitData[field]) delete submitData[field]
    }
    // 自动标记步骤完成时间
    const now = dayjs().format('YYYY-MM-DD HH:mm:ss')
    if (!firstStageApproved.value) {
      if (submitData.d1TeamLeader && !submitData.d1CompletedAt) submitData.d1CompletedAt = now
      if (submitData.d2ProblemDescription && !submitData.d2CompletedAt) submitData.d2CompletedAt = now
      if (submitData.d3ContainmentActions?.length && !submitData.d3CompletedAt) submitData.d3CompletedAt = now
    }
    if (!secondStageApproved.value) {
      if (submitData.d4RootCause && !submitData.d4CompletedAt) submitData.d4CompletedAt = now
      if (submitData.d5CorrectiveActions?.length && !submitData.d5CompletedAt) submitData.d5CompletedAt = now
      if (submitData.d6ImplementationResults && !submitData.d6CompletedAt) submitData.d6CompletedAt = now
      if (submitData.d7PreventiveActions?.length && !submitData.d7CompletedAt) submitData.d7CompletedAt = now
    }
    if (submitData.d8Summary && !submitData.d8CompletedAt) submitData.d8CompletedAt = now
    if (editing) {
      await eightDReportApi.updateReport(reportId, submitData)
    } else {
      await eightDReportApi.createReport(submitData)
    }
    if (!isCurrent()) return
    ElMessage.success(editing ? '更新成功' : '创建成功')
    formDialogVisible.value = false
    fetchData()
    fetchStatistics()
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, editing ? '更新失败' : '创建失败'))
  } finally {
    submitLoading.value = false
  }
}
const handleView = async (row) => {
  if (row?.id == null) return
  const request = ++detailRequest
  detailLoading.value = true
  detailDialogVisible.value = true
  try {
    const response = await eightDReportApi.getReportById(row.id)
    if (request !== detailRequest || !detailDialogVisible.value) return
    detailData.value = { ...row, ...parseResponseData(response, {}) }
    detailReady = true
    setCurrentItem(detailData.value)
    tableData.value = tableData.value.map(item => String(item.id) === String(row.id) ? { ...item, ...detailData.value } : item)
  } catch {
    if (request === detailRequest && detailDialogVisible.value) {
      ElMessage.error('获取详情失败')
      if (!detailReady) detailDialogVisible.value = false
    }
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}
const refreshAfterAction = async (id) => {
  await Promise.all([fetchData(), fetchStatistics()])
  if (detailDialogVisible.value && String(detailData.value?.id) === String(id)) {
    await handleView({ id })
  }
}
// ===================== 流程操作 =====================
const handleSubmitReview = async (row) => {
  if (detailActionLoading.value) return
  detailActionLoading.value = true
  try {
    await ElMessageBox.confirm('确定提交D1-D3初审吗？系统将校验必填项。', '提交初审', { type: 'warning' })
    await eightDReportApi.submitReview(row.id)
    ElMessage.success('已提交初审')
    await refreshAfterAction(row.id)
  } catch (error) {
    if (error !== 'cancel') {
      const msg = getApiErrorMessage(error, '提交初审失败')
      ElMessage.error(msg)
    }
  } finally { detailActionLoading.value = false }
}
const handleSubmitPhase2 = async (row) => {
  if (detailActionLoading.value) return
  detailActionLoading.value = true
  try {
    await ElMessageBox.confirm('确定提交D4-D7结案审核吗？系统将校验必填项。', '提交结案审核', { type: 'warning' })
    await eightDReportApi.submitPhase2Review(row.id)
    ElMessage.success('已提交结案审核')
    await refreshAfterAction(row.id)
  } catch (error) {
    if (error !== 'cancel') {
      const msg = getApiErrorMessage(error, '提交结案审核失败')
      ElMessage.error(msg)
    }
  } finally { detailActionLoading.value = false }
}
const handleComplete = async (row) => {
  if (detailActionLoading.value) return
  detailActionLoading.value = true
  try {
    await ElMessageBox.confirm('确定完成此8D报告吗？请确认D8总结已填写。', '完成报告', { type: 'warning' })
    await eightDReportApi.completeReport(row.id)
    ElMessage.success('8D报告已完成')
    await refreshAfterAction(row.id)
  } catch (error) {
    if (error !== 'cancel') {
      const msg = getApiErrorMessage(error, '完成报告失败')
      ElMessage.error(msg)
    }
  } finally { detailActionLoading.value = false }
}
const handleClose = async (row) => {
  if (detailActionLoading.value) return
  detailActionLoading.value = true
  try {
    await ElMessageBox.confirm('确定归档关闭此8D报告吗？归档后将不可再编辑。', '归档报告', { type: 'warning' })
    await eightDReportApi.closeReport(row.id)
    ElMessage.success('8D报告已归档')
    await refreshAfterAction(row.id)
  } catch (error) {
    if (error !== 'cancel') {
      const msg = getApiErrorMessage(error, '归档报告失败')
      ElMessage.error(msg)
    }
  } finally { detailActionLoading.value = false }
}
const handleReview = (row) => {
  if (submitLoading.value || row?.id == null) return
  detailDialogVisible.value = false
  currentRow.value = { ...row }
  reviewForm.approved = true
  reviewForm.comments = ''
  reviewDialogVisible.value = true
}
const submitReview = async () => {
  if (submitLoading.value || !reviewDialogVisible.value || currentRow.value?.id == null) return
  const reportId = currentRow.value.id
  const decision = { approved: reviewForm.approved, comments: reviewForm.comments }
  const isCurrent = () => reviewDialogVisible.value && String(currentRow.value?.id) === String(reportId)
  submitLoading.value = true
  try {
    await eightDReportApi.reviewReport(reportId, decision)
    if (!isCurrent()) return
    ElMessage.success(decision.approved ? '审核通过' : '已驳回')
    reviewDialogVisible.value = false
    fetchData()
    fetchStatistics()
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '审核失败'))
  } finally {
    submitLoading.value = false
  }
}
const handleDelete = async (row) => {
  if (detailActionLoading.value) return
  detailActionLoading.value = true
  try {
    await ElMessageBox.confirm('确定删除这条8D报告吗？', '提示', { type: 'warning' })
    await eightDReportApi.deleteReport(row.id)
    ElMessage.success('删除成功')
    if (detailDialogVisible.value && String(detailData.value?.id) === String(row.id)) detailDialogVisible.value = false
    fetchData()
    fetchStatistics()
  } catch (error) {
    if (error !== 'cancel') ElMessage.error('删除失败')
  } finally { detailActionLoading.value = false }
}
const handleSearch = () => {
  pagination.current = 1
  fetchData()
}
const handleReset = () => {
  searchForm.keyword = ''
  searchForm.status = ''
  searchForm.priority = ''
  dateRange.value = []
  pagination.current = 1
  fetchData()
}
// ===================== 辅助方法 =====================
const isOverdue = (row) => {
  if (!row.targetCloseDate) return false
  if (['completed', 'closed'].includes(row.status)) return false
  return dayjs().isAfter(dayjs(row.targetCloseDate))
}
const canEditReport = (row) => ['draft', 'in_progress'].includes(row?.status)
const getPriorityType = (p) => ({ low: 'info', medium: '', high: 'warning', critical: 'danger' }[p] || 'info')
const getPriorityLabel = (p) => ({ low: '低', medium: '中', high: '高', critical: '紧急' }[p] || p)
const getStatusType = (s) => ({ draft: 'info', in_progress: 'warning', review: '', completed: 'success', closed: 'info' }[s] || 'info')
const getStatusLabel = (s) => ({ draft: '草稿', in_progress: '进行中', review: '待审核', completed: '已完成', closed: '已关闭' }[s] || s)
const getPhaseType = (p) => ({ draft: 'info', d1_d3: 'warning', d4_d7: '', d8: 'success', completed: 'success', closed: 'info' }[p] || 'info')
const getPhaseLabel = (p) => ({ draft: '草稿', d1_d3: 'D1-D3', d4_d7: 'D4-D7', d8: 'D8总结', completed: '已完成', closed: '已归档' }[p] || p || '-')
const getPhaseStep = (phase) => {
  const map = { draft: 0, d1_d3: 1, d4_d7: 3, d8: 5, completed: 6, closed: 6 }
  return map[phase] || 0
}
const getProgress = (row) => {
  let count = 0
  if (row.d1CompletedAt) count++
  if (row.d2CompletedAt) count++
  if (row.d3CompletedAt) count++
  if (row.d4CompletedAt) count++
  if (row.d5CompletedAt) count++
  if (row.d6CompletedAt) count++
  if (row.d7CompletedAt) count++
  if (row.d8CompletedAt) count++
  return Math.round(count / 8 * 100)
}
const getProgressColor = (row) => {
  const p = getProgress(row)
  if (p >= 100) return 'var(--color-success)'
  if (p >= 50) return 'var(--color-primary)'
  return 'var(--color-warning)'
}
onMounted(() => {
  fetchData()
  fetchStatistics()
  fetchUsers()
  fetchNcpList()
})
const refreshBatchData = () => Promise.all([fetchData(), fetchStatistics()])
const batchReviewFields = [{ key: 'comments', label: '审核意见', type: 'textarea' }]
const batchActions = [
  { key: 'submit-review', label: '提交初审', type: 'warning', permission: 'quality:8d:update', canRun: row => ['draft', 'in_progress'].includes(row.status) && ['draft', 'd1_d3'].includes(row.currentPhase), execute: row => eightDReportApi.submitReview(row.id) },
  { key: 'submit-phase2', label: '提交结案', type: 'warning', permission: 'quality:8d:update', canRun: row => row.status === 'in_progress' && row.currentPhase === 'd4_d7', execute: row => eightDReportApi.submitPhase2Review(row.id) },
  { key: 'approve', label: '审核通过', type: 'success', permission: 'quality:8d:approve', canRun: row => row.status === 'review', fields: batchReviewFields, execute: (row, values) => eightDReportApi.reviewReport(row.id, { approved: true, comments: values.comments || '' }) },
  { key: 'reject', label: '审核退回', type: 'warning', permission: 'quality:8d:approve', canRun: row => row.status === 'review', fields: batchReviewFields, execute: (row, values) => eightDReportApi.reviewReport(row.id, { approved: false, comments: values.comments || '' }) },
  { key: 'complete', label: '完成', type: 'success', permission: 'quality:8d:update', canRun: row => row.currentPhase === 'd8' && row.status === 'in_progress', execute: row => eightDReportApi.completeReport(row.id) },
  { key: 'close', label: '归档', type: 'info', permission: 'quality:8d:update', canRun: row => row.status === 'completed', execute: row => eightDReportApi.closeReport(row.id) },
  { key: 'delete', label: '删除', type: 'danger', permission: 'quality:8d:delete', canRun: row => row.status === 'draft', execute: row => eightDReportApi.deleteReport(row.id) }
]
</script>
<style scoped>
.search-container {
  margin-bottom: 16px;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
:deep(.el-table th) {
  background-color: var(--color-bg-hover);
  font-weight: 600;
}
.el-pagination {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}
:deep(.el-tabs__content) {
  padding: 20px;
}
:deep(.el-timeline-item__timestamp) {
  font-weight: 600;
  font-size: 14px;
}
/* 阶段进度指示器 */
.phase-indicator {
  margin-bottom: 20px;
  padding: 16px 20px;
  background: var(--color-bg-section);
  border-radius: var(--radius-sm);
}
/* 角色信息卡片 */
.role-card {
  display: flex;
  align-items: center;
  gap: 12px;
}
.role-card :deep(.el-card__body) {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
}
.role-icon {
  width: 40px;
  height: 40px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  flex-shrink: 0;
}
.role-info {
  flex: 1;
  min-width: 0;
}
.role-title {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-bottom: 2px;
}
.role-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 超期样式 */
.text-danger {
  color: var(--color-danger-text);
  font-weight: 600;
}
</style>
