<template>
  <div :class="['ai-bom-result', `bom-${card.kind}`, { 'is-workbench': mode === 'workbench' }]">
    <p
      v-if="card.bomDependencyReview?.message"
      class="bom-result-note bom-dependency-review"
      role="status"
    >
      <strong>审核前需处理：</strong>{{ card.bomDependencyReview.message }}
    </p>
    <div v-for="(block, blockIndex) in card.blocks" :key="blockIndex" class="bom-result-block">
      <div :class="['bom-product-grid', { 'is-comparison': card.kind === 'comparison' }]">
        <div
          v-for="(product, productIndex) in block.products"
          :key="productIndex"
          class="bom-product"
        >
          <div class="bom-product-label">
            {{ product.label }}
            <span v-if="product.autoMatched" class="bom-match-tag">自动匹配</span>
          </div>
          <div class="bom-product-identity">
            <strong v-if="product.code" class="bom-code">{{ product.code }}</strong>
            <span v-if="product.name">{{ product.name }}</span>
          </div>
          <div v-if="product.specs" class="bom-product-specs">规格：{{ product.specs }}</div>
          <div v-if="product.unit" class="bom-product-specs">单位：{{ product.unit }}</div>
          <div v-if="product.materialTypeLabel" class="bom-product-specs">
            物料类型：{{ product.materialTypeLabel }}
          </div>
        </div>
      </div>

      <dl v-if="block.details.length" class="bom-info-grid">
        <div v-for="detail in block.details" :key="detail.label" class="bom-info-row">
          <dt>{{ detail.label }}</dt>
          <dd>{{ detail.value }}</dd>
        </div>
      </dl>

      <div
        :class="[
          'bom-kpi-grid',
          {
            'diff-kpi-grid': card.kind === 'comparison',
            'fea-kpi-grid': card.kind === 'feasibility',
          },
        ]"
      >
        <div
          v-for="metric in block.metrics"
          :key="metric.label"
          :class="['bom-kpi-cell', metric.tone]"
        >
          <div class="bom-kpi-value">{{ metric.value }}</div>
          <div class="bom-kpi-label">{{ metric.label }}</div>
        </div>
      </div>

      <div v-if="block.bottleneck" class="bom-bottleneck">
        <strong>瓶颈物料</strong>
        <span>{{ block.bottleneck }}</span>
      </div>
      <p v-if="block.notice" class="bom-result-note">{{ block.notice }}</p>

      <div v-for="table in block.tables" :key="table.key" :class="['bom-table-box', table.tone]">
        <h5 class="bom-table-caption">{{ table.title }}（{{ tableCount(table) }}）</h5>
        <div v-if="table.rows.length" class="bom-table-wrap" tabindex="0" :aria-label="table.title">
          <table>
            <thead>
              <tr>
                <th
                  v-for="column in table.columns"
                  :key="column.key"
                  :class="{ 'is-number': column.numeric }"
                  scope="col"
                >
                  {{ column.label }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, rowIndex) in visibleRows(table)" :key="rowIndex">
                <td
                  v-for="column in table.columns"
                  :key="column.key"
                  :class="{
                    'is-number': column.numeric,
                    'bom-code': column.key === 'materialCode',
                  }"
                >
                  {{ row[column.key] }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="bom-result-note">当前返回列表为空。</p>
        <p v-if="table.truncated" class="bom-result-note">
          本次返回的明细已截取，完整记录请在业务页面核对。
        </p>
      </div>
    </div>

    <div
      v-if="mode !== 'workbench' && ((showNavigation && actions.length) || showWorkbench)"
      class="ai-result-actions rc-action-bar"
    >
      <button
        v-for="(action, actionIndex) in showNavigation ? actions : []"
        :key="actionIndex"
        type="button"
        class="ai-result-action ai-bom-navigation-action"
        @click="$emit('navigate', action.route)"
      >
        {{ action.label }} →
      </button>
      <button
        v-if="showWorkbench"
        type="button"
        class="ai-result-action ai-bom-workbench-action"
        @click="$emit('workbench')"
      >
        {{ card.workbenchLabel }} →
      </button>
    </div>
  </div>
</template>

<script>
import { getAiMaterialTypeLabel, getAiNewMaterialLabel } from '@/utils/aiMaterialCreationForm';
// Only known business fields enter a rich card. Operation credentials and
// ambiguous, preview or recovery payloads stay in the shared result renderer.
const pick = (value, ...keys) => keys.reduce((found, key) => found ?? value?.[key], undefined);
const arrayField = (value, ...keys) => keys.map((key) => value?.[key]).find(Array.isArray);
const isScalar = (value) => ['string', 'number', 'boolean'].includes(typeof value);
const shown = (value) =>
  value === undefined || value === null || value === '' || !isScalar(value)
    ? '—'
    : typeof value === 'boolean'
      ? value
        ? '是'
        : '否'
      : String(value);
const textField = (value) => (isScalar(value) && value !== '' ? String(value) : '');
const identity = (value) => ({
  code: textField(
    pick(
      value,
      'code',
      'materialCode',
      'material_code',
      'mCode',
      'm_code',
      'productCode',
      'product_code'
    )
  ),
  name: textField(
    pick(
      value,
      'name',
      'materialName',
      'material_name',
      'mName',
      'm_name',
      'productName',
      'product_name'
    )
  ),
  specs: textField(
    pick(
      value,
      'specs',
      'specification',
      'materialSpecs',
      'material_specs',
      'mSpecs',
      'm_specs',
      'productSpecs',
      'product_specs'
    )
  ),
  unit: textField(pick(value, 'unit', 'unitName', 'unit_name', 'uName', 'u_name')),
  materialTypeLabel: getAiMaterialTypeLabel(pick(value, 'materialType', 'material_type')),
});
const hasIdentity = (value) => Boolean(value.code || value.name || value.specs);
const referenceFlag = (value) =>
  [true, 1, '1', 'true'].includes(value)
    ? true
    : [false, 0, '0', 'false'].includes(value)
      ? false
      : undefined;
const materialRow = (value) => ({
  materialCode: identity(value).code || undefined,
  materialName: identity(value).name || undefined,
  materialSpecs: identity(value).specs || undefined,
  unit: identity(value).unit || undefined,
  quantity: pick(value, 'quantity', 'qty', 'totalQuantity', 'total_quantity'),
  baseQuantity: pick(value, 'baseQuantity', 'base_quantity'),
  unitQty: pick(value, 'unitQuantity', 'unit_quantity', 'unitQty', 'unit_qty'),
  level: pick(value, 'level'),
  hasSubBom: referenceFlag(pick(value, 'hasSubBom', 'has_sub_bom')),
  refBomId: pick(value, 'refBomId', 'ref_bom_id'),
});
const calculatedQuantityFormat = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  maximumSignificantDigits: 15,
});
const cloneMaterialRow = (value) => {
  const row = materialRow(value);
  const numeric = (value) =>
    ['number', 'string'].includes(typeof value) &&
    String(value).trim() !== '' &&
    Number.isFinite(Number(value));
  if (
    row.unitQty === undefined &&
    numeric(row.quantity) &&
    numeric(row.baseQuantity) &&
    Number(row.quantity) >= 0 &&
    Number(row.baseQuantity) > 0
  ) {
    const unitQty = Number(row.quantity) / Number(row.baseQuantity);
    if (Number.isFinite(unitQty)) row.unitQty = calculatedQuantityFormat.format(unitQty);
  }
  return row;
};
const comparisonRow = (value) => ({
  ...materialRow(value),
  quantityA: pick(value, 'quantityA', 'quantity_a', 'qtyA', 'qty_a'),
  quantityB: pick(value, 'quantityB', 'quantity_b', 'qtyB', 'qty_b'),
  difference: pick(value, 'difference', 'diff', 'delta'),
});
const shortageRow = (value) => ({
  ...materialRow(value),
  unitQty: pick(value, 'unitQty', 'unit_qty', 'quantity'),
  required: pick(
    value,
    'required',
    'requiredTotal',
    'required_total',
    'requiredQuantity',
    'required_quantity'
  ),
  available: pick(
    value,
    'available',
    'currentStock',
    'current_stock',
    'availableQuantity',
    'available_quantity'
  ),
  shortage: pick(value, 'shortage', 'shortageQuantity', 'shortage_quantity'),
});
const adjustmentRow = (value) => ({
  ...materialRow(value),
  oldQty: pick(value, 'oldQty', 'old_qty', 'oldQuantity', 'old_quantity'),
  newQty: pick(value, 'newQty', 'new_qty', 'newQuantity', 'new_quantity'),
});
const column = (key, label, numeric = false) => ({ key, label, numeric });
const materialColumns = [
  column('materialCode', '物料编码'),
  column('materialName', '物料名称'),
  column('materialSpecs', '规格'),
  column('quantity', 'BOM 用量', true),
  column('baseQuantity', '基数', true),
  column('unitQty', '单台用量', true),
  column('unit', '单位'),
  column('level', '层级', true),
  column('hasSubBom', '引用子BOM'),
  column('refBomId', '引用BOM编号', true),
];
const comparisonColumns = [
  column('materialCode', '物料编码'),
  column('materialName', '物料名称'),
  column('materialSpecs', '规格'),
  column('quantityA', 'A 用量', true),
  column('quantityB', 'B 用量', true),
  column('difference', '差值 (A−B)', true),
  column('unit', '单位'),
];
const shortageColumns = [
  column('materialCode', '物料编码'),
  column('materialName', '物料名称'),
  column('materialSpecs', '规格'),
  column('required', '总需求', true),
  column('available', '可用库存', true),
  column('shortage', '缺料数量', true),
  column('unit', '单位'),
  column('unitQty', '单台用量', true),
];
const adjustmentColumns = [
  column('materialCode', '物料编码'),
  column('materialName', '物料名称'),
  column('materialSpecs', '规格'),
  column('oldQty', '原单台用量', true),
  column('newQty', '调整后单台用量', true),
  column('unit', '单位'),
];
function makeTable(key, title, values, mapRow, fields, total, tone = '') {
  if (!Array.isArray(values)) return null;
  const records = values
    .filter((value) => value && typeof value === 'object' && !Array.isArray(value))
    .map(mapRow);
  const columns = fields.filter((field) => records.some((row) => row[field.key] !== undefined));
  return {
    key,
    title,
    columns,
    total,
    tone,
    truncated: total !== undefined && Number(total) > records.length,
    rows: records.map((row) =>
      Object.fromEntries(columns.map(({ key }) => [key, shown(row[key])]))
    ),
  };
}
const metric = (label, value, tone = '') => ({ label, value: shown(value), tone });
const detail = (label, value) =>
  value === undefined || value === null || value === '' ? [] : [{ label, value: shown(value) }];
