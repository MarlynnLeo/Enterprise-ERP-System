const { requestAbortError } = require('../aiRequestAbort');
const { mapKeysToCamel } = require('../../../utils/fieldMap');
const { getStatusLabel } = require('../../../constants/purchaseConstants');
const { normalizedMutationResults } = require('./constantsAndSchemas');
const { TOOLS, MUTATION_LABELS, MUTATION_TOOLS } = require('./toolRegistry');

function cleanAgentReply(text, isToolCallPhase = true) {
  if (!text) return '';
  let cleaned = String(text)
    .replace(/<[^\w>]*DSML[^\w>]*calls>[\s\S]*?<\/[^\w>]*DSML[^\w>]*calls>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*invoke[\s\S]*?<\/[^\w>]*DSML[^\w>]*invoke>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*parameter[\s\S]*?<\/[^\w>]*DSML[^\w>]*parameter>/gi, '')
    .replace(/<[^\w>]*DSML[\s\S]*?>/gi, '')
    .replace(/<\/?[a-zA-Z0-9_-]+:?[a-zA-Z0-9_-]*\s+[^>]*invoke[^>]*>/gi, '')
    .replace(/<\/?[a-zA-Z0-9_-]+:?[a-zA-Z0-9_-]*\s+[^>]*parameter[^>]*>/gi, '')
    .replace(/<[|｜][\s\S]*?[|｜]>/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '');
  if (isToolCallPhase) {
    cleaned = cleaned.replace(/\{[\s\S]*?"tool":[\s\S]*?"args":[\s\S]*?\}/gi, '');
  }
  return cleaned.trim();
}

function hasUnexpectedSummaryToolPlan(response) {
  if (response?.toolCalls?.length) return true;
  const content = response?.content;
  if (typeof content !== 'string') return false;
  const isDirective = (value) => {
    if (Array.isArray(value)) return value.some(isDirective);
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value.tool_calls) && value.tool_calls.length) return true;
    if (value.function_call && typeof value.function_call === 'object') return true;
    if (value.type === 'function' && value.function && typeof value.function === 'object')
      return true;
    const hasArguments = Object.hasOwn(value, 'arguments') || Object.hasOwn(value, 'args');
    return (
      hasArguments &&
      (typeof value.tool === 'string' ||
        (typeof value.name === 'string' && Object.hasOwn(TOOLS, value.name)))
    );
  };
  try {
    return isDirective(JSON.parse(content.trim()));
  } catch {
    // A natural response or a Markdown block is not a standalone JSON value.
  }
  let foundDirective = false;
  const outsideJson = content.replace(/```(?:json)?\s*([\s\S]*?)```/giu, (block, raw) => {
    try {
      if (isDirective(JSON.parse(raw.trim()))) foundDirective = true;
      // Business JSON may contain literal protocol examples in record fields.
      return '';
    } catch {
      return block;
    }
  });
  return (
    foundDirective ||
    /<[|｜]\s*DSML[|｜]|<\/?(?:tool_call|function_call|invoke|parameter)\b/iu.test(outsideJson)
  );
}

function formatMoney(value, digits = 2, missing = '-', grouping = false) {
  if (typeof value === 'string' && value.includes('*')) return value;
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && !value.trim()) ||
    !['number', 'string'].includes(typeof value) ||
    !Number.isFinite(Number(value))
  )
    return missing;
  const number = Number(value);
  return `¥${
    grouping
      ? number.toLocaleString('zh-CN', {
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        })
      : number.toFixed(digits)
  }`;
}

