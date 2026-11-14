<!--
/**
 * InspectionTemplates.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page template-container">
    <PageHeader title="检验模板" subtitle="检验项目模板与默认规则">
      <template #actions>
        <el-button type="success" :icon="Upload" @click="handleOpenImportDialog">
          导入检验记录单 (.docx)
        </el-button>
        <el-button type="primary" :icon="Plus" @click="handleCreate"> 新建模板 </el-button>
      </template>
    </PageHeader>

    <div
      style="
        margin-bottom: 16px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        background-color: var(--color-bg-base);
        padding: 12px 20px;
        border-radius: 4px;
        box-shadow: 0 1px 4px color-mix(in srgb, var(--ds-slate) 8%, transparent);
      "
    >
      <div style="font-size: 16px; font-weight: bold; color: var(--color-text-primary)">
        检验控制库
      </div>
      <el-radio-group v-model="viewType" size="default">
        <el-radio-button value="templates">检验模板</el-radio-button>
        <el-radio-button value="aql">AQL 抽样规则</el-radio-button>
      </el-radio-group>
    </div>
    <!-- 检验模板页面 -->
    <div v-show="viewType === 'templates'">
      <FinanceQueryCard
        :model="{ keyword: searchKeyword, inspectionType: typeFilter, status: statusFilter }"
        :loading="loading"
        @search="handleSearch"
        @reset="handleRefresh"
      >
        <template #basic>
          <el-form-item label="关键字">
            <el-input v-model="searchKeyword" placeholder="请输入模板名称/编号" clearable>
              <template #prefix>
                <el-icon><Search /></el-icon>
              </template>
            </el-input>
          </el-form-item>
        </template>
        <template #advanced>
          <el-form-item label="检验类型">
            <el-select v-model="typeFilter" placeholder="全部类型" clearable @change="handleSearch">
              <el-option label="来料检验" value="incoming" />
              <el-option label="过程检验" value="process" />
              <el-option label="成品检验" value="final" />
              <el-option label="首件检验" value="first_article" />
            </el-select>
          </el-form-item>
          <el-form-item label="状态">
            <el-select
              v-model="statusFilter"
              placeholder="全部状态"
              clearable
              @change="handleSearch"
            >
              <el-option label="启用" value="active" />
              <el-option label="停用" value="inactive" />
              <el-option label="草稿" value="draft" />
            </el-select>
          </el-form-item>
        </template>
      </FinanceQueryCard>
      <el-card class="data-card journal-card">
        <template #header>
          <div class="card-header">
            <span>检验模板管理</span>
          </div>
        </template>
        <!-- 模板列表 -->
        <BusinessTable
          ref="tableRef"
          title="检验模板管理"
          :loading="loading"
          :batch-actions="batchActions"
          :batch-loading="operationLoading || importSubmitting || savingStandard"
          :batch-refresh="fetchData"
          :data="templateList"
          border
          class="table-row-click w-full mt-md"
          v-loading="loading"
          @row-open="
            (row, column, event) => handleTableRowView(row, column, event, () => handleView(row))
          "
        >
          <el-table-column prop="templateCode" label="模板编号" min-width="100" />
          <el-table-column prop="templateName" label="模板名称" min-width="150" />
          <el-table-column prop="inspectionType" label="检验类型" min-width="100">
            <template #default="scope">
              {{ getInspectionTypeText(scope.row.inspectionType) }}
            </template>
          </el-table-column>
          <el-table-column prop="materialType" label="适用物料" min-width="120">
            <template #default="scope">
              <el-tag v-if="isGeneralTemplate(scope.row)" type="success">
                {{ getInspectionTypePrefix(scope.row.inspectionType) }}通用模板
              </el-tag>
              <span v-else>{{ getTableMaterialCodes(scope.row) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="itemsCount" label="检验项数量" min-width="100">
            <template #default="scope">
              {{ getItemsCount(scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="version" label="版本" min-width="80" />
          <el-table-column prop="isDefault" label="默认" min-width="80">
            <template #default="scope">
              <el-tag v-if="scope.row.isDefault" type="warning">默认</el-tag>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column prop="priority" label="优先级" min-width="80">
            <template #default="scope">{{ scope.row.priority || 100 }}</template>
          </el-table-column>
          <el-table-column prop="status" label="状态" min-width="80">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)">
                {{ getStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="createdBy" label="创建人" min-width="100">
            <template #default="scope">
              {{ getUserRealName(scope.row.createdBy) }}
            </template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" min-width="120">
            <template #default="scope">
              {{ formatDate(scope.row.createdAt) }}
            </template>
          </el-table-column>
          <template #actions="scope">
            <el-button
              v-if="scope.row.status !== 'active'"
              size="small"
              type="primary"
              @click="handleEdit(scope.row)"
              v-permission="'quality:templates:update'"
            >
              编辑
            </el-button>
            <el-button
              v-if="scope.row.status === 'inactive' || scope.row.status === 'draft'"
              size="small"
              type="primary"
              @click="handleActivate(scope.row)"
              v-permission="'quality:templates:update'"
            >
              启用
            </el-button>
            <el-button
              v-if="scope.row.status === 'active'"
              size="small"
              type="danger"
              @click="handleDropdownCommand('deactivate', scope.row)"
              v-permission="'quality:templates:update'"
            >
              停用
            </el-button>
            <el-button
              size="small"
              type="primary"
              @click="handleDropdownCommand('copy', scope.row)"
              v-permission="'quality:templates:create'"
            >
              复制
            </el-button>
            <el-button
              v-if="scope.row.status === 'inactive' || scope.row.status === 'draft'"
              size="small"
              type="danger"
              @click="handleDropdownCommand('delete', scope.row)"
              v-permission="'quality:templates:delete'"
            >
              删除
            </el-button>
          </template>
        </BusinessTable>

        <!-- 分页 -->
        <div class="pagination-container">
          <el-pagination
            v-model:current-page="currentPage"
            v-model:page-size="pageSize"
            :page-sizes="PAGE_SIZE_OPTIONS"
            :small="false"
            :disabled="false"
            :background="true"
            layout="total, sizes, prev, pager, next, jumper"
            :total="Math.max(total, 0)"
            @size-change="handleSizeChange"
            @current-change="handleCurrentChange"
          />
        </div>
      </el-card>
      <!-- 创建/编辑模板对话框 -->
      <AppDialog
        v-model="dialogVisible"
        :title="isEdit ? '编辑检验模板' : '新建检验模板'"
        mode="form"
        width="1050px"
      >
        <el-form ref="formRef" :model="form" :rules="rules" label-width="100px">
          <el-form-item label="模板编号" prop="templateCode">
            <el-input
              v-model="form.templateCode"
              placeholder="请输入模板编号"
              maxlength="50"
              show-word-limit
            />
          </el-form-item>

          <!-- 第一行：检验类型、模板名称、通用模板 -->
          <el-row :gutter="16">
            <el-col :span="8">
              <el-form-item label="检验类型" prop="inspectionType">
                <el-select
                  v-model="form.inspectionType"
                  placeholder="请选择检验类型"
                  class="w-full inspection-type-select"
                >
                  <el-option label="来料检验" value="incoming" />
                  <el-option label="过程检验" value="process" />
                  <el-option label="成品检验" value="final" />
                  <el-option label="首件检验" value="first_article" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="10">
              <el-form-item label="模板名称" prop="templateName">
                <el-input v-model="form.templateName" placeholder="请输入模板名称" />
              </el-form-item>
            </el-col>
            <el-col :span="6">
              <el-form-item label="通用模板">
                <div style="display: flex; align-items: center; gap: 12px; height: 32px">
                  <el-checkbox v-model="form.isGeneral" @change="handleGeneralChange"
                    >设为通用模板</el-checkbox
                  >
                  <el-switch
                    v-if="form.isGeneral"
                    v-model="form.isDefault"
                    active-text="默认"
                    inactive-text="普通"
                    inline-prompt
                  />
                </div>
              </el-form-item>
            </el-col>
          </el-row>

          <!-- 第二行：优先级、适用物料、版本 -->
          <el-row :gutter="16">
            <el-col :span="6">
              <el-form-item label="优先级" prop="priority">
                <el-input-number
                  v-model="form.priority"
                  :min="1"
                  :max="999"
                  :step="1"
                  class="w-full"
                  style="width: 100%"
                />
              </el-form-item>
            </el-col>
            <el-col :span="11">
              <el-form-item label="适用物料" prop="materialTypes">
                <div
                  v-if="!form.isGeneral"
                  class="material-picker-trigger"
                  title="双击打开物料选择弹窗"
                  @dblclick.stop="openMaterialPicker('form')"
                >
                  <el-select
                    v-model="form.materialTypes"
                    placeholder="双击弹窗选择或输入搜索"
                    filterable
                    remote
                    multiple
                    collapse-tags
                    collapse-tags-tooltip
                    :max-collapse-tags="2"
                    :reserve-keyword="true"
                    :remote-method="debouncedSearchMaterials"
                    :loading="loadingMaterials"
                    @change="handleMaterialChange"
                    @focus="handleMaterialSelectFocus"
                    class="w-full"
                    popper-class="material-select-popper"
                  >
                    <el-option
                      v-for="item in materialsList"
                      :key="item.value"
                      :label="item.code"
                      :value="item.value"
                      :disabled="!isEdit && Boolean(getFormMaterialOccupiedInfo(item.value))"
                    >
                      <div class="flex items-center justify-between w-full">
                        <span
                          >{{ item.code }}
                          <small
                            style="
                              margin-left: 8px;
                              color: var(--color-text-muted);
                              font-size: 12px;
                            "
                            >{{ item.name }}</small
                          ></span
                        >
                        <el-tag
                          v-if="getFormMaterialOccupiedInfo(item.value)"
                          type="warning"
                          size="small"
                          effect="plain"
                        >
                          已有: {{ getFormMaterialOccupiedInfo(item.value).templateCode }}
                        </el-tag>
                      </div>
                    </el-option>
                  </el-select>
                </div>
                <el-alert
                  v-if="!isEdit && duplicateMaterialWarning"
                  :title="duplicateMaterialWarning"
                  type="warning"
                  :closable="false"
                  show-icon
                  class="mt-xs"
                />
                <el-input v-else value="通用模板（适用于全部物料）" disabled />
              </el-form-item>
            </el-col>
            <el-col :span="7">
              <el-form-item label="版本" prop="version">
                <el-input v-model="form.version" placeholder="请输入版本号" />
              </el-form-item>
            </el-col>
          </el-row>

          <!-- 描述与 AQL 抽样设置 -->
          <el-row :gutter="16">
            <el-col :span="17">
              <el-form-item label="描述" prop="description">
                <el-input
                  v-model="form.description"
                  type="textarea"
                  :rows="2"
                  placeholder="请输入模板描述"
                />
              </el-form-item>
            </el-col>
            <el-col :span="7">
              <el-form-item label="AQL抽样">
                <div style="display: flex; flex-direction: column; gap: 8px; width: 100%">
                  <el-switch v-model="form.isAql" active-text="启用" inactive-text="关闭" />
                  <el-select
                    v-if="form.isAql"
                    v-model="form.aqlLevel"
                    placeholder="选择 AQL 级别"
                    class="w-full"
                    size="small"
                  >
                    <el-option
                      v-for="level in aqlLevelOptions"
                      :key="level"
                      :label="'AQL ' + level"
                      :value="String(level)"
                    />
                  </el-select>
                </div>
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="检验项目" prop="items">
            <div class="items-container">
              <div class="items-header">
                <h3>检验项目列表</h3>
                <el-button
                  type="primary"
                  @click="addItem"
                  v-permission="isEdit ? 'quality:templates:update' : 'quality:templates:create'"
                >
                  添加检验项
                </el-button>
              </div>

              <div class="table-wrapper">
                <div class="table-container">
                  <el-table
                    :data="form.items"
                    border
                    class="w-full"
                    table-layout="fixed"
                    size="small"
                  >
                    <el-table-column type="index" width="50" label="序号" />
                    <el-table-column prop="itemName" label="项目" width="130">
                      <template #default="scope">
                        <el-input
                          v-model="scope.row.itemName"
                          placeholder="请输入检验项目名称"
                          size="small"
                          @input="
                            () => {
                              if (scope.row.reuseItemId) {
                                scope.row.reuseItemId = null;
                              }
                            }
                          "
                        />
                      </template>
                    </el-table-column>
                    <el-table-column prop="standard" label="检验要求/标准" width="220">
                      <template #default="scope">
                        <div class="standard-input-group">
                          <el-input
                            v-model="scope.row.standard"
                            placeholder="请输入检验要求/标准"
                            size="small"
                            class="standard-input"
                          />
                          <el-button
                            type="primary"
                            size="small"
                            @click="openStandardSelector(scope.$index)"
                            class="standard-button"
                          >
                            选择
                          </el-button>
                        </div>
                      </template>
                    </el-table-column>
                    <el-table-column prop="method" label="检测方法" width="120">
                      <template #default="scope">
                        <el-input
                          v-model="scope.row.method"
                          placeholder="请输入检测方法"
                          size="small"
                        />
                      </template>
                    </el-table-column>
                    <el-table-column prop="dimensionValue" label="标准尺寸" width="80">
                      <template #default="scope">
                        <el-input
                          v-model.number="scope.row.dimensionValue"
                          placeholder="可选"
                          size="small"
                          type="number"
                          :step="0.001"
                        />
                      </template>
                    </el-table-column>
                    <el-table-column prop="toleranceUpper" label="上公差(+)" width="80">
                      <template #default="scope">
                        <el-input
                          v-model.number="scope.row.toleranceUpper"
                          placeholder="可选"
                          size="small"
                          type="number"
                          :step="0.001"
                        />
                      </template>
                    </el-table-column>
                    <el-table-column prop="toleranceLower" label="下公差(-)" width="80">
                      <template #default="scope">
                        <el-input
                          v-model.number="scope.row.toleranceLower"
                          placeholder="可选"
                          size="small"
                          type="number"
                          :step="0.001"
                        />
                      </template>
                    </el-table-column>
                    <el-table-column
                      label="操作"
                      min-width="80"
                      fixed="right"
                      align="left"
                      header-align="left"
                      class-name="operation-column"
                      header-class-name="operation-column-header"
                    >
                      <template #default="scope">
                        <el-button
                          size="small"
                          type="danger"
                          @click="removeItem(scope.$index)"
                          v-permission="
                            isEdit ? 'quality:templates:update' : 'quality:templates:create'
                          "
                        >
                          删除
                        </el-button>
                      </template>
                    </el-table-column>
                  </el-table>
                </div>
              </div>
            </div>
          </el-form-item>
        </el-form>

        <template #footer>
          <span class="dialog-footer">
            <el-button @click="dialogVisible = false">取消</el-button>
            <el-button
              v-permission="isEdit ? 'quality:templates:update' : 'quality:templates:create'"
              type="primary"
              :disabled="!isEdit && Boolean(duplicateMaterialWarning)"
              @click="submitForm"
              >确认</el-button
            >
          </span>
        </template>
      </AppDialog>
      <!-- 查看模板详情对话框 -->
      <AppDialog
        v-model="viewDialogVisible"
        title="检验模板详情"
        mode="view"
        content-width="wide"
        :detail-navigation="inspectionTemplateViewNavigation"
        :detail-source="tableRef"
        :detail-record="currentTemplate"
        :loading="viewLoading"
        :detail-loading="operationLoading || dialogVisible"
        @closed="!viewDialogVisible && (currentTemplate = null)"
      >
        <el-descriptions :column="2" border>
          <el-descriptions-item label="模板编号">{{
            currentTemplate?.templateCode || currentTemplate?.template_code || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="模板名称">{{
            currentTemplate?.templateName
          }}</el-descriptions-item>
          <el-descriptions-item label="检验类型">{{
            getInspectionTypeText(currentTemplate?.inspectionType)
          }}</el-descriptions-item>
          <el-descriptions-item label="适用物料">
            <el-tag v-if="isGeneralTemplate(currentTemplate)" type="success">
              {{ getInspectionTypePrefix(currentTemplate?.inspectionType) }}通用模板
            </el-tag>
            <span v-else>{{
              getMultipleMaterialCodes(
                currentTemplate?.materialTypes || [currentTemplate?.materialType],
                currentTemplate
              )
            }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="版本">{{ currentTemplate?.version }}</el-descriptions-item>
          <el-descriptions-item label="默认兜底">
            <el-tag v-if="currentTemplate?.isDefault" type="warning">默认模板</el-tag>
            <el-tag v-else type="info">普通模板</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="优先级">{{
            currentTemplate?.priority || 100
          }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(currentTemplate?.status)">
              {{ getStatusText(currentTemplate?.status) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="AQL抽样">
            <el-tag v-if="currentTemplate?.isAql" type="success"
              >已启用 (AQL {{ currentTemplate?.aqlLevel }})</el-tag
            >
            <el-tag v-else type="info">未启用</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="创建人">{{
            getUserRealName(currentTemplate?.created_by)
          }}</el-descriptions-item>
          <el-descriptions-item label="创建时间">{{
            formatDate(currentTemplate?.createdAt)
          }}</el-descriptions-item>
          <el-descriptions-item label="描述" :span="2">{{
            currentTemplate?.description || '-'
          }}</el-descriptions-item>
        </el-descriptions>

        <div class="template-items" v-if="currentTemplate?.items?.length">
          <h3>检验项目列表</h3>
          <div class="table-container">
            <el-table :data="currentTemplate.items" border>
              <el-table-column type="index" width="50" label="序号" />
              <el-table-column label="项目" min-width="120">
                <template #default="scope">
                  {{ scope.row.itemName || scope.row.item_name || '-' }}
                </template>
              </el-table-column>
              <el-table-column prop="standard" label="检验要求/标准" min-width="180" />
              <el-table-column label="检测方法" min-width="130">
                <template #default="scope">
                  {{
                    scope.row.method ||
                    scope.row.inspection_method ||
                    scope.row.inspectionMethod ||
                    '-'
                  }}
                </template>
              </el-table-column>
              <el-table-column label="标准尺寸" width="100">
                <template #default="scope">
                  {{ scope.row.dimensionValue ?? scope.row.dimension_value ?? '-' }}
                </template>
              </el-table-column>
              <el-table-column label="公差范围" width="120">
                <template #default="scope">
                  <span
                    v-if="
                      scope.row.toleranceUpper ||
                      scope.row.tolerance_upper ||
                      scope.row.toleranceLower ||
                      scope.row.tolerance_lower
                    "
                  >
                    +{{ scope.row.toleranceUpper ?? scope.row.tolerance_upper ?? 0 }} / -{{
                      Math.abs(scope.row.toleranceLower ?? scope.row.tolerance_lower ?? 0)
                    }}
                  </span>
                  <span v-else>-</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </div>
      </AppDialog>
      <!-- 检验标准选择对话框 -->
      <AppDialog
        v-model="standardSelectorVisible"
        :loading="loadingStandards"
        title="选择检验标准"
        mode="form"
        wide
      >
        <div class="standard-search-form">
          <el-row :gutter="16">
            <el-col :span="8">
              <el-input
                v-model="standardSearch.keyword"
                placeholder="输入项目名称或标准"
                clearable
                @keyup.enter="searchStandards"
              >
                <template #prefix>
                  <el-icon><Search /></el-icon>
                </template>
              </el-input>
            </el-col>
            <el-col :span="6">
              <el-input v-model="standardSearch.method" placeholder="检测方法" clearable />
            </el-col>
            <el-col :span="10">
              <el-button type="primary" @click="searchStandards">
                <el-icon><Search /></el-icon>查询
              </el-button>
              <el-button @click="resetStandardSearch">
                <el-icon><Refresh /></el-icon>重置
              </el-button>
              <el-button
                v-permission="'quality:templates:create'"
                type="success"
                @click="openAddStandardDialog"
              >
                <el-icon><Plus /></el-icon>添加标准
              </el-button>
            </el-col>
          </el-row>
        </div>
        <div class="table-container">
          <el-table
            :data="reusableStandards"
            border
            class="w-full mt-md"
            height="400px"
            :aria-busy="loadingStandards"
            @row-dblclick="selectStandard"
          >
            <el-table-column type="index" width="50" label="序号" />
            <el-table-column prop="itemName" label="项目" min-width="120" />
            <el-table-column prop="standard" label="检验要求/标准" min-width="180" />
            <el-table-column prop="method" label="检测方法" min-width="130" />
            <el-table-column prop="dimensionValue" label="标准尺寸" width="90">
              <template #default="scope">
                {{ scope.row.dimensionValue ?? scope.row.dimension_value ?? '-' }}
              </template>
            </el-table-column>
            <el-table-column prop="tolerance" label="公差" width="100">
              <template #default="scope">
                <span v-if="scope.row.toleranceUpper || scope.row.toleranceLower">
                  +{{ scope.row.toleranceUpper || 0 }}/-{{
                    Math.abs(scope.row.toleranceLower) || 0
                  }}
                </span>
                <span v-else>-</span>
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              min-width="100"
              fixed="right"
              align="left"
              header-align="left"
              class-name="operation-column"
              header-class-name="operation-column-header"
            >
              <template #default="scope">
                <div class="table-actions">
                  <el-button size="small" type="primary" @click="selectStandard(scope.row)">
                    <el-icon><Check /></el-icon> 选择
                  </el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </AppDialog>
      <!-- 选择物料对话框：与 BOM 新增页的物料编码使用同一套双击选择方案 -->
      <AppDialog
        v-model="materialPickerVisible"
        :loading="pickerLoading"
        title="选择物料"
        mode="form"
        width="880px"
        @opened="onMaterialPickerOpened"
      >
        <div class="material-picker-content">
          <div class="flex items-center justify-between gap-12 mb-12">
            <div class="flex items-center gap-8 flex-1">
              <el-input
                ref="pickerInputRef"
                v-model="pickerSearchKeyword"
                placeholder="请输入物料编码或品名定位相关物料"
                clearable
                style="max-width: 320px"
                @keyup.enter="handlePickerSearch"
                @clear="handlePickerSearch"
              >
                <template #prefix>
                  <el-icon><Search /></el-icon>
                </template>
              </el-input>
              <el-button
                type="primary"
                :icon="Search"
                :loading="pickerLoading"
                @click="handlePickerSearch"
              >
                定位 / 查询
              </el-button>
              <el-button @click="handlePickerReset">重置</el-button>
            </div>
            <div class="text-xs text-danger flex items-center gap-4">
              <span>注：勾选后可多选；已添加物料会自动勾选，双击行可快速选择</span>
              <el-checkbox v-model="pickerOnlyUnconfigured" class="ml-md" size="small">
                仅看未配置模板物料
              </el-checkbox>
            </div>
          </div>

          <el-table
            ref="pickerTableRef"
            :data="pickerDisplayedTableData"
            row-key="id"
            border
            stripe
            height="380"
            highlight-current-row
            :aria-busy="pickerLoading"
            empty-text="暂无匹配物料"
            @selection-change="handlePickerSelectionChange"
            @current-change="handlePickerCurrentRowChange"
            @row-dblclick="handlePickerConfirmRow"
          >
            <el-table-column
              type="selection"
              width="52"
              align="center"
              reserve-selection
              :selectable="isPickerRowSelectable"
            />
            <el-table-column label="模板状态" width="155" align="center">
              <template #default="{ row }">
                <el-tooltip
                  v-if="getPickerMaterialOccupiedInfo(row.id)"
                  :content="`已生效模板: ${getPickerMaterialOccupiedInfo(row.id).templateName} (${getPickerMaterialOccupiedInfo(row.id).templateCode})`"
                  placement="top"
                >
                  <el-tag type="warning" size="small" effect="plain" class="cursor-pointer">
                    已有: {{ getPickerMaterialOccupiedInfo(row.id).templateCode }}
                  </el-tag>
                </el-tooltip>
                <el-tag v-else type="success" size="small" effect="plain"> 未配置 </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="code" label="编码" width="170" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="font-weight-700 text-primary">{{ row.code }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="name" label="品名" min-width="180" show-overflow-tooltip />
            <el-table-column prop="specs" label="规格" min-width="180" show-overflow-tooltip>
              <template #default="{ row }">
                <span>{{ row.specs || row.specification || '-' }}</span>
              </template>
            </el-table-column>
            <el-table-column
              prop="unitName"
              label="单位"
              width="70"
              align="center"
              show-overflow-tooltip
            >
              <template #default="{ row }">
                <span>{{ row.unitName || row.unit || '-' }}</span>
              </template>
            </el-table-column>
          </el-table>

          <div class="flex items-center justify-between mt-12">
            <div class="text-xs text-muted">
              共 {{ pickerTotal }} 条相关物料（按编码顺序排列），已选
              {{ pickerSelectedIds.length }} 条
            </div>
            <el-pagination
              v-model:current-page="pickerPage"
              v-model:page-size="pickerPageSize"
              :page-sizes="PAGE_SIZE_OPTIONS"
              :total="pickerTotal"
              size="small"
              background
              layout="total, sizes, prev, pager, next"
              @size-change="fetchPickerMaterials"
              @current-change="fetchPickerMaterials"
            />
          </div>
        </div>

        <template #footer>
          <div class="flex justify-end gap-10">
            <el-button @click="materialPickerVisible = false">取消</el-button>
            <el-button
              type="primary"
              :disabled="pickerSelectedIds.length === 0"
              @click="handlePickerConfirmSelected"
            >
              确认选择（{{ pickerSelectedIds.length }}）
            </el-button>
          </div>
        </template>
      </AppDialog>
      <!-- 添加检验标准对话框 -->

      <!-- 添加检验标准对话框 -->
      <InspectionTemplateAddStandardDialog
        v-model:visible="addStandardDialogVisible"
        :new-standard-form="newStandardForm"
        :saving-standard="savingStandard"
        @update-field="(key, val) => { newStandardForm[key] = val }"
        @save="saveNewStandard"
      />

    </div>

    <!-- 导入检验记录单 (.docx) 对话框 -->
    <InspectionTemplateImportDialog
      v-model:visible="importDialogVisible"
      v-model:active-tab="importActiveTab"
      :import-loading="importLoading"
      :import-submitting="importSubmitting"
      :preset-docx-list="presetDocxList"
      :loading-presets="loadingPresets"
      :parsed-template-data="parsedTemplateData"
      :upload-file-list="uploadFileList"
      :import-duplicate-warning="importDuplicateWarning"
      :materials-list="materialsList"
      :loading-materials="loadingMaterials"
      @update-field="(key, val) => { if (parsedTemplateData) parsedTemplateData[key] = val }"
      @remove-item="(index) => parsedTemplateData?.items?.splice(index, 1)"
      @clear-parsed="parsedTemplateData = null"
      @file-change="handleFileUploadChange"
      @parse-preset="handleParsePreset"
      @direct-import="handleDirectImportPreset"
      @jump-existing="handleJumpToExistingTemplate"
      @open-picker="openMaterialPicker"
      @search-materials="debouncedSearchMaterials"
      @parsed-material-change="handleParsedMaterialChange"
      @material-focus="handleMaterialSelectFocus"
      @confirm-import="handleConfirmImport"
    />

    <!-- AQL抽样页面 -->
    <div v-if="viewType === 'aql'">
      <AQLStandards />
    </div>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { handleTableRowView } from '@/utils/tableRowView';
import AQLStandards from './AQLStandards.vue';
import InspectionTemplateAddStandardDialog from './components/InspectionTemplateAddStandardDialog.vue';
import InspectionTemplateImportDialog from './components/InspectionTemplateImportDialog.vue';
import {
  Search,
  Refresh,
  Plus,
  Check,
  Upload,
} from '@element-plus/icons-vue';
import { getInspectionTypeText, getInspectionTypePrefix } from '@/constants/inspection';
import { useInspectionTemplates } from './composables/useInspectionTemplates';

const {
  viewType,
  searchKeyword,
  typeFilter,
  statusFilter,
  loading,
  tableRef,
  templateList,
  currentPage,
  pageSize,
  total,
  materialsList,
  loadingMaterials,
  materialsMap,
  materialPickerVisible,
  pickerSearchKeyword,
  pickerTableData,
  pickerLoading,
  pickerTotal,
  pickerPage,
  pickerPageSize,
  pickerSelectedRow,
  pickerSelectedIds,
  pickerInputRef,
  pickerTableRef,
  debouncedSearchMaterials,
  handleMaterialSelectFocus,
  isPickerRowSelectable,
  openMaterialPicker,
  onMaterialPickerOpened,
  fetchPickerMaterials,
  handlePickerSearch,
  handlePickerReset,
  handlePickerSelectionChange,
  handlePickerCurrentRowChange,
  handlePickerConfirmRow,
  handlePickerConfirmSelected,
  getTableMaterialCodes,
  handleMaterialChange,
  handleParsedMaterialChange,
  pickerOnlyUnconfigured,
  getPickerMaterialOccupiedInfo,
  pickerDisplayedTableData,
  duplicateMaterialWarning,
  importDuplicateWarning,
  dialogVisible,
  viewDialogVisible,
  isEdit,
  currentTemplate,
  formRef,
  form,
  aqlLevelOptions,
  rules,
  standardSelectorVisible,
  reusableStandards,
  loadingStandards,
  standardSearch,
  addStandardDialogVisible,
  newStandardForm,
  savingStandard,
  fetchData,
  getUserRealName,
  getStatusType,
  getStatusText,
  isGeneralTemplate,
  getItemsCount,
  formatDate,
  handleSearch,
  handleRefresh,
  handleSizeChange,
  handleCurrentChange,
  handleCreate,
  handleEdit,
  handleView,
  inspectionTemplateViewNavigation,
  addItem,
  removeItem,
  submitForm,
  handleDropdownCommand,
  openStandardSelector,
  searchStandards,
  resetStandardSearch,
  selectStandard,
  handleActivate,
  openAddStandardDialog,
  saveNewStandard,
  handleGeneralChange,
  parsedTemplateData,
  importDialogVisible,
  importActiveTab,
  importLoading,
  importSubmitting,
  presetDocxList,
  loadingPresets,
  uploadFileList,
  handleOpenImportDialog,
  handleFileUploadChange,
  handleParsePreset,
  handleDirectImportPreset,
  handleConfirmImport,
  handleJumpToExistingTemplate,
  batchActions,
} = useInspectionTemplates();

defineExpose({
  materialsMap,
  pickerTableData,
  pickerSelectedRow,
  loadingMaterials,
  debouncedSearchMaterials,
  fetchData,
  templateList,
  loading,
  viewDialogVisible,
  currentTemplate,
  handleView,
});
</script>
<style scoped src="./inspectionTemplates.css"></style>