const bomId = (data) => pick(data, 'bomId', 'bom_id');
const bomStatusLabels = {
  draft: '草稿',
  unapproved: '未审核',
  approved: '已审核',
  active: '启用',
  inactive: '停用',
  1: '启用',
  0: '停用',
};
function bomStatus(data) {
  return [
    ...new Set(
      [
        pick(data, 'bomStatus', 'bom_status', 'status'),
        pick(data, 'approvalStatus', 'approval_status'),
      ]
        .filter((value) => isScalar(value) && value !== '')
        .map((value) => bomStatusLabels[value] || String(value))
    ),
  ].join(' · ');
}
const isDraft = (data, state) =>
  state.code === 'draft' ||
  pick(data, 'bomStatus', 'bom_status', 'status') === 'draft' ||
  pick(data, 'approvalStatus', 'approval_status') === 'unapproved';
const product = (value, label, extra = {}) => ({ ...identity(value), label, ...extra });
const emptyBlock = () => ({
  products: [],
  details: [],
  metrics: [],
  tables: [],
  notice: '',
  bottleneck: '',
});
const totalItems = (data, items) =>
  pick(
    data,
    'totalItems',
    'total_items',
    'itemsCount',
    'items_count',
    'detailsCount',
    'details_count'
  ) ?? items?.length;
