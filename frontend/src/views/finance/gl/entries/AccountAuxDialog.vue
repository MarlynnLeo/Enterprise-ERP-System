<template>
  <AppDialog
    :model-value="modelValue"
    mode="view"
    width="740px"
    custom-class="account-aux-fixed-dialog"
    destroy-on-close
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <template #header>
      <div class="aux-dialog-header">
        <span class="header-title">科目辅助核算</span>
        <span v-if="voucherTag" class="header-voucher-tag">{{ voucherTag }}</span>
      </div>
    </template>

    <div class="aux-dialog-body">
      <!-- 六大标准 Tab 页签 (以币种数量页面 4 行为标准锁定舒适高宽，大方不挤压) -->
      <el-tabs v-model="activeTab" type="border-card" class="aux-tabs-container">
        <!-- Tab 1: 币种数量 (基准尺寸页面：4行8个字段) -->
        <el-tab-pane label="币种数量" name="currency_qty">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>币种代码</label>
              <div class="cell-box">{{ item?.currencyCode || 'CNY' }}</div>
            </div>
            <div class="form-item">
              <label>币种名称</label>
              <div class="cell-box">{{ currencyLabel }}</div>
            </div>
            <div class="form-item">
              <label>汇率</label>
              <div class="cell-box number-cell">{{ formatRate(item?.exchangeRate) || '1.00000000' }}</div>
            </div>
            <div class="form-item">
              <label>外币 / 原币金额</label>
              <div class="cell-box number-cell">{{ formatOptional(item?.foreignAmount) || '—' }}</div>
            </div>
            <div class="form-item">
              <label>计量单位</label>
              <div class="cell-box">{{ item?.unitName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>数量</label>
              <div class="cell-box number-cell">{{ item?.quantity != null && item?.quantity !== '' ? item.quantity : '—' }}</div>
            </div>
            <div class="form-item">
              <label>单价（原币）</label>
              <div class="cell-box number-cell">{{ formatUnitPrice(item?.unitPrice) || '—' }}</div>
            </div>
            <div class="form-item">
              <label>折算差额（CNY）</label>
              <div class="cell-box number-cell">{{ formatOptional(item?.baseRoundingAdjustment) || '0.00' }}</div>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 2: 部门个人 -->
        <el-tab-pane label="部门个人" name="dept_person">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>部门代码</label>
              <div class="cell-box">{{ item?.departmentCode || item?.departmentId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>部门名称</label>
              <div class="cell-box highlight-text">{{ item?.departmentName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>个人代码</label>
              <div class="cell-box">{{ item?.employeeCode || item?.employeeId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>个人姓名</label>
              <div class="cell-box highlight-text">{{ item?.employeeName || '—' }}</div>
            </div>
            <div class="form-item full-width">
              <label>合并方 / 往来单位</label>
              <div class="cell-box">{{ item?.uniteName || item?.uniteCode || '—' }}</div>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 3: 辅助项核算 -->
        <el-tab-pane label="辅助项核算" name="aux_items">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>客户代码</label>
              <div class="cell-box">{{ item?.customerCode || item?.customerId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>客户名称</label>
              <div class="cell-box highlight-text">{{ item?.customerName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>供应商代码</label>
              <div class="cell-box">{{ item?.supplierCode || item?.supplierId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>供应商名称</label>
              <div class="cell-box highlight-text">{{ item?.supplierName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>成本中心代码</label>
              <div class="cell-box">{{ item?.costCenterCode || item?.costCenterId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>成本中心名称</label>
              <div class="cell-box">{{ item?.costCenterName || '—' }}</div>
            </div>
            <div class="form-item full-width">
              <label>辅助项目分类</label>
              <div class="cell-box">{{ auxiliarySummary || '无特定辅助项分类' }}</div>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 4: 票据单位 -->
        <el-tab-pane label="票据单位" name="bill_unit">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>结算方式</label>
              <div class="cell-box">{{ settlementMethodLabel(item?.settlementMethod) }}</div>
            </div>
            <div class="form-item">
              <label>票据 / 发票号码</label>
              <div class="cell-box highlight-text">{{ item?.invoiceNumber || item?.billNum || '—' }}</div>
            </div>
            <div class="form-item">
              <label>业务票据号</label>
              <div class="cell-box">{{ entry?.documentNumber || '—' }}</div>
            </div>
            <div class="form-item">
              <label>票据 / 业务日期</label>
              <div class="cell-box">{{ item?.billDate || entry?.entryDate || '—' }}</div>
            </div>
            <div class="form-item full-width">
              <label>结算单位 / 对方单位</label>
              <div class="cell-box">{{ item?.customerName || item?.supplierName || '—' }}</div>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 5: 合同信息 -->
        <el-tab-pane label="合同信息" name="contract">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>合同编号</label>
              <div class="cell-box">{{ item?.contractCode || item?.conCode || '—' }}</div>
            </div>
            <div class="form-item">
              <label>合同名称</label>
              <div class="cell-box">{{ item?.contractName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>合同类型</label>
              <div class="cell-box">{{ item?.contractType || '常规经济合同' }}</div>
            </div>
            <div class="form-item">
              <label>签约对方单位</label>
              <div class="cell-box">{{ item?.supplierName || item?.customerName || '—' }}</div>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 6: 项目 -->
        <el-tab-pane label="项目" name="project">
          <div class="aux-form-grid">
            <div class="form-item">
              <label>项目编号</label>
              <div class="cell-box">{{ item?.projectCode || item?.projectId || '—' }}</div>
            </div>
            <div class="form-item">
              <label>项目名称</label>
              <div class="cell-box highlight-text">{{ item?.projectName || '—' }}</div>
            </div>
            <div class="form-item">
              <label>项目分类</label>
              <div class="cell-box">{{ item?.projectCategory || '生产及经营项目' }}</div>
            </div>
            <div class="form-item">
              <label>项目负责人</label>
              <div class="cell-box">{{ item?.employeeName || '—' }}</div>
            </div>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <template #footer>
      <div class="aux-dialog-footer">
        <div class="footer-actions">
          <el-button type="primary" size="default" class="aux-btn" @click="handleClose">确 定</el-button>
          <el-button size="default" class="aux-btn" @click="handleClose">退 出</el-button>
        </div>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElTabs, ElTabPane } from 'element-plus/es/components/tabs/index'
import { ElButton } from 'element-plus/es/components/button/index'
import AppDialog from '@/components/ui/AppDialog.vue'
import { formatJournalAmount } from './journalGrid'
import { settlementMethodLabel } from './voucherPresentation'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  item: { type: Object, default: () => ({}) },
  entry: { type: Object, default: () => ({}) },
  lineIndex: { type: Number, default: 0 },
})

const emit = defineEmits(['update:modelValue', 'confirm'])

// 默认直接打开“币种数量”基准页面
const activeTab = ref('currency_qty')

const currencyMap = {
  CNY: '人民币',
  RMB: '人民币',
  USD: '美元',
  EUR: '欧元',
  HKD: '港币',
  JPY: '日元',
  TWD: '新台币',
}

const currencyLabel = computed(() => {
  const code = props.item?.currencyCode
  return currencyMap[code] || code || '人民币'
})

const voucherTag = computed(() => {
  const num = props.entry?.voucherNumber || props.entry?.entryNumber
  const lineNo = props.item?.lineNumber ?? (props.lineIndex + 1)
  if (num) {
    return `凭证：${num} (第 ${lineNo} 行)`
  }
  return `第 ${lineNo} 行分录`
})

const formatMoney = val => formatJournalAmount(val) || '0.00'

const formatOptional = val => {
  if (val == null || val === '' || !Number.isFinite(Number(val))) return ''
  return formatMoney(val)
}

const unitPriceFormatter = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const formatUnitPrice = val => {
  if (val == null || val === '' || !Number.isFinite(Number(val))) return ''
  return unitPriceFormatter.format(Number(val))
}

const formatRate = val => {
  if (val != null && val !== '' && Number.isFinite(Number(val)) && Number(val) > 0) {
    return Number(val).toFixed(8)
  }
  return ''
}

const auxiliarySummary = computed(() => {
  const it = props.item
  if (!it) return ''
  const list = []
  if (it.customerName) list.push(`客户(${it.customerName})`)
  if (it.supplierName) list.push(`供应商(${it.supplierName})`)
  if (it.departmentName) list.push(`部门(${it.departmentName})`)
  if (it.employeeName) list.push(`个人(${it.employeeName})`)
  if (it.costCenterName) list.push(`成本中心(${it.costCenterName})`)
  if (it.projectName) list.push(`项目(${it.projectName})`)
  return list.join('；')
})

const handleClose = () => {
  emit('update:modelValue', false)
}
</script>

<style scoped>
/* 保留桌面默认尺寸，窄屏与低高度窗口内由内容区滚动。 */
:global(.el-dialog.account-aux-fixed-dialog) {
  width: min(740px, calc(100vw - 32px)) !important;
  min-width: 0 !important;
  max-width: calc(100vw - 32px) !important;
  height: min(540px, calc(100dvh - 32px)) !important;
  min-height: 0 !important;
  max-height: calc(100dvh - 32px) !important;
  display: flex !important;
  flex-direction: column !important;
  margin: 0 auto !important;
  overflow: hidden !important;
}

:global(.el-dialog.account-aux-fixed-dialog .app-dialog__header),
:global(.el-dialog.account-aux-fixed-dialog .el-dialog__header) {
  padding: 12px 20px !important;
  border-bottom: 1px solid var(--color-border-base, #dcdfe6) !important;
  background: transparent !important;
  flex-shrink: 0 !important;
}

.aux-dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.header-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary, #1e293b);
}

.header-voucher-tag {
  margin-left: 12px;
  font-size: 13px;
  padding: 3px 10px;
  border-radius: 4px;
  background: var(--color-primary-light-9, #eff6ff);
  color: var(--color-primary, #2563eb);
  font-weight: 500;
}

/* 弹窗内容区：完整向下占满空间，杜绝留白坍缩 */
:global(.el-dialog.account-aux-fixed-dialog .el-dialog__body) {
  flex: 1 1 auto !important;
  height: 100% !important;
  min-height: 0 !important;
  display: flex !important;
  flex-direction: column !important;
  padding: 14px 20px 10px 20px !important;
  overflow: hidden !important;
  box-sizing: border-box !important;
}

:global(.el-dialog.account-aux-fixed-dialog .app-dialog-view-body) {
  flex: 1 1 auto !important;
  height: 100% !important;
  min-height: 0 !important;
  display: flex !important;
  flex-direction: column !important;
  padding: 0 !important;
  margin: 0 !important;
  overflow: hidden !important;
  box-sizing: border-box !important;
}

.aux-dialog-body {
  width: 100%;
  height: 100%;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  min-height: 0;
  box-sizing: border-box;
}

/* 选项卡容器：以币种数量 4 行字段为基准占满全部中间高度，切换任何 Tab 完全稳固大方 */
.aux-tabs-container {
  box-shadow: none !important;
  border: 1px solid var(--color-border-base, #dcdfe6) !important;
  flex: 1 1 auto !important;
  height: 100% !important;
  min-height: 0 !important;
  display: flex !important;
  flex-direction: column !important;
  box-sizing: border-box !important;
  border-radius: 4px;
  background: transparent !important;
}

.aux-tabs-container :deep(.el-tabs__header) {
  margin: 0 !important;
  flex-shrink: 0 !important;
  background: color-mix(in srgb, var(--color-text-primary, #0f172a) 4%, transparent) !important;
}

.aux-tabs-container :deep(.el-tabs__header .el-tabs__item.is-active) {
  background: var(--color-primary-light-9, rgba(37, 99, 235, 0.08)) !important;
}

.aux-tabs-container :deep(.el-tabs__item) {
  height: 38px;
  line-height: 38px;
  font-size: 13px;
  padding: 0 16px;
}

.aux-tabs-container :deep(.el-tabs__content) {
  padding: 18px 20px !important;
  flex: 1 1 auto !important;
  min-height: 0 !important;
  height: auto !important;
  overflow-y: auto !important;
  box-sizing: border-box !important;
  background: transparent !important;
}

.aux-tabs-container :deep(.el-tab-pane) {
  box-sizing: border-box;
}

.aux-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 20px;
  font-size: 13px;
}

.form-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.form-item.full-width {
  grid-column: 1 / -1;
}

.form-item label {
  color: var(--color-text-secondary, #64748b);
  font-size: 12px;
  font-weight: 500;
}

.cell-box {
  min-height: 32px;
  line-height: 32px;
  padding: 0 10px;
  border: 1px solid var(--color-border-light, #e2e8f0);
  border-radius: 4px;
  background: color-mix(in srgb, var(--color-text-primary, #0f172a) 3%, transparent);
  color: var(--color-text-primary, #1e293b);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}

.cell-box.highlight-text {
  font-weight: 500;
  color: var(--color-primary, #2563eb);
}

.cell-box.number-cell {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-family: monospace;
}

/* 底部按钮栏：独立保留完整高度，带顶边线，杜绝被截断 */
:global(.el-dialog.account-aux-fixed-dialog .app-dialog__footer),
:global(.el-dialog.account-aux-fixed-dialog .el-dialog__footer) {
  flex-shrink: 0 !important;
  padding: 12px 20px 16px 20px !important;
  border-top: 1px solid var(--color-border-light, #e2e8f0) !important;
  background: transparent !important;
  box-sizing: border-box !important;
}

.aux-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 100%;
}

.footer-actions {
  display: flex;
  gap: 12px;
}

.aux-btn {
  min-width: 80px;
  height: 34px;
  font-size: 13px;
}

@media (max-width: 768px) {
  .aux-dialog-header {
    flex-wrap: wrap;
    gap: 8px;
  }

  .header-voucher-tag {
    min-width: 0;
    max-width: 100%;
    margin-left: 0;
    overflow-wrap: anywhere;
  }

  .aux-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .cell-box {
    padding-block: 6px;
    line-height: 1.5;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
</style>
