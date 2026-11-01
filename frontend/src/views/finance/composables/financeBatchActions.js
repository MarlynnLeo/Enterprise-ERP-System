import { formatLocalDate } from '@/utils/format'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { checkBatchResponse, isBatchOutcomeUnknown } from '@/utils/batchOperations'

const rowLabel = row => String(row.entryNumber ?? row.invoiceNumber ?? row.paymentNumber ?? row.receiptNumber ??
  row.transactionNumber ?? row.assetCode ?? row.assetName ?? row.expenseNumber ?? row.versionName ??
  row.budgetNo ?? row.periodName ?? row.matchNo ?? row.reasonName ?? row.reason_name ?? row.taskName ?? row.name ?? row.code ?? row.id ?? row.productId)
const isEnabled = value => [true, 1, '1', 'true'].includes(value)
const supplementReasonPayload = row => ({
  id: row.id, reason_name: row.reasonName ?? row.reason_name, reason_code: row.reasonCode ?? row.reason_code,
  is_included_in_cost: isEnabled(row.isIncludedInCost ?? row.is_included_in_cost),
  isActive: isEnabled(row.isActive ?? row.is_active),
})
const allocationRulePayload = row => ({
  id: row.id, name: row.name, allocation_base: row.allocationBase ?? row.allocation_base,
  rate: Number(row.rate), product_id: row.productId ?? row.product_id ?? null,
  cost_center_id: row.costCenterId ?? row.cost_center_id ?? null,
  product_category: row.productCategory ?? row.product_category ?? null,
  priority: Number(row.priority || 0), effective_date: String(row.effectiveDate ?? row.effective_date ?? '').slice(0, 10),
  expiry_date: String(row.expiryDate ?? row.expiry_date ?? '').slice(0, 10) || null,
  is_active: isEnabled(row.isActive ?? row.is_active),
})
const reasonField = (key = 'reason', label = '操作原因', required = true) => ({ key, label, type: 'textarea', required })
const dateField = (key, label) => ({ key, label, type: 'date', required: true, value: () => formatLocalDate(new Date()) })
const stateAction = (key, label, permission, states, execute, options = {}) => ({
  key, label, permission, type: 'primary', getLabel: rowLabel,
  canRun: row => Boolean(row?.id) && states.includes(row.status),
  skipReason: () => `仅${states.join('、')}状态可${label}`,
  execute, ...options,
})
const simpleAction = (key, label, permission, execute, options = {}) => ({
  key, label, permission, type: 'primary', getLabel: rowLabel,
  canRun: row => Boolean(row?.id), execute, ...options,
})

// The server rejects parents with children. Delete only selected rows, starting
// with their deepest children, so selecting a whole branch can remove it.
function expenseCategoryDepth(row, categories) {
  if (row.level != null && Number.isFinite(Number(row.level))) return Number(row.level)
  const flatten = list => list.flatMap(row => [row, ...flatten(row.children || [])])
  const allRows = flatten(categories)
  const byId = new Map(allRows.map(row => [String(row.id), row]))
  const visited = new Set([String(row.id)])
  let current = row
  let level = 0
  while (current.parentId != null && byId.has(String(current.parentId)) && !visited.has(String(current.parentId))) {
    visited.add(String(current.parentId))
    current = byId.get(String(current.parentId))
    level++
  }
  return level
}

// The pricing API toggles status. Read current states once so a failed-only
// retry cannot turn a field back off after its previous request succeeded.
async function setStrategyFieldsEnabled(rows, api, enabled) {
  const response = checkBatchResponse(await api.getStrategyFields({ _batchRead: Date.now() }))
  const data = response?.data ?? response
  const fields = Array.isArray(data) ? data : data?.list || []
  const byId = new Map(fields.map(row => [String(row.id), row]))
  const results = []
  for (const row of rows) {
    try {
      const current = byId.get(String(row.id))
      if (!current) throw new Error('策略字段已不存在，请刷新列表')
      if (isEnabled(current.isActive ?? current.is_active) !== enabled) {
        checkBatchResponse(await api.toggleStrategyField(row.id))
      }
      results.push({ id: row.id, success: true, message: enabled ? '字段已启用' : '字段已禁用' })
    } catch (error) {
      results.push(isBatchOutcomeUnknown(error)
        ? { id: row.id, status: 'unknown' }
        : { id: row.id, success: false, message: getApiErrorMessage(error, '更新字段状态失败') })
    }
  }
  return { results }
}