function renderCandidateFallback(result) {
  const candidates = result?.candidates || result?.data?.candidates;
  if (!Array.isArray(candidates)) return '';
  const seen = new Set();
  const lines = [];
  for (const candidate of candidates) {
    const code = String(candidate?.code || candidate?.materialCode || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    lines.push(
      `- **${code}** · ${candidate.name || candidate.materialName || '-'}（${candidate.specs || '-'}）`
    );
  }
  if (!lines.length) return '';
  return `\n\n候选物料，请使用唯一编码继续查询：\n\n${lines.join('\n')}${result.hasMoreCandidates ? '\n\n候选尚未全部返回，请补充更准确的编码或规格。' : ''}`;
}

function renderBusinessResultFallback(results) {
  results = results?.filter((entry) => entry.tool !== 'prepare_material_creation');
  if (!Array.isArray(results) || !results.length) return '已为您查询完成，未检索到相关业务记录。';

  const parts = [];
  for (const item of results) {
    const { tool } = item;
    const result = mapKeysToCamel(item.result);
    const data = result?.data || result || {};
    const items = Array.isArray(data) ? data : data.items || data.list || [];

    if (!result?.success) {
      parts.push(
        `### 业务操作未完成\n\n${result?.message || '操作失败，请稍后重试。'}${renderCandidateFallback(result)}`
      );
      continue;
    }
    if (MUTATION_TOOLS.has(tool)) {
      let markdown = `### ${MUTATION_LABELS[tool]}\n\n${result.message}\n\n`;
      if (tool === 'create_material' && result.type === 'mutation_preview') {
        if (data.referenceMaterial)
          markdown += `建档参考：${data.referenceMaterial.code} · ${data.referenceMaterial.name}（${data.referenceMaterial.specs}）。\n\n`;
        markdown += `新型号：${data.specs}；单位：${data.unit}。${data.codeRule}\n\n核对下方预览后点击“确认执行”，系统将创建物料并返回编码。\n\n`;
      }
      if (data.newMaterial)
        markdown += `物料：${data.newMaterial.code} · ${data.newMaterial.name}（${data.newMaterial.specs || '-'}）\n\n`;
      if (data.requisitionNumber) markdown += `申请单号：${data.requisitionNumber}\n\n`;
      if (data.status === 'draft') markdown += '状态：草稿待审核。\n\n';
      if (data.specificationReview?.message && !markdown.includes(data.specificationReview.message))
        markdown += `${data.specificationReview.message}\n\n`;
      if (data.bomDependencyReview?.message && !markdown.includes(data.bomDependencyReview.message))
        markdown += `${data.bomDependencyReview.message}\n\n`;
      if (data.oldQuantity !== undefined)
        markdown += `子物料：${data.materialCode} · ${data.materialName}，单台用量 ${data.oldQuantity} → ${data.newQuantity} ${data.unit || ''}。\n\n`;
      if (Array.isArray(data.oldMaterials) && data.oldMaterials.length > 1 && data.newMaterial)
        markdown += `替换：${data.oldMaterials.map((material) => `${material.code} · ${material.name}`).join('、')} → ${data.newMaterial.code} · ${data.newMaterial.name}，替换后总单台用量 ${data.finalQuantity} ${data.newMaterial.unit || ''}。\n\n`;
      else if (data.oldMaterial && data.newMaterial)
        markdown += `替换：${data.oldMaterial.code} · ${data.oldMaterial.name} → ${data.newMaterial.code} · ${data.newMaterial.name}。\n\n`;
      if (data.addedMaterial)
        markdown += `子物料：${data.addedMaterial.code} · ${data.addedMaterial.name}，单台用量 ${data.finalQuantity} ${data.addedMaterial.unit || ''}。\n\n`;
      if (data.removedMaterial)
        markdown += `移除：${data.removedMaterial.code} · ${data.removedMaterial.name}。\n\n`;
      parts.push(markdown.trim());
      continue;
    }
    if (tool === 'query_production_tasks') {
      if (!items.length) {
        parts.push('### 生产工单查询结果\n\n暂无相关生产工单记录。');
        continue;
      }
      let md = `### 生产工单执行进度汇总\n\n共查询到 **${items.length}** 条生产工单：\n\n`;
      md += `| 工单编号 | 产品名称 | 规格型号 | 状态 | 计划批号 |\n`;
      md += `| :--- | :--- | :--- | :--- | :--- |\n`;
      for (const t of items.slice(0, 12)) {
        md += `| ${t.code || t.taskCode || '-'} | ${t.productName || '-'} | ${t.specification || t.specs || '-'} | ${t.status || '-'} | ${t.planCode || '-'} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_inventory_stock') {
      if (!items.length) {
        parts.push('### 原料库存查询结果\n\n暂无相关库存记录。');
        continue;
      }
      let md = `### 原料实时库存汇总\n\n本页返回 **${items.length}** 条库存记录：\n\n`;
      md += `| 物料编码 | 物料名称 | 规格型号 | 当前库存 | 单位 |\n`;
      md += `| :--- | :--- | :--- | :--- | :--- |\n`;
      for (const m of items.slice(0, 12)) {
        md += `| ${m.materialCode || m.code || '-'} | ${m.materialName || m.name || '-'} | ${m.specification || m.specs || '-'} | ${m.quantity ?? m.stockQuantity ?? m.stockQty ?? 0} | ${m.unitName || m.unit || '件'} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_product_bom_details') {
      const d = result?.data || {};
      const bomItems = d.items || [];
      const approval = d.approvalStatus === 'approved' ? '已审核' : '草稿待审核';
      let md = `### BOM 明细查询\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'}（${d.product?.specs || '-'}）\n\n`;
      md += `BOM **${d.bomId || '-'}** · ${d.version || '-'} · **${approval}**。共 ${d.totalItems ?? bomItems.length} 项，本页 ${bomItems.length} 项。\n\n`;
      if (bomItems.length) {
        md +=
          '| 子件编码 | 物料名称 | 规格型号 | 单台用量 | 单位 |\n| :--- | :--- | :--- | :---: | :---: |\n';
        for (const item of bomItems.slice(0, 12)) {
          md += `| ${item.materialCode || '-'} | ${item.materialName || '-'} | ${item.specs || '-'} | ${item.unitQuantity ?? '-'} | ${item.unit || '-'} |\n`;
        }
        if (bomItems.length > 12) md += '\n完整本页明细见查询回执。\n';
      }
      if (d.hasMore) md += `\n当前第 ${d.page} / ${d.totalPages} 页，还有后续明细。\n`;
      parts.push(md);
    } else if (tool === 'query_product_bom_material') {
      const d = result?.data || {};
      const bomItems = d.items || [];
      let md = `### BOM 多级正向展开穿透结果\n\n`;
      md += `**产品编码**：${d.product?.code || '-'} · **产品名称**：${d.product?.name || '-'} (${d.product?.specs || '标准规格'})\n\n`;
      md += `子物料总项数：**${d.totalItems ?? bomItems.length}** 项（BOM状态：已审核生效）\n\n`;
      if (bomItems.length) {
        md += `| 序号 | 子件编码 | 物料名称 | 规格型号 | 单台用量 | 单位 |\n`;
        md += `| :---: | :--- | :--- | :--- | :---: | :---: |\n`;
        for (let i = 0; i < Math.min(bomItems.length, 12); i++) {
          const it = bomItems[i];
          md += `| ${i + 1} | ${it.materialCode || it.code || '-'} | ${it.materialName || it.name || '-'} | ${it.specs || '-'} | ${it.quantity} | ${it.unit || '件'} |\n`;
        }
        if (bomItems.length > 12) {
          md += `\n*注：上表仅预览前 12 项，完整返回的 ${bomItems.length} 项子件见本条查询回执明细。*\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_sales_orders') {
      const orders = Array.isArray(data) ? data : data.list || data.items || [];
      if (!orders.length) {
        parts.push('### 客户销售订单交付跟踪\n\n未检索到符合条件的客户销售订单。');
      } else {
        let md = `### 客户销售订单交付跟踪（共检索到 **${orders.length}** 笔订单）\n\n`;
        const statusMap = {
          in_production: '生产中',
          processing: '生产中',
          pending: '待审核',
          draft: '草稿',
          confirmed: '已确认',
          ready_to_ship: '待发货',
          shipped: '已发货',
          completed: '已完成',
          delivered: '已交付',
          cancelled: '已取消',
        };
        for (let idx = 0; idx < Math.min(orders.length, 3); idx++) {
          const order = orders[idx];
          const statusText = statusMap[order.status] || order.status || '处理中';
          md += `#### 订单 ${idx + 1}：${order.orderNo || '-'} · 客户：${order.customerName || order.customer || '-'}\n\n`;
          md += `| 订单总额 | 合同编号 | 下单日期 | 承诺交期 | 订单状态 |\n`;
          md += `| :--- | :--- | :--- | :--- | :--- |\n`;
          md += `| ${formatMoney(order.totalAmount, 2, '-', true)} | ${order.contractCode || '-'} | ${order.orderDate || '-'} | **${order.deliveryDate || '-'}** | ${statusText} |\n\n`;

          const orderItems = order.items || [];
          if (orderItems.length) {
            md += `**产品与物料明细清单（共 ${orderItems.length} 项）：**\n\n`;
            md += `| 序号 | 物料编码 | 物料名称 | 规格型号 | 订货数量 | 单位 | 实时库存 | 单价 | 金额 |\n`;
            md += `| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |\n`;
            for (let i = 0; i < Math.min(orderItems.length, 15); i++) {
              const it = orderItems[i];
              const price = formatMoney(it.unitPrice);
              const total = formatMoney(it.amount ?? it.totalPrice);
              md += `| ${i + 1} | **${it.materialCode || it.code || '-'}** | ${it.materialName || it.name || '-'} | ${it.specification || it.specs || '-'} | **${it.quantity}** | ${it.unitName || it.unit || '个'} | ${it.stockQuantity ?? 0} | ${price} | ${total} |\n`;
            }
            if (orderItems.length > 15) {
              md += `\n*注：上表仅预览前 15 项，完整返回的 ${orderItems.length} 项明细见本条查询回执。*\n`;
            }
            md += '\n';
          }
        }
        parts.push(md);
      }
    } else if (tool === 'check_bom_stock_feasibility') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(
          `### 生产齐套性验算未能完成\n\n${result?.message || '请核对产品型号或BOM状态。'}`
        );
        continue;
      }
      let md = `### 生产齐套性与缺料瓶颈验算\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'} (${d.product?.specs || '-'})\n\n`;
      md += `| 计划排产数量 | 最大可生产套数 | 叶子物料总数 | 短缺物料项数 |\n`;
      md += `| :---: | :---: | :---: | :---: |\n`;
      md += `| **${d.planQuantity ?? 1}** | **${d.maxProducibleSets ?? 0}** | ${d.totalItems ?? 0} | **${d.shortageCount ?? 0}** |\n\n`;
      const shortages = d.shortages || [];
      if (shortages.length) {
        md += `**短缺物料缺口明细（共 ${shortages.length} 项）：**\n\n`;
        md += `| 物料编码 | 物料名称 | 规格型号 | 单台用量 | 需求总数 | 可用库存 | 缺料数量 |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: | :---: | :---: |\n`;
        for (const s of shortages.slice(0, 12)) {
          md += `| ${s.materialCode || s.code || '-'} | ${s.materialName || s.name || '-'} | ${s.specs || '-'} | ${s.quantity} | ${s.required} | ${s.available} | **${s.shortage}** |\n`;
        }
      } else {
        md += `当前全仓可用库存充足，无短缺物料。`;
      }
      parts.push(md);
    } else if (tool === 'compare_product_boms') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### BOM 对比未能完成\n\n${result?.message || '请核对两款产品的编码或型号。'}`);
        continue;
      }
      let md = `### BOM 架构两两深度对比\n\n`;
      md += `- **产品 A**：${d.productA?.code || '-'} · ${d.productA?.name || '-'} (${d.productA?.specs || '-'})\n`;
      md += `- **产品 B**：${d.productB?.code || '-'} · ${d.productB?.name || '-'} (${d.productB?.specs || '-'})\n`;
      md += `- **对比摘要**：相同子件 **${d.sameCount ?? 0}** 项，差异子件 **${d.differenceCount ?? 0}** 项\n\n`;
      const diffs = d.differences || [];
      if (diffs.length) {
        md += `| 物料编码 | 物料名称 | 规格型号 | A 用量 | B 用量 | 差异 (A-B) |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: | :---: |\n`;
        for (const df of diffs.slice(0, 15)) {
          md += `| ${df.materialCode || '-'} | ${df.materialName || '-'} | ${df.specs || '-'} | ${df.quantityA ?? 0} | ${df.quantityB ?? 0} | **${df.difference ?? 0}** |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_product_cost_analysis') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### 物料成本核算未能完成\n\n${result?.message || '请核对产品型号或BOM状态。'}`);
        continue;
      }
      let md = `### BOM 已维护物料成本核算\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'} (${d.product?.specs || '-'})\n\n`;
      md += `| 已知物料成本合计 | 未维护价格项数 | 价格是否完整 |\n`;
      md += `| :---: | :---: | :---: |\n`;
      md += `| **${formatMoney(d.knownMaterialCost, 4, '未维护')}** | ${d.missingPriceCount ?? 0} 项 | ${d.complete ? '完整' : '存在缺价项'} |\n\n`;
      const costItems = d.items || [];
      if (costItems.length) {
        md += `| 物料编码 | 物料名称 | 单台用量 | 维护单价 | 金额小计 |\n`;
        md += `| :--- | :--- | :---: | :---: | :---: |\n`;
        for (const ci of costItems.slice(0, 12)) {
          const uc = formatMoney(ci.unitCost, 4, '未维护');
          const sub = formatMoney(ci.subtotal, 4, '—');
          md += `| ${ci.materialCode || '-'} | ${ci.materialName || '-'} | ${ci.quantity} ${ci.unit || ''} | ${uc} | ${sub} |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_material_where_used') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### BOM 逆向溯源反查未能完成\n\n${result?.message || '请核对子物料编码。'}`);
        continue;
      }
      const parents = d.directParents || [];
      const productCount =
        d.productCount ?? new Set(parents.map((p) => p.productId ?? p.productCode)).size;
      const bomCount =
        d.bomCount ??
        d.totalCount ??
        new Set(parents.map((p) => p.bomId ?? `${p.productCode}:${p.version}`)).size;
      const referenceCount = d.referenceCount ?? parents.length;
      let md = `### BOM 逆向溯源反查结果\n\n`;
      md += `**子物料**：${d.material?.code || '-'} · ${d.material?.name || '-'} (${d.material?.specs || '-'})，**${productCount}** 个产品的 **${bomCount}** 份当前有效已审核 BOM 中共有 **${referenceCount}** 处直接引用：\n\n`;
      if (parents.length) {
        md += `| 父级成品编码 | 父级成品名称 | 成品规格 | BOM版本 | 单台用量 |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: |\n`;
        for (const p of parents.slice(0, 15)) {
          md += `| **${p.productCode || '-'}** | ${p.productName || '-'} | ${p.productSpecs || '-'} | ${p.version || '-'} | ${p.quantity} ${p.unit || p.unitName || ''} |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_finance_overview') {
      const arList = result?.data?.receivables?.data?.list || result?.data?.receivables?.data || [];
      const apList = result?.data?.payables?.data?.list || result?.data?.payables?.data || [];
      let md = `### 财务应收应付账款概览\n\n`;
      md += `- **应收账款当前页记录数**：**${Array.isArray(arList) ? arList.length : 0}** 笔 · [前往应收账款](/finance/ar/invoices)\n`;
      md += `- **应付账款当前页记录数**：**${Array.isArray(apList) ? apList.length : 0}** 笔 · [前往应付账款](/finance/ap/invoices)\n`;
      parts.push(md);
    } else if (tool === 'query_materials') {
      if (!items.length) {
        parts.push('### 物料主数据查询结果\n\n未检索到符合条件的物料档案。');
        continue;
      }
      let md = `### 物料主数据档案汇总\n\n共检索到 **${items.length}** 条物料档案：\n\n`;
      md += `| 物料编码 | 物料名称 | 规格型号 | 单位 | 安全库存 | 当前库存 |\n`;
      md += `| :--- | :--- | :--- | :---: | :---: | :---: |\n`;
      for (const m of items.slice(0, 12)) {
        md += `| **${m.code || '-'}** | ${m.name || '-'} | ${m.specs || m.specification || '-'} | ${m.unitName || m.unit || '个'} | ${m.safetyStock ?? 0} | ${m.stockQuantity ?? 0} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_purchase_orders') {
      const data = result?.data || {};
      const statistics = data.statistics || {};
      const summary = data.overdueSummary || {};
      const total = result.pagination?.total ?? data.total ?? items.length;
      const cell = (value) =>
        String(value ?? '-')
          .replace(/\|/g, '\\|')
          .replace(/\r?\n/g, ' ');
      let md = `### 采购订单${summary.filteredToOverdue ? '逾期核对' : '查询结果'}\n\n`;
      if (summary.asOfDate) md += `核对日期：${summary.asOfDate}。\n\n`;
      if (Number.isSafeInteger(statistics.overdueCount)) {
        md += `当前筛选和账号可见范围内，逾期未完成订单 **${statistics.overdueCount}** 张`;
        if (Number.isSafeInteger(statistics.pendingDeliveryOverdueCount)) {
          md += `；其中未交足 **${statistics.pendingDeliveryOverdueCount}** 张`;
        }
        if (Number.isSafeInteger(statistics.receivedButOpenOverdueCount)) {
          md += `，已交足、待检验或入库结案 **${statistics.receivedButOpenOverdueCount}** 张`;
        }
        md += '。\n\n';
        if (statistics.unknownFulfillmentOverdueCount > 0) {
          md += `另有 **${statistics.unknownFulfillmentOverdueCount}** 张逾期订单缺少有效明细，交付情况无法判断。\n\n`;
        }
        const missingDates =
          statistics.openMissingDeliveryDateCount ?? statistics.missingDeliveryDateCount;
        if (missingDates > 0) {
          md += `还有 **${missingDates}** 张未完成订单未设置交期，无法判断是否逾期。\n\n`;
        }
      }
      md += `本次列表匹配 **${total}** 张，当前页返回 **${items.length}** 张。\n\n`;
      if (items.length) {
        md += '| 订单号 | 供应商 | 交期 | 逾期天数 | 交付情况 | 状态 |\n';
        md += '| :--- | :--- | :--- | ---: | :--- | :--- |\n';
        const stages = {
          pending_delivery: '未交足',
          received_but_open: '已交足，待检验或入库结案',
          no_items: '缺少明细，交付情况待核对',
          invalid_items: '明细数量异常，交付情况待核对',
          completed: '已完成',
          cancelled: '已取消',
          awaiting_delivery: '未交足',
          awaiting_completion: '已交足，待结案',
          unknown: '缺少有效明细',
        };
        for (const order of items.slice(0, 12)) {
          const stage =
            stages[order.fulfillmentStage] || order.fulfillmentStage || '请查看订单明细';
          md += `| ${cell(order.orderNo || order.orderNumber)} | ${cell(order.supplierName)} | ${cell(order.expectedDeliveryDate || order.deliveryDate || '未设置')} | ${cell(order.overdueDays ?? '-')} | ${cell(stage)} | ${cell(getStatusLabel(order.status))} |\n`;
        }
        if (items.length > 12) md += '\n表格仅预览当前页前12张，完整当前页见查询回执。\n';
      } else {
        md +=
          total > 0
            ? '当前页没有记录，可返回前面的有效页查看明细。'
            : '当前列表没有符合筛选条件的订单。';
      }
      parts.push(md);
    } else if (tool === 'query_equipment') {
      if (!items.length) {
        parts.push('### 车间设备台账查询结果\n\n未检索到符合条件的设备记录。');
        continue;
      }
      let md = `### 车间设备台账汇总\n\n共检索到 **${items.length}** 台设备记录：\n\n`;
      md += `| 设备编号 | 设备名称 | 规格型号 | 安装位置 | 运行状态 | 负责人 |\n`;
      md += `| :--- | :--- | :--- | :--- | :---: | :--- |\n`;
      for (const eq of items.slice(0, 12)) {
        md += `| **${eq.code || '-'}** | ${eq.name || '-'} | ${eq.model || eq.specs || '-'} | ${eq.location || '-'} | ${eq.status || '-'} | ${eq.responsiblePerson || '-'} |\n`;
      }
      parts.push(md);
    } else {
      if (result?.success === false) {
        parts.push(`### 操作未能完成\n\n${result.message || '请检查参数或权限后重试。'}`);
        continue;
      }
      const toolTitleMap = {
        query_production_plans: '主生产计划 (MPS) 查询结果',
        query_production_reporting: '车间生产报工查询结果',
        query_purchase_orders: '采购订单查询结果',
        query_purchase_requisitions: '采购申请单查询结果',
        query_purchase_receipts: '采购到货收料查询结果',
        query_quality_records: '来料质量检验查询结果',
        query_quality_inspections: '质量检验综合查询结果',
        query_nonconforming_actions: '不合格品处置记录查询结果',
      };
      const title = toolTitleMap[tool] || '业务数据查询结果';
      if (!items.length) {
        parts.push(`### ${title}\n\n暂无符合条件的相关业务记录。`);
        continue;
      }
      let md = `### ${title}\n\n共检索到 **${items.length}** 条业务记录：\n\n`;
      md += `| 单据/编码 | 名称/对象 | 规格/关联单号 | 数量/合格数/金额 | 状态 |\n`;
      md += `| :--- | :--- | :--- | :---: | :--- |\n`;
      for (const row of items.slice(0, 12)) {
        const colCode =
          row.code ||
          row.orderNo ||
          row.orderNumber ||
          row.requisitionNumber ||
          row.receiptNo ||
          row.ncpNo ||
          row.inspectionNo ||
          row.reportNo ||
          row.planCode ||
          row.taskCode ||
          row.id ||
          '-';
        const colName =
          row.productName ||
          row.materialName ||
          row.supplierName ||
          row.operatorName ||
          row.name ||
          '-';
        const colSpec =
          row.specification ||
          row.specs ||
          row.purchaseOrderNo ||
          row.batchNo ||
          row.batchNumber ||
          row.requester ||
          '-';
        const colQty =
          row.quantity ??
          row.planQuantity ??
          row.qualifiedQuantity ??
          row.defectiveQuantity ??
          (row.totalAmount !== undefined ? formatMoney(row.totalAmount) : undefined) ??
          '-';
        const colStatus =
          row.status || row.result || row.inspectionResult || row.disposition || '-';
        md += `| **${colCode}** | ${colName} | ${colSpec} | ${colQty} | ${colStatus} |\n`;
      }
      parts.push(md);
    }
  }

  const notes = [
    ...new Set(
      results.filter(({ result }) => result.success && result.note).map(({ result }) => result.note)
    ),
  ];
  return [...parts, ...notes.map((note) => `> ${note}`)].join('\n\n');
}

function executionEntry(tool, args, result) {
  const actual = result && normalizedMutationResults.get(result);
  return { tool: actual?.tool || tool, args: actual?.args || args, result };
}

function executionEnvelope(results) {
  results = results.filter((entry) => entry.tool !== 'prepare_material_creation');
  if (!results.length) return { toolUsed: null, toolArgs: null, toolResult: null };
  return {
    toolUsed: results.map((item) => item.tool).join(', '),
    toolArgs: results.length === 1 ? results[0].args : results.map((item) => item.args),
    toolResult: results.length === 1 ? results[0].result : results,
  };
}

function untilAborted(work, signal) {
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      signal.removeEventListener('abort', aborted);
      callback(value);
    };
    const aborted = () => finish(reject, requestAbortError(signal.reason));
    // Always consume a late result/rejection after the caller has disconnected.
    work.then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error)
    );
    if (signal.aborted) aborted();
    else signal.addEventListener('abort', aborted, { once: true });
  });
}

module.exports = {
  cleanAgentReply,
  hasUnexpectedSummaryToolPlan,
  formatMoney,
  renderCandidateFallback,
  renderBusinessResultFallback,
  executionEntry,
  executionEnvelope,
  untilAborted,
};
