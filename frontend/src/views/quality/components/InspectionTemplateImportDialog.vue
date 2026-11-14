<template>
    <AppDialog
      v-model="dialogOpen"
      title="导入检验记录单模板 (.docx)"
      mode="form"
      wide
      :close-on-click-modal="false"
    >
      <div class="docx-import-container">
        <el-tabs v-model="activeTabModel" class="import-tabs">
          <!-- 上传本地文档 Tab -->
          <el-tab-pane label="上传本地 Word 检验记录单" name="upload">
            <el-alert
              title="支持参考《3011001001自攻螺钉ST2.9x8检验记录单.docx》等规范 Word 表格，系统将自动提取零件名称、规格、物料编码、AQL 抽样方案与检验项目公差标准。"
              type="info"
              show-icon
              :closable="false"
              class="mb-base"
            />
            <el-upload
              action=""
              :auto-upload="false"
              :file-list="uploadFileList"
              :on-change="(file) => emit('file-change', file)"
              :limit="1"
              accept=".docx"
              class="docx-uploader"
            >
              <el-button type="primary" :icon="Upload">选择 Word 文件并解析</el-button>
              <template #tip>
                <span class="el-upload__tip">仅支持 .docx 格式</span>
              </template>
            </el-upload>
          </el-tab-pane>

          <!-- 系统预置标准文档 Tab -->
          <el-tab-pane label="系统规范预置检验单" name="presets">
            <div class="presets-intro mb-base">
              系统检测到以下标准检验记录单文档，可直接一键解析或快速导入入库：
            </div>
            <div v-loading="loadingPresets" class="preset-cards-grid">
              <el-card
                v-for="preset in presetDocxList"
                :key="preset.fileName"
                shadow="hover"
                class="preset-card"
              >
                <div class="preset-card-body">
                  <div class="preset-icon">
                    <el-icon :size="28" color="var(--color-primary)"><Document /></el-icon>
                  </div>
                  <div class="preset-info">
                    <div class="preset-title" :title="preset.fileName">{{ preset.fileName }}</div>
                    <div class="preset-meta">大小: {{ (preset.size / 1024).toFixed(1) }} KB</div>
                  </div>
                  <div class="preset-actions">
                    <el-button
                      size="small"
                      type="primary"
                      plain
                      :icon="View"
                      @click="emit('parse-preset', preset)"
                      :loading="importLoading"
                    >
                      解析预览
                    </el-button>
                    <el-button
                      size="small"
                      type="success"
                      :icon="Check"
                      @click="emit('direct-import', preset)"
                      :loading="importSubmitting"
                    >
                      一键导入
                    </el-button>
                  </div>
                </div>
              </el-card>
              <EmptyState
                v-if="presetDocxList.length === 0 && !loadingPresets"
                description="未在系统目录检测到预置 .docx 检验单文档"
                :image-size="80"
              />
            </div>
          </el-tab-pane>
        </el-tabs>

        <!-- 解析结果预览与确认区 -->
        <div v-if="parsedTemplateData" class="parsed-preview-box mt-lg" v-loading="importLoading">
          <div class="preview-header">
            <div class="preview-title">
              <el-icon color="var(--color-success)" class="mr-xs"><CircleCheckFilled /></el-icon>
              <span>解析结果预览与确认</span>
              <el-tag size="small" type="success" class="ml-sm">已自动匹配提取</el-tag>
            </div>

            <div v-if="importDuplicateWarning" class="mt-sm mb-xs w-full">
              <el-alert
                :title="importDuplicateWarning.message"
                type="warning"
                :closable="false"
                show-icon
              >
                <template #default>
                  <div class="mt-xs flex items-center gap-10">
                    <span>如需查看或调整已有模板，请点击：</span>
                    <el-button
                      type="primary"
                      link
                      size="small"
                      @click="emit('jump-existing', importDuplicateWarning.occupiedTemplate)"
                    >
                      查看已有模板 ({{ importDuplicateWarning.occupiedTemplate.templateCode }})
                    </el-button>
                  </div>
                </template>
              </el-alert>
            </div>
            <el-button size="small" text type="danger" @click="emit('clear-parsed')"
              >清除解析结果</el-button
            >
          </div>

          <el-form label-width="110px" class="mt-base">
            <el-form-item label="模板编号" required>
              <el-input
                :model-value="parsedTemplateData.templateCode"
                placeholder="请输入模板编号"
                maxlength="50"
                show-word-limit
                @update:model-value="emit('update-field', 'templateCode', $event)"
              />
            </el-form-item>

            <el-row :gutter="16">
              <el-col :span="12">
                <el-form-item label="模板名称" required>
                  <el-input
                    :model-value="parsedTemplateData.templateName"
                    placeholder="模板名称"
                    @update:model-value="emit('update-field', 'templateName', $event)"
                  />
                </el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="检验类型" required>
                  <el-select
                    :model-value="parsedTemplateData.inspectionType"
                    class="w-full inspection-type-select"
                    @update:model-value="emit('update-field', 'inspectionType', $event)"
                  >
                    <el-option label="来料检验" value="incoming" />
                    <el-option label="过程检验" value="process" />
                    <el-option label="成品检验" value="final" />
                    <el-option label="首件检验" value="first_article" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="4">
                <el-form-item label="版本号">
                  <el-input
                    :model-value="parsedTemplateData.version"
                    placeholder="1.0"
                    @update:model-value="emit('update-field', 'version', $event)"
                  />
                </el-form-item>
              </el-col>
            </el-row>

            <el-row :gutter="16">
              <el-col :span="16">
                <el-form-item label="适用物料">
                  <div
                    class="material-picker-trigger"
                    title="双击打开物料选择弹窗"
                    @dblclick.stop="emit('open-picker', 'parsed')"
                  >
                    <el-select
                      :model-value="parsedTemplateData.materialTypes"
                      placeholder="双击弹窗选择或输入搜索"
                      filterable
                      remote
                      multiple
                      collapse-tags
                      collapse-tags-tooltip
                      :max-collapse-tags="2"
                      :reserve-keyword="true"
                      :remote-method="(q) => emit('search-materials', q)"
                      :loading="loadingMaterials"
                      @update:model-value="emit('update-field', 'materialTypes', $event)"
                      @change="(val) => emit('parsed-material-change', val)"
                      @focus="emit('material-focus')"
                      class="w-full"
                    >
                      <el-option
                        v-for="item in materialsList"
                        :key="item.value"
                        :label="item.code"
                        :value="item.value"
                      >
                        <span>{{ item.code }}</span>
                        <span
                          style="margin-left: 8px; color: var(--color-text-muted); font-size: 12px"
                          >{{ item.name }}</span
                        >
                      </el-option>
                    </el-select>
                  </div>
                </el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="AQL 抽样">
                  <el-checkbox
                    :model-value="parsedTemplateData.isAql"
                    @update:model-value="emit('update-field', 'isAql', $event)"
                  >开启 AQL 规则</el-checkbox>
                  <el-input
                    v-if="parsedTemplateData.isAql"
                    :model-value="parsedTemplateData.aqlLevel"
                    placeholder="数值 AQL，如 0.65、1.0"
                    size="small"
                    style="margin-top: 6px"
                    @update:model-value="emit('update-field', 'aqlLevel', $event)"
                  />
                </el-form-item>
              </el-col>
            </el-row>

            <el-alert
              v-if="parsedTemplateData.samplingWarning"
              :title="parsedTemplateData.samplingWarning"
              type="warning"
              :closable="false"
              show-icon
            />
            <el-form-item label="描述/依据">
              <el-input
                :model-value="parsedTemplateData.description"
                type="textarea"
                :rows="2"
                @update:model-value="emit('update-field', 'description', $event)"
              />
            </el-form-item>
          </el-form>

          <!-- 检验项目明细表 -->
          <div class="preview-items-title">
            <span>检验项目明细 (共 {{ parsedTemplateData.items?.length || 0 }} 项)</span>
          </div>
          <el-table
            :data="parsedTemplateData.items"
            border
            size="small"
            max-height="320"
            class="w-full mt-sm"
          >
            <el-table-column type="index" label="序号" width="60" align="center" />
            <el-table-column prop="itemName" label="项目" min-width="120">
              <template #default="scope">
                <el-input v-model="scope.row.itemName" size="small" />
              </template>
            </el-table-column>
            <el-table-column prop="standard" label="检验要求/标准" min-width="200">
              <template #default="scope">
                <el-input v-model="scope.row.standard" size="small" />
              </template>
            </el-table-column>
            <el-table-column prop="method" label="检测方法" min-width="130">
              <template #default="scope">
                <el-input v-model="scope.row.method" size="small" />
              </template>
            </el-table-column>
            <el-table-column label="标准尺寸/公差" min-width="220">
              <template #default="scope">
                <div class="flex items-center gap-xs">
                  <el-input-number
                    v-model="scope.row.dimensionValue"
                    placeholder="基准"
                    :step="0.01"
                    size="small"
                    :controls="false"
                    style="width: 75px"
                  />
                  <span class="text-xs">+</span>
                  <el-input-number
                    v-model="scope.row.toleranceUpper"
                    placeholder="上差"
                    :step="0.01"
                    size="small"
                    :controls="false"
                    style="width: 60px"
                  />
                  <span class="text-xs">-</span>
                  <el-input-number
                    v-model="scope.row.toleranceLower"
                    placeholder="下差"
                    :step="0.01"
                    size="small"
                    :controls="false"
                    style="width: 60px"
                  />
                </div>
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              min-width="72"
              align="left"
              header-align="left"
              class-name="operation-column"
              header-class-name="operation-column-header"
            >
              <template #default="scope">
                <el-button
                  type="danger"
                  size="small"
                  @click="emit('remove-item', scope.$index)"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>

      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button
          v-if="parsedTemplateData"
          type="primary"
          :icon="Check"
          @click="emit('confirm-import')"
          :loading="importSubmitting"
          :disabled="Boolean(importDuplicateWarning)"
        >
          确认导入并创建模板
        </el-button>
      </template>
    </AppDialog>