/** Module-specific API operations. Confirmation, execution and refresh are shared. */
export function createFinanceBatchActions(module, api, context = {}) {
  switch (module) {
    case 'apInvoices':
    case 'arInvoices': {
      const ap = module === 'apInvoices'
      const permission = `finance:${ap ? 'ap' : 'ar'}:approve`
      const update = (row, status) => ap
        ? api.updateAPInvoiceStatus(row.id, { status })
        : api.updateARInvoiceStatus(row.id, { status })
      return [
        stateAction('confirm', '确认发票', permission, ['草稿'], row => update(row, '已确认'), { type: 'success' }),
        simpleAction('cancel', '取消发票', permission, row => update(row, '已取消'), {
          type: 'warning',
          canRun: row => Boolean(row?.id) && (row.status === '草稿' ||
            (['已确认', '已逾期'].includes(row.status) && Math.abs(Number(row.paidAmount || 0)) < 0.005)),
          skipReason: () => '仅草稿或尚未付款/收款的已确认、已逾期发票可取消',
        }),
      ]
    }
    case 'apPayments':
      return [stateAction('void', '作废付款', 'finance:ap:pay', ['normal'],
        (row, values) => api.voidPayment(row.id, { voidReason: values.voidReason.trim() }), {
          type: 'warning', fields: [reasonField('voidReason', '作废原因')],
          description: '所选付款共用此作废原因。系统将撤销结算并冲销关联流水及凭证。',
        })]
    case 'arReceipts':
      return [stateAction('void', '作废收款', 'finance:ar:receive', ['normal'],
        (row, values) => api.voidReceipt(row.id, { voidReason: values.voidReason.trim() }), {
          type: 'warning', fields: [reasonField('voidReason', '作废原因')],
          description: '所选收款共用此作废原因。系统将撤销结算并冲销关联流水及凭证。',
        })]
    case 'threeWayMatch':
      return [
        stateAction('confirm', '确认匹配', 'finance:ap:update', ['matched'], row => api.confirmThreeWayMatch(row.id, {}), { type: 'success' }),
        stateAction('confirm-variance', '强制确认差异匹配', 'finance:ap:update', ['variance'],
          row => api.confirmThreeWayMatch(row.id, { forceVariance: true }), {
            type: 'warning', description: '这些匹配单存在超容差差异。确认后将按当前发票数量及价格用于应付确认，请先核对每条差异。',
          }),
        stateAction('cancel', '取消匹配', 'finance:ap:update', ['matched', 'variance', 'confirmed', 'draft'],
          row => api.cancelThreeWayMatch(row.id, { reason: '用户取消' }), { type: 'danger' }),
      ]
    case 'assetCategories':
      return [simpleAction('delete', '删除类别', 'finance:assets:delete', row => api.deleteAssetCategory(row.id), {
        type: 'danger', canRun: row => Boolean(row?.id) && !(Number(row.assetCount) > 0),
        skipReason: () => '类别下仍有资产，不能删除',
      })]
    case 'assetInventory':
      return [stateAction('complete', '完成盘点', 'finance:assets:update', ['进行中'], row => api.assetInventory.complete(row.id), {
        type: 'success', description: '仅提交已录入全部实盘数量的盘点单。未完成实盘的单据会由服务器拒绝，并保留失败明细。',
      })]
    case 'assets':
      return [
        simpleAction('approve', '审核资产', 'finance:assets:update', row => api.auditAsset(row.id, { action: 'approve' }), {
          type: 'success', canRun: row => Boolean(row?.id) && row.auditStatus !== 'approved' && !context.isDisposed(row.status),
          skipReason: () => '仅尚未审核且未处置的资产可审核',
        }),
        simpleAction('unaudit', '反审核资产', 'finance:assets:update', row => api.auditAsset(row.id, { action: 'reject' }), {
          type: 'warning', canRun: row => Boolean(row?.id) && context.canUnauditAsset(row),
          skipReason: () => '仅已审核且未处置的资产可反审核',
        }),
      ]
    case 'cip':
      return [stateAction('delete', '删除在建工程', 'finance:assets:delete', ['建设中'], row => api.assetCip.delete(row.id), {
        type: 'danger', canRun: row => Boolean(row?.id) && row.status === '建设中' && !(Number(row.accumulatedAmount) > 0),
        skipReason: () => '仅尚未归集成本的建设中工程可删除',
      })]
    case 'budgets':
      return [
        ['submit', '提交审批', 'update', 'draft', row => api.budgets.submit(row.id)],
        ['approve', '审批通过', 'approve', 'pending_approval', row => api.budgets.approve(row.id, { approved: true })],
        ['reject', '驳回审批', 'approve', 'pending_approval', row => api.budgets.approve(row.id, { approved: false })],
        ['start', '启动执行', 'update', 'approved', row => api.budgets.start(row.id)],
        ['close', '关闭预算', 'update', 'executing', row => api.budgets.close(row.id)],
        ['delete', '删除预算', 'delete', 'draft', row => api.budgets.delete(row.id)],
      ].map(([key, label, permission, status, execute]) => simpleAction(key, label, `finance:budgets:${permission}`, execute, {
        type: key === 'delete' ? 'danger' : key === 'reject' || key === 'close' ? 'warning' : 'primary',
        canRun: row => Boolean(row?.id) && context.isBudgetStatus(row.status, status),
        skipReason: () => `当前预算状态不允许${label}`,
      }))
    case 'bankAccounts':
      return [
        stateAction('freeze', '冻结账户', 'finance:cash:update', ['active'], row => api.updateBankAccountStatus(row.id, { status: 'frozen' }), { type: 'warning' }),
        simpleAction('activate', '激活账户', 'finance:cash:update', row => api.updateBankAccountStatus(row.id, { status: 'active' }), {
          type: 'success', canRun: row => Boolean(row?.id) && row.status !== 'active', skipReason: () => '账户已激活',
        }),
      ]
    case 'bankTransactions': {
      const editable = row => Boolean(row?.id) && ['draft', 'rejected'].includes(row.status || 'draft') && !row.isReconciled
      return [
        simpleAction('submit', '提交审核', 'finance:cash:update', row => api.bankTransactions.submit(row.id, {}), {
          canRun: editable, skipReason: () => '仅未对账的草稿或驳回交易可提交审核',
        }),
        ...['approved', 'rejected'].map(status => stateAction(status, status === 'approved' ? '审核通过' : '驳回交易',
          'finance:cash:approve', ['pending', 'reviewed'], (row, values) => api.bankTransactions.audit(row.id, { status, remark: values.remark.trim() }), {
            type: status === 'approved' ? 'success' : 'warning', fields: [reasonField('remark', '审核意见', false)],
          })),
        simpleAction('void', '作废冲销', 'finance:cash:approve',
          (row, values) => api.bankTransactions.audit(row.id, { status: 'void', remark: values.reason.trim() }), {
            type: 'danger', canRun: context.canVoidTransaction, fields: [reasonField('reason', '作废原因')],
            skipReason: () => '仅已审核、未对账且未关联业务单据的手工银行交易可作废',
          }),
        simpleAction('delete', '删除交易', 'finance:cash:delete', row => api.bankTransactions.delete(row.id), {
          type: 'danger', canRun: editable, skipReason: () => '仅未对账的草稿或驳回交易可删除',
        }),
      ]
    }
    case 'bankTransfers':
      return [
        stateAction('approve', '通过并过账', 'finance:cash:approve', ['pending'],
          row => api.bankTransactions.approveTransfer(row.id), {
            type: 'success', description: '审核通过后将更新两个银行账户余额，并生成资金调拨凭证。',
          }),
        stateAction('reject', '驳回调拨', 'finance:cash:approve', ['pending'],
          (row, values) => api.bankTransactions.rejectTransfer(row.id, { reason: values.reason.trim() }), {
            type: 'warning', fields: [reasonField('reason', '驳回原因')],
          }),
      ]
    case 'cashTransactions':
      return [
        simpleAction('submit', '提交审核', 'finance:cash:update', row => api.cashTransactions.submit(row.id), {
          canRun: row => Boolean(row?.id) && ['draft', 'rejected'].includes(row.status || 'draft'),
          skipReason: () => '仅草稿或驳回交易可提交审核',
        }),
        ...['approve', 'reject'].map(key => stateAction(key, key === 'approve' ? '审核通过' : '驳回交易',
          'finance:cash:approve', ['pending', 'reviewed'], (row, values) => api.cashTransactions[key](row.id, { remark: values.remark.trim() }), {
            type: key === 'approve' ? 'success' : 'warning', fields: [reasonField('remark', '审核意见', false)],
          })),
        stateAction('void', '作废冲销', 'finance:cash:approve', ['approved'],
          (row, values) => api.cashTransactions.void(row.id, { reason: values.reason.trim() }), {
            type: 'danger', fields: [reasonField('reason', '作废原因')],
          }),
        simpleAction('delete', '删除交易', 'finance:cash:delete', row => api.cashTransactions.delete(row.id), {
          type: 'danger', canRun: row => Boolean(row?.id) && ['draft', 'rejected'].includes(row.status || 'draft'),
          skipReason: () => '仅草稿或驳回交易可删除',
        }),
      ]
    case 'reconciliation':
      return [simpleAction('cancel', '取消对账', 'finance:cash:reconcile',
        row => api.reconciliation.cancelReconciliation({ transactionId: row.id, accountId: context.getAccountId() }), {
          type: 'warning', canRun: row => Boolean(row?.id) && Boolean(context.getAccountId()),
          executeBatch: async rows => {
            const accountId = context.getAccountId()
            const results = []
            for (const row of rows) {
              try {
                checkBatchResponse(await api.reconciliation.cancelReconciliation({ transactionId: row.id, accountId }))
                results.push({ id: row.id, success: true, message: '已取消对账' })
              } catch (error) {
                results.push(isBatchOutcomeUnknown(error)
                  ? { id: row.id, status: 'unknown' }
                  : { id: row.id, success: false, message: getApiErrorMessage(error, '取消对账失败') })
              }
            }
            return { results }
          },
        })]
    case 'activities':
      return [simpleAction('delete', '删除作业', 'finance:cost:delete', row => api.cost.deleteActivity(row.id), { type: 'danger' })]
    case 'supplementReasons':
      return [
        simpleAction('delete', '删除原因', 'finance:cost:delete', row => api.cost.deleteSupplementReason(row.id), { type: 'danger' }),
        ...[true, false].map(enabled => simpleAction(enabled ? 'enable' : 'disable', enabled ? '启用原因' : '禁用原因',
          'finance:cost:update', row => api.cost.saveSupplementReason({ ...supplementReasonPayload(row), isActive: enabled }), {
            type: enabled ? 'success' : 'warning',
            canRun: row => Boolean(row?.id) && isEnabled(row.isActive ?? row.is_active) !== enabled,
            skipReason: () => enabled ? '补料原因已启用' : '补料原因已禁用',
          })),
        ...[true, false].map(included => simpleAction(included ? 'include-cost' : 'exclude-cost', included ? '计入成本' : '不计入成本',
          'finance:cost:update', row => api.cost.saveSupplementReason({ ...supplementReasonPayload(row), is_included_in_cost: included }), {
            canRun: row => Boolean(row?.id) && isEnabled(row.isIncludedInCost ?? row.is_included_in_cost) !== included,
            skipReason: () => included ? '该原因已计入成本' : '该原因已不计入成本',
          })),
      ]
    case 'allocationRules':
      return [
        simpleAction('delete', '删除规则', 'finance:cost:delete', row => api.cost.deleteAllocationRule(row.id), { type: 'danger' }),
        ...[true, false].map(enabled => simpleAction(enabled ? 'enable' : 'disable', enabled ? '启用规则' : '禁用规则',
          'finance:cost:update', row => api.cost.saveAllocationRule({ ...allocationRulePayload(row), is_active: enabled }), {
            type: enabled ? 'success' : 'warning',
            canRun: row => Boolean(row?.id) && isEnabled(row.isActive ?? row.is_active) !== enabled,
            skipReason: () => enabled ? '分摊规则已启用' : '分摊规则已禁用',
          })),
      ]
    case 'failedJobs':
      return [simpleAction('resolve', '标记处理', 'finance:automation:execute', row => api.automation.resolveFailedJob(row.id), {
        type: 'warning', canRun: row => Boolean(row?.id) && !['resolved', 'retrying'].includes(row.status), skipReason: () => '任务已处理或正在重试',
      })]
    case 'strategyFields':
      return [
        simpleAction('delete', '删除字段', 'finance:pricing:delete', row => api.deleteStrategyField(row.id), {
          type: 'danger', getLabel: row => row.fieldLabel ?? row.field_label ?? rowLabel(row),
        }),
        ...[true, false].map(enabled => simpleAction(enabled ? 'enable' : 'disable', enabled ? '启用字段' : '禁用字段',
          'finance:pricing:update', row => api.toggleStrategyField(row.id), {
            type: enabled ? 'success' : 'warning', getLabel: row => row.fieldLabel ?? row.field_label ?? rowLabel(row),
            canRun: row => Boolean(row?.id) && isEnabled(row.isActive ?? row.is_active) !== enabled,
            skipReason: () => enabled ? '策略字段已启用' : '策略字段已禁用',
            executeBatch: rows => setStrategyFieldsEnabled(rows, api, enabled),
          })),
      ]
    case 'costCenters':
      return [simpleAction('delete', '删除成本中心', 'finance:cost:delete', row => api.cost.deleteCostCenter(row.id), {
        type: 'danger', canRun: row => Boolean(row?.id) && !(Number(row.taskCount) > 0), skipReason: () => '成本中心仍有关联任务，不能删除',
      })]
    case 'costVersions':
      return [
        stateAction('generate', '智能取价', 'finance:cost:execute', ['draft'], row => api.cost.generateCostVersion(row.id), {
          type: 'warning', description: '将按近三个月加权采购均价生成或覆盖所选草稿版本的标准成本明细。系统只允许一个生效版本，版本发布仍需选择单条审核。',
        }),
        stateAction('submit', '提交审核', 'finance:cost:update', ['draft'], row => api.cost.submitCostVersion(row.id)),
      ]
    case 'standardCosts':
      return [{
        key: 'recalculate', label: '重新计算', type: 'warning', permission: 'finance:cost:execute', getLabel: rowLabel,
        getKey: row => String(row.productId), canRun: row => Boolean(row?.productId) && context.canCalculateCost(),
        skipReason: () => '缺少有效产品或没有计算权限', execute: row => api.cost.calculateStandardCost(row.productId, { quantity: 1 }),
      }]
    case 'expenseCategories':
      return [
        simpleAction('delete', '删除类型', 'finance:expenses:delete', row => api.deleteExpenseCategory(row.id), {
          type: 'danger', description: '先删除已勾选的子类型，再处理父类型；仍有子类型或费用记录的类型不能删除。',
          compareRows: (a, b) => expenseCategoryDepth(b, context.getCategories?.() || [a, b]) - expenseCategoryDepth(a, context.getCategories?.() || [a, b]),
        }),
        ...[1, 0].map(status => simpleAction(status ? 'enable' : 'disable', status ? '启用类型' : '禁用类型',
          'finance:expenses:update', row => api.updateExpenseCategory(row.id, { status }), {
            type: status ? 'success' : 'warning', canRun: row => Boolean(row?.id) && Number(row.status) !== status,
            skipReason: () => status ? '费用类型已启用' : '费用类型已禁用',
          })),
      ]
    case 'expenses':
      return [
        stateAction('submit', '提交审批', 'finance:expenses:update', ['draft', 'rejected'], row => api.submitExpense(row.id)),
        ...['approve', 'reject'].map(action => stateAction(action, action === 'approve' ? '审批通过' : '驳回费用',
          'finance:expenses:approve', ['pending'], (row, values) => api.approveExpense(row.id, { action, remark: values.remark.trim() }), {
            type: action === 'approve' ? 'success' : 'warning', fields: [reasonField('remark', '审批意见', false)],
          })),
        stateAction('void-payment', '作废付款', 'finance:expenses:pay', ['paid'],
          (row, values) => api.voidExpensePayment(row.id, { voidReason: values.voidReason.trim() }), {
            type: 'danger', fields: [reasonField('voidReason', '作废原因')],
          }),
        stateAction('cancel', '取消费用', 'finance:expenses:update', ['draft', 'pending', 'approved', 'rejected'], row => api.cancelExpense(row.id), { type: 'warning' }),
        stateAction('delete', '删除费用', 'finance:expenses:delete', ['draft', 'rejected', 'cancelled'], row => api.deleteExpense(row.id), { type: 'danger' }),
      ]
    case 'accounts':
      return [true, false].map(isActive => simpleAction(isActive ? 'enable' : 'disable', isActive ? '启用科目' : '禁用科目',
        'finance:accounts:update', row => api.accounts.updateStatus(row.id, { is_active: isActive }), {
          type: isActive ? 'success' : 'warning', canRun: row => Boolean(row?.id) && Boolean(row.isActive) !== isActive,
          skipReason: () => isActive ? '科目已启用' : '科目已禁用',
        }))
    case 'entries': {
      const defaultReversal = rows => context.chooseDefaultReversalPeriod?.(rows[0]?.entry || rows[0]) || {}
      const periodField = { key: 'period_id', label: '冲销期间', type: 'select', required: true,
        value: rows => defaultReversal(rows).period?.id || '' }
      Object.defineProperty(periodField, 'options', { get: () => (context.getOpenPeriods?.() || []).map(period => ({
        value: period.id, label: context.formatPeriodLabel?.(period) || period.periodName,
      })) })
      return [
        simpleAction('delete', '删除凭证', 'finance:entries:delete', row => api.deleteEntry(row.id), {
          type: 'danger', getKey: row => String(row.id), canRun: row => Boolean(row?.id) && !row.isPosted && !row.isReversed,
          skipReason: () => '已过账或已冲销凭证不能删除',
          description: '同一凭证的多条分录按一张凭证处理。删除将同时删除该凭证的全部分录。',
        }),
        simpleAction('reverse', '冲销手工凭证', 'finance:entries:approve', (row, values) => api.reverseEntry(row.id, {
          entry_date: values.entry_date, posting_date: values.posting_date,
          period_id: Number(values.period_id), description: values.description.trim(),
        }), {
          type: 'warning', getKey: row => String(row.id),
          canRun: row => Boolean(row?.id) && Boolean(context.canReverseEntry?.(row.entry || row)),
          skipReason: row => context.reversalUnavailableReason?.(row.entry || row) || '仅已过账且尚未冲销的手工凭证可以冲销',
          description: '同一凭证按一张处理，共用所填日期、开放期间和冲销说明。业务及结转凭证须通过原业务撤销或期间反结账。',
          fields: [
            { ...dateField('entry_date', '冲销凭证日期'), value: rows => defaultReversal(rows).date || formatLocalDate(new Date()) },
            { ...dateField('posting_date', '过账日期'), value: rows => defaultReversal(rows).date || formatLocalDate(new Date()) },
            periodField, reasonField('description', '冲销说明'),
          ],
          validate: values => {
            const period = context.getOpenPeriods?.().find(item => String(item.id) === String(values.period_id))
            if (!period) return '请选择开放的冲销期间'
            if (!context.isDateInPeriod?.(values.entry_date, period) || !context.isDateInPeriod?.(values.posting_date, period)) return '冲销凭证日期与过账日期必须在所选期间内'
            return ''
          },
        }),
      ]
    }
    case 'periods':
      return [simpleAction('reopen', '重新开启期间', 'finance:closing:execute', row => api.periods.reopen(row.id), {
        type: 'success', canRun: row => Boolean(row?.id) && Boolean(row.isClosed), skipReason: () => '仅已关闭期间可以重新开启',
      })]
    case 'exchangeRates':
      return [simpleAction('delete', '删除汇率', 'finance:exchange-rates:update', row => api.delete(row.id), { type: 'danger' })]
    case 'taxAccounts':
      return [simpleAction('delete', '删除配置', 'finance:tax:delete', row => api.tax.deleteAccountConfig(row.id), { type: 'danger' })]
    case 'taxInvoices':
      return [
        stateAction('certify', '认证发票', 'finance:tax:update', ['未认证'],
          (row, values) => api.tax.certifyInvoice(row.id, { certificationDate: values.certificationDate }), {
            type: 'success', fields: [dateField('certificationDate', '认证日期')],
          }),
        stateAction('deduct', '抵扣发票', 'finance:tax:update', ['已认证'],
          (row, values) => api.tax.deductInvoice(row.id, { deductionDate: values.deductionDate }), {
            fields: [dateField('deductionDate', '抵扣日期')],
            canRun: row => Boolean(row?.id) && row.status === '已认证' && row.invoiceType === '进项',
            skipReason: () => '仅已认证的进项发票可以抵扣',
          }),
        stateAction('void', '作废发票', 'finance:tax:update', ['未认证', '已认证', '已抵扣'], row => api.tax.voidInvoice(row.id), { type: 'danger' }),
        simpleAction('unlink', '取消关联', 'finance:tax:update', row => api.tax.unlinkInvoice(row.id), {
          type: 'warning', canRun: row => Boolean(row?.id) && context.canChangeDocumentLink(row) && Boolean(row.linkedDocumentNumber),
          skipReason: () => '该税票未关联单据或当前状态不允许变更关联',
        }),
      ]
    case 'taxReturns':
      return [
        stateAction('submit', '提交申报', 'finance:tax:update', ['草稿'],
          (row, values) => api.tax.submitReturn(row.id, { declarationDate: values.declarationDate }), {
            type: 'success', fields: [dateField('declarationDate', '申报日期')],
            canRun: row => Boolean(row?.id) && row.status === '草稿' && (row.returnType !== '增值税' || row.openingInputCredit != null),
            skipReason: row => row.status === '草稿' ? '首次增值税申报需单独核对期初留抵金额和依据' : '仅草稿申报可以提交',
          }),
        stateAction('reopen', '撤回申报', 'finance:tax:update', ['已申报'],
          (row, values) => api.tax.reopenReturn(row.id, { reason: values.reason.trim() }), {
            type: 'warning', fields: [reasonField('reason', '撤回原因')],
            canRun: row => Boolean(row?.id) && row.status === '已申报' && Number(row.taxPaid || 0) === 0,
            skipReason: () => '仅未缴纳税款的已申报记录可以撤回',
          }),
        stateAction('void-payment', '作废缴纳', 'finance:tax:pay', ['已缴纳'],
          (row, values) => api.tax.voidReturnPayment(row.id, { void_reason: values.reason.trim() }), {
            type: 'danger', fields: [reasonField('reason', '作废原因')],
          }),
        stateAction('delete', '删除申报', 'finance:tax:delete', ['草稿'], row => api.tax.deleteReturn(row.id), { type: 'danger' }),
      ]
    default:
      throw new Error(`Unknown finance batch module: ${module}`)
  }
}
