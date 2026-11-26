export const DOCUMENT_TYPE_LABELS = Object.freeze({
  // 仓储入库类
  inventory_inbound: '入库单',
  inbound: '入库单',
  purchase_inbound: '采购入库',
  purchase_receipt: '采购收货',
  production_inbound: '生产入库',
  outsourced_inbound: '委外入库',
  outsourced_receipt: '委外入库',
  defective_return: '不良退回',
  production_return: '生产退料',

  // 仓储出库类
  inventory_outbound: '出库单',
  outbound: '出库单',
  sales_outbound: '销售出库',
  sales_delivery: '销售发货',
  production_outbound: '生产领料',
  production_issue: '生产发料',
  bom_issue: '生产领料',
  batch_issue: '批量发料',
  supplement: '补料出库',
  exchange: '换料出库',
  outsourced_outbound: '委外出库',
  outsourced_issue: '委外发料',
  purchase_return: '采购退货',
  sales_return: '销售退货',
  sales_exchange_out: '换料出库',
  manual_out: '手工出库',
  manual_in: '手工入库',

  // 调拨与盘点类
  inventory_transfer: '调拨单',
  transfer: '转账单',
  inventory_check: '盘点单',
  inventory_count: '盘点单',
  inventory_adjustment: '库存调整',
  adjustment: '调整单',
  inventory_reclass: '库存重分类',

  // 发票与收付款结算
  receipt: '收据',
  invoice: '发票',
  purchase_invoice: '采购发票',
  sales_invoice: '销售发票',
  sales_collection: '销售收款',
  payment: '付款单',
  collection: '收款单',
  expense: '费用单',

  // 期末结转与凭证类型
  profit_loss_transfer: '损益结转',
  year_end_transfer: '年度结转',
  production_cost_transfer: '生产成本结转',
  manual: '手工凭证',
  manual_entry: '手工凭证',
  general: '记账凭证',
  ap_invoice: '应付发票',
  ar_invoice: '应收发票'
});

export const formatDocumentType = (type, entry) => {
  if (entry?.documentTypeLabel) return entry.documentTypeLabel;
  if (!type && !entry) return '-';
  if (typeof type === 'object' && type !== null) {
    return type.label || type.name || type.value || '-';
  }
  const str = String(type ?? entry?.documentType ?? '').trim();
  if (!str) return '-';
  if (/[\u4e00-\u9fa5]/.test(str)) return str;
  return DOCUMENT_TYPE_LABELS[str] || DOCUMENT_TYPE_LABELS[str.toLowerCase()] || str;
};

export const voucherFlag = value => value === true || value === 1 || value === '1'

export const voucherStatus = entry => {
  if (voucherFlag(entry?.isReversed) || entry?.reversalEntryId) return '已冲销'
  if (voucherFlag(entry?.isReversalEntry) || entry?.reversalOfEntryId) return '冲销凭证（已过账）'
  return voucherFlag(entry?.isPosted) ? '已过账' : '未过账'
}

export const postingMethodLabel = method => ({ automatic: '自动过账', manual: '人工过账' })[method] || method || '未记录'

export const settlementMethodLabel = method => ({
  bank_transfer: '银行转账', cash: '现金', check: '支票', credit_card: '信用卡', other: '其他',
})[method] || method || ''

const manualTypes = [null, undefined, '', 'manual', 'manual_entry', '手工凭证', '记账凭证']
export const isManualVoucher = entry => Boolean(entry) &&
  manualTypes.includes(entry.rawDocumentType ?? entry.documentType) &&
  manualTypes.includes(entry.transactionType) && !entry.transactionId && !voucherFlag(entry.hasBusinessLinks)

export const reversalUnavailableReason = entry => {
  if (!entry) return '请先选择凭证'
  if (!voucherFlag(entry.isPosted)) return '未过账凭证无需冲销'
  if (voucherFlag(entry.isReversed) || entry.reversalEntryId) return '该凭证已经冲销'
  if (voucherFlag(entry.isReversalEntry) || entry.reversalOfEntryId) return '冲销凭证不能再次冲销'
  if (!isManualVoucher(entry)) return '业务或结转凭证请通过原业务撤销或期间反结账处理'
  return ''
}

export const normalizeVoucherPeriod = period => ({
  id: period.id,
  periodName: period.periodName ?? period.period_name ?? '',
  fiscalYear: period.fiscalYear ?? period.fiscal_year,
  startDate: String(period.startDate ?? period.start_date ?? '').slice(0, 10),
  endDate: String(period.endDate ?? period.end_date ?? '').slice(0, 10),
  isClosed: voucherFlag(period.isClosed ?? period.is_closed),
  isLocked: voucherFlag(period.isLocked ?? period.is_locked),
})
export const isOpenVoucherPeriod = period => Boolean(period) && !period.isClosed && !period.isLocked

export const digitUppercase = (n) => {
  if (n == null || n === '' || !Number.isFinite(Number(n))) return '零元整'
  const digit = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖']
  const unit = [['元', '万', '亿'], ['', '拾', '佰', '仟']]
  const head = Number(n) < 0 ? '负' : ''
  const totalCents = Math.round(Math.abs(Number(n)) * 100)
  if (totalCents === 0) return '零元整'
  const jiao = Math.floor((totalCents % 100) / 10)
  const fen = totalCents % 10
  let num = Math.floor(totalCents / 100)
  let s = ''
  if (jiao === 0 && fen === 0) {
    s = '整'
  } else {
    if (jiao > 0) s += digit[jiao] + '角'
    else if (num > 0 && fen > 0) s += '零'
    if (fen > 0) s += digit[fen] + '分'
  }
  if (num === 0) return head + s
  for (let i = 0; i < unit[0].length && num > 0; i++) {
    let p = ''
    for (let j = 0; j < unit[1].length && num > 0; j++) {
      p = digit[num % 10] + unit[1][j] + p
      num = Math.floor(num / 10)
    }
    s = p.replace(/(零.)*零$/, '').replace(/^$/, '零') + unit[0][i] + s
  }
  return head + s.replace(/(零.)*零元/, '元').replace(/(零.)+/g, '零').replace(/^整$/, '零元整')
}

export const formatVoucherDisplayNumber = (entry) => {
  if (!entry) return '-';
  if (entry.voucherDisplayNumber) return entry.voucherDisplayNumber;
  const word = entry.voucherWord || '记';
  const num = entry.voucherNumber;
  if (num !== undefined && num !== null && num !== '') {
    return `${word}-${String(num).padStart(4, '0')}`;
  }
  return entry.entryNumber || '-';
};

export const isVoucherDrilldownAvailable = (row) => {
  if (!row || typeof row !== 'object') return false;
  return Boolean(
    row.voucherId ||
    row.glEntryId ||
    row.entryId ||
    row.voucherNumber ||
    row.voucherDisplayNumber
  );
};