const queryTypes = {
  query_product_bom_details: 'bom_details',
  query_product_bom_material: 'bom',
  compare_product_boms: 'bom_comparison',
  check_bom_stock_feasibility: 'bom_feasibility',
  clone_material_and_bom: 'material_cloned',
};

export function normalizeAiAgentBomResult(result, state, operationStatus = {}, tool = '') {
  if (
    result?.success !== true ||
    (result.executed === false && result.type !== 'bom_details') ||
    pick(result, 'isConsensus', 'is_consensus') ||
    !['completed', 'draft'].includes(state?.code) ||
    ['unknown', 'rejected', 'unavailable'].includes(operationStatus.outcome) ||
    (result.operationId && result.executed !== true) ||
    (Array.isArray(result.candidates) && result.candidates.length)
  )
    return null;
  const data = result.data;
  if (
    !data ||
    typeof data !== 'object' ||
    pick(data, 'isConsensus', 'is_consensus') ||
    (Array.isArray(data.candidates) && data.candidates.length)
  )
    return null;
  const toolName = Array.isArray(tool) ? tool[0] : String(tool).split(',')[0].trim();
  const type = result.type || queryTypes[toolName];

  if (type === 'bom' || type === 'bom_details') {
    const editable = type === 'bom_details';
    if (editable && Array.isArray(data)) return null;
    const groups = Array.isArray(data) ? data : [data];
    const blocks = [];
    const targets = [];
    for (const group of groups) {
      if (
        !group ||
        pick(group, 'hasBom', 'has_bom', 'bomExists', 'bom_exists') === false ||
        pick(group, 'isConsensus', 'is_consensus') ||
        (Array.isArray(group.candidates) && group.candidates.length)
      )
        return null;
      const items = arrayField(group, 'items');
      const currentProduct = product(group.product || group, '产品');
      if (!hasIdentity(currentProduct) || !items || (!items.length && !bomId(group))) return null;
      const count = totalItems(group, items);
      const status = bomStatus(group);
      const block = emptyBlock();
      const draft = editable && isDraft(group, state);
      block.products = [currentProduct];
      block.details = [...detail('BOM 编号', bomId(group)), ...detail('BOM 版本', group.version)];
      block.metrics = [
        metric('子物料项数', count, 'primary'),
        ...(status ? [metric('BOM 状态', status)] : []),
      ];
      block.tables = [
        makeTable(
          'items',
          editable ? 'BOM 原始明细' : 'BOM 子物料清单',
          items,
          editable ? cloneMaterialRow : materialRow,
          editable
            ? materialColumns
            : materialColumns.map((field) =>
                field.key === 'quantity' ? { ...field, label: '累计用量' } : field
              ),
          count
        ),
      ];
      if (editable)
        block.notice = [
          draft ? '当前 BOM 草稿尚未审核，审核后生效。' : '',
          '单台用量 = BOM 用量 ÷ 基数。',
        ]
          .filter(Boolean)
          .join(' ');
      blocks.push(block);
      targets.push({
        product: currentProduct,
        bomId: bomId(group),
        label: draft
          ? '打开此 BOM 草稿'
          : groups.length > 1
            ? `打开 ${currentProduct.code || currentProduct.name} 的 BOM`
            : '打开此 BOM',
      });
    }
    return blocks.length
      ? {
          kind: editable ? 'details' : 'expansion',
          title: editable
            ? isDraft(data, state)
              ? '当前 BOM 草稿原始明细'
              : 'BOM 原始明细'
            : 'BOM 多级正向展开穿透',
          blocks,
          targets,
          workbenchLabel: editable ? '在工作台查看 BOM 明细' : '在工作台查看 BOM 清单',
        }
      : null;
  }

  if (Array.isArray(data)) return null;
  if (type === 'bom_comparison') {
    const productA = product(pick(data, 'productA', 'product_a'), '产品 A');
    const productB = product(pick(data, 'productB', 'product_b'), '产品 B');
    if (!hasIdentity(productA) || !hasIdentity(productB)) return null;
    const summary = data.summary || {};
    const differences = arrayField(data, 'differences', 'diffQuantityItems', 'diff_quantity_items');
    const onlyA = arrayField(data, 'onlyInA', 'only_in_a', 'onlyInAItems', 'only_in_a_items');
    const onlyB = arrayField(data, 'onlyInB', 'only_in_b', 'onlyInBItems', 'only_in_b_items');
    const sameItems = arrayField(data, 'sameItems', 'same_items');
    const sameCount =
      pick(data, 'sameCount', 'same_count') ??
      pick(summary, 'sameCount', 'same_count') ??
      sameItems?.length;
    const differenceCount =
      pick(data, 'differenceCount', 'difference_count') ??
      pick(summary, 'qtyDiffCount', 'qty_diff_count', 'differenceCount', 'difference_count') ??
      differences?.length;
    const onlyACount =
      pick(data, 'onlyInACount', 'only_in_a_count') ??
      pick(summary, 'onlyInACount', 'only_in_a_count') ??
      onlyA?.length;
    const onlyBCount =
      pick(data, 'onlyInBCount', 'only_in_b_count') ??
      pick(summary, 'onlyInBCount', 'only_in_b_count') ??
      onlyB?.length;
    const block = emptyBlock();
    block.products = [productA, productB];
    block.metrics = [
      metric('相同子件', sameCount, 'success'),
      metric('差异子件', differenceCount, 'warning'),
      metric('A 独有件', onlyACount, 'primary'),
      metric('B 独有件', onlyBCount, 'primary'),
    ];
    block.tables = [
      makeTable(
        'differences',
        '用量差异明细',
        differences,
        comparisonRow,
        comparisonColumns,
        differenceCount,
        'warning'
      ),
      makeTable('onlyA', 'A 独有子件', onlyA, materialRow, materialColumns, onlyACount),
      makeTable('onlyB', 'B 独有子件', onlyB, materialRow, materialColumns, onlyBCount),
    ].filter(Boolean);
    if (onlyACount === undefined || onlyBCount === undefined)
      block.notice = '当前结果未提供完整的独有子件统计。';
    return {
      kind: 'comparison',
      title: 'BOM 架构两两差异比对',
      blocks: [block],
      targets: [
        { product: productA, label: '查看产品 A 的 BOM' },
        { product: productB, label: '查看产品 B 的 BOM' },
      ],
      workbenchLabel: '在工作台查看差异明细',
    };
  }

  if (type === 'bom_feasibility') {
    const currentProduct = product(data.product || data, '产品');
    if (!hasIdentity(currentProduct)) return null;
    const summary = data.summary || {};
    const shortages = arrayField(data, 'shortages');
    const count =
      pick(data, 'shortageCount', 'shortage_count', 'shortageItemsCount', 'shortage_items_count') ??
      pick(
        summary,
        'shortageCount',
        'shortage_count',
        'shortageItemsCount',
        'shortage_items_count'
      ) ??
      shortages?.length;
    const total =
      pick(data, 'totalItems', 'total_items') ?? pick(summary, 'totalItems', 'total_items');
    let rate = pick(data, 'kitRate', 'kit_rate') ?? pick(summary, 'kitRate', 'kit_rate');
    if (
      rate === undefined &&
      Number(total) > 0 &&
      count !== undefined &&
      Number(count) >= 0 &&
      Number(count) <= Number(total)
    ) {
      rate = Math.round(((Number(total) - Number(count)) / Number(total)) * 1000) / 10;
    }
    if (rate !== undefined && rate !== null && rate !== '' && Number.isFinite(Number(rate)))
      rate = `${rate}%`;
    const block = emptyBlock();
    block.products = [currentProduct];
    block.details = [
      ...detail('计划数量', pick(data, 'planQuantity', 'plan_quantity')),
      ...detail('BOM 编号', bomId(data)),
    ];
    block.metrics = [
      metric(
        '最大可生产套数',
        pick(data, 'maxProducibleSets', 'max_producible_sets') ??
          pick(summary, 'maxProducibleSets', 'max_producible_sets'),
        'primary'
      ),
      metric('齐套物料占比', rate),
      metric('缺料项数', count, Number(count) > 0 ? 'danger' : ''),
    ];
    const bottleneck =
      pick(data, 'bottleneck', 'bottleneckMaterial', 'bottleneck_material') ??
      pick(summary, 'bottleneck');
    if (typeof bottleneck === 'string') block.bottleneck = bottleneck;
    else if (bottleneck && typeof bottleneck === 'object') {
      const item = shortageRow(bottleneck);
      block.bottleneck = [
        item.materialCode,
        item.materialName,
        item.materialSpecs,
        ...detail('总需求', item.required).map((entry) => `${entry.label} ${entry.value}`),
        ...detail('可用库存', item.available).map((entry) => `${entry.label} ${entry.value}`),
        ...detail('缺料数量', item.shortage).map((entry) => `${entry.label} ${entry.value}`),
        item.unit,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    block.tables = [
      makeTable(
        'shortages',
        '缺料补货清单',
        shortages,
        shortageRow,
        shortageColumns,
        count,
        'danger'
      ),
    ].filter(Boolean);
    return {
      kind: 'feasibility',
      title: '生产齐套与缺料瓶颈',
      blocks: [block],
      targets: [{ product: currentProduct, bomId: bomId(data), label: '打开产品 BOM' }],
      workbenchLabel: '在工作台查看缺料清单',
    };
  }

  if (type === 'material_cloned') {
    const created = pick(data, 'newMaterial', 'new_material');
    const newMaterial = product(
      created,
      getAiNewMaterialLabel(pick(created, 'materialType', 'material_type'))
    );
    if (!hasIdentity(newMaterial)) return null;
    const reference = pick(data, 'referenceMother', 'reference_mother');
    const source = pick(data, 'sourceMaterial', 'source_material');
    const baseline = product(reference || source, '基准参考母件', {
      autoMatched:
        pick(reference, 'autoMatched', 'auto_matched') === true ||
        pick(data, 'autoMatched', 'auto_matched') === true,
    });
    const sourceProduct = product(source, '克隆来源');
    const clonedFlag = pick(data, 'bomCloned', 'bom_cloned');
    const cloned = clonedFlag === true || (clonedFlag === undefined && Boolean(bomId(data)));
    const draft = cloned && isDraft(data, state);
    const items = arrayField(data, 'items');
    const count =
      (cloned
        ? pick(
            data,
            'clonedDetailsCount',
            'cloned_details_count',
            'detailsCount',
            'details_count',
            'itemsCount',
            'items_count'
          )
        : pick(
            data,
            'detailsCount',
            'details_count',
            'itemsCount',
            'items_count',
            'totalItems',
            'total_items'
          )) ?? items?.length;
    const status = bomStatus(data);
    const block = emptyBlock();
    block.products = [newMaterial, ...(hasIdentity(baseline) ? [baseline] : [])];
    if (
      reference &&
      hasIdentity(sourceProduct) &&
      [sourceProduct.code, sourceProduct.name, sourceProduct.specs].join('|') !==
        [baseline.code, baseline.name, baseline.specs].join('|')
    )
      block.products.push(sourceProduct);
    block.details = cloned
      ? [
          ...detail('新 BOM 编号', bomId(data)),
          ...detail('BOM 版本', data.version),
          ...detail('BOM 状态', status),
        ]
      : [];
    block.metrics = [
      metric('BOM 处理', cloned ? (draft ? '已生成草稿' : '已克隆') : '未克隆'),
      ...(cloned || count !== undefined
        ? [metric(cloned ? '克隆子件项数' : '返回子件项数', count, 'primary')]
        : []),
    ];
    block.notice = draft
      ? 'BOM 已生成草稿，审核后生效。'
      : !cloned
        ? '本次未克隆 BOM，请在业务页面核对物料档案。'
        : '';
    block.tables = [
      makeTable(
        'items',
        cloned ? '克隆 BOM 子物料明细' : '返回的子物料明细',
        items,
        cloneMaterialRow,
        materialColumns,
        count
      ),
      makeTable(
        'adjustments',
        '单台用量调整',
        arrayField(data, 'adjustments'),
        adjustmentRow,
        adjustmentColumns
      ),
    ].filter(Boolean);
    if (items?.some((item) => pick(item, 'baseQuantity', 'base_quantity') !== undefined)) {
      block.notice = [block.notice, '单台用量 = BOM 用量 ÷ 基数；调整表同样显示单台用量。']
        .filter(Boolean)
        .join(' ');
    }
    return {
      kind: 'clone',
      bomCloned: cloned,
      draft,
      ...(data.bomDependencyReview?.message
        ? { bomDependencyReview: data.bomDependencyReview }
        : {}),
      title: draft
        ? `${newMaterial.materialTypeLabel || '物料'}已建档，BOM 已生成草稿`
        : cloned
          ? `${newMaterial.materialTypeLabel || '物料'}与 BOM 克隆结果`
          : `${newMaterial.materialTypeLabel || '物料'}已建档，未克隆 BOM`,
      newMaterial,
      blocks: [block],
      targets: cloned
        ? [
            {
              product: newMaterial,
              bomId: bomId(data),
              label: draft ? '打开新 BOM 草稿' : '打开新 BOM',
            },
          ]
        : [],
      workbenchLabel: '在工作台查看克隆结果',
    };
  }
  return null;
}
</script>

<script setup>
const props = defineProps({
  card: { type: Object, required: true },
  mode: { type: String, default: 'message' },
  actions: { type: Array, default: () => [] },
  showWorkbench: { type: Boolean, default: false },
  showNavigation: { type: Boolean, default: true },
});
defineEmits(['navigate', 'workbench']);
const visibleRows = (table) =>
  props.mode === 'workbench' || props.card.kind !== 'clone' ? table.rows : table.rows.slice(0, 5);
const tableCount = (table) =>
  [
    props.mode !== 'workbench' && props.card.kind === 'clone' && table.rows.length > 5
      ? '前 5 项'
      : '',
    table.truncated
      ? `已返回 ${table.rows.length} 项 / 共 ${shown(table.total)} 项`
      : `共 ${table.rows.length} 项`,
  ]
    .filter(Boolean)
    .join(' / ');
</script>

<style scoped>
.ai-bom-result {
  margin-top: 12px;
  min-width: 0;
}
.bom-result-block + .bom-result-block {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
}
.bom-product-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}
.bom-product {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-section, #f8fafc);
}
.bom-product-label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}
.bom-product-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  margin-top: 4px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bom-product-specs {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-text-secondary, #64748b);
  overflow-wrap: anywhere;
}
.bom-code {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
}
strong.bom-code {
  color: var(--color-primary, #2563eb);
  font-size: 14px;
}
.bom-match-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--color-primary-light-9, #eff6ff);
  color: var(--color-primary, #2563eb);
}
.bom-info-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin: 10px 0;
}
.bom-info-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}
.bom-info-row dt {
  color: var(--color-text-secondary, #64748b);
}
.bom-info-row dd {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.bom-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 8px;
  margin-bottom: 12px;
}
.diff-kpi-grid {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.fea-kpi-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}
.bom-kpi-cell {
  min-width: 0;
  padding: 10px 8px;
  border-radius: 8px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  background: var(--color-bg-section, #f8fafc);
  text-align: center;
}
.bom-kpi-value {
  font-size: 18px;
  font-weight: 600;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.bom-kpi-label {
  margin-top: 4px;
  color: var(--color-text-secondary, #5e554a);
  font-size: 12px;
}
.primary .bom-kpi-value {
  color: var(--color-primary, #2563eb);
}
.success .bom-kpi-value {
  color: var(--color-success, #047857);
}
.warning .bom-kpi-value {
  color: var(--color-warning, #b45309);
}
.danger .bom-kpi-value {
  color: var(--color-danger, #dc2626);
}
.bom-bottleneck {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 12px 0;
  padding: 12px;
  border: 1px solid var(--color-danger, #dc2626);
  border-radius: 8px;
  background: var(--color-danger-light, #fef2f2);
  color: var(--color-danger, #dc2626);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.bom-table-box {
  margin-top: 12px;
}
.bom-table-caption {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}
.bom-table-box.danger .bom-table-caption {
  color: var(--color-danger, #b91c1c);
}
.bom-table-box.warning .bom-table-caption {
  color: var(--color-warning, #a16207);
}
.bom-table-wrap {
  max-width: 100%;
  max-height: 340px;
  overflow: auto;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
}
.is-workbench .bom-table-wrap {
  max-height: 540px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
th,
td {
  padding: 8px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--color-border-base, #e2e8f0);
}
th {
  background: var(--color-bg-section, #f8fafc);
  font-weight: 600;
}
tbody tr:last-child td {
  border-bottom: 0;
}
.is-number {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.bom-result-note {
  margin: 8px 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary, #64748b);
  overflow-wrap: anywhere;
}
.rc-action-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.ai-result-action {
  border: 1px solid var(--color-border-base, #e2e8f0);
  color: var(--color-text-regular, #334155);
  border-radius: var(--radius-sm, 6px);
  padding: 4px 12px;
  min-height: 28px;
  background: var(--color-bg-base, #fff);
  cursor: pointer;
  font: inherit;
  font-weight: 500;
  transition:
    background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}
.ai-result-action:hover {
  background: var(--color-bg-hover, #f8fafc);
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary-text, var(--color-primary, #2563eb));
}
.ai-result-action:active {
  transform: scale(0.98);
}
.ai-result-action:focus-visible,
.bom-table-wrap:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: 2px;
}
.ai-bom-workbench-action {
  background: var(--color-primary, #2563eb);
  border-color: var(--color-primary, #2563eb);
  color: var(--color-on-primary, #fff);
}
.ai-bom-workbench-action:hover {
  background: var(--color-primary-dark-2, #1d4ed8);
  border-color: var(--color-primary-dark-2, #1d4ed8);
  color: var(--color-on-primary, #fff);
}
</style>