</template>

<script setup>
import { computed } from 'vue'
import { Check, Upload, Document, CircleCheckFilled, View } from '@element-plus/icons-vue'

const props = defineProps({
  visible: { type: Boolean, default: false },
  activeTab: { type: String, default: 'upload' },
  importLoading: { type: Boolean, default: false },
  importSubmitting: { type: Boolean, default: false },
  presetDocxList: { type: Array, default: () => [] },
  loadingPresets: { type: Boolean, default: false },
  parsedTemplateData: { type: Object, default: null },
  uploadFileList: { type: Array, default: () => [] },
  importDuplicateWarning: { type: Object, default: null },
  materialsList: { type: Array, default: () => [] },
  loadingMaterials: { type: Boolean, default: false },
})

const emit = defineEmits([
  'update:visible',
  'update:activeTab',
  'update-field',
  'remove-item',
  'clear-parsed',
  'file-change',
  'parse-preset',
  'direct-import',
  'jump-existing',
  'open-picker',
  'search-materials',
  'parsed-material-change',
  'material-focus',
  'confirm-import',
])

const dialogOpen = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val),
})

const activeTabModel = computed({
  get: () => props.activeTab,
  set: (val) => emit('update:activeTab', val),
})
</script>
<style scoped src="../inspectionTemplates.css"></style>
