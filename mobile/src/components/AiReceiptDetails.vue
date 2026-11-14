<template>
  <div class="ai-receipt-details">
    <p
      v-if="receipt.tool === 'query_materials' && receipt.args?.keyword"
      class="detail-scope query-condition"
    >
      查询条件：检索词：{{ receipt.args.keyword }}
    </p>
    <section
      v-if="receipt.mutationDetails?.title"
      class="tool-mutation-summary"
      aria-label="已保存业务结果"
    >
      <h4>{{ receipt.mutationDetails.title }}</h4>
      <div
        v-if="receipt.mutationDetails.formGroups?.length"
        class="tool-bom-result-form"
        :class="{ 'tool-material-result-form': receipt.mutationDetails.formType === 'material' }"
        :aria-label="receipt.mutationDetails.formLabel || 'BOM保存结果表单'"
      >
        <fieldset
          v-for="group in receipt.mutationDetails.formGroups"
          :key="group.key"
          class="bom-form-group"
          :data-group="group.key"
        >
          <legend>{{ group.title }}</legend>
          <dl class="bom-form-fields">
            <div
              v-for="(field, index) in group.fields"
              :key="index"
              :class="{ 'form-field-wide': field.wide }"
            >
              <dt>{{ field.label }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
          <div v-if="group.code" class="code-actions">
            <button
              type="button"
              class="tool-copy-code"
              :aria-label="`复制${group.codeLabel || '编码'} ${group.code}`"
              @click.stop="$emit('copy-code', group.code)"
            >
              复制{{ group.codeLabel || '编码' }}
            </button>
            <button
              type="button"
              class="tool-select-code"
              :aria-label="`填入下一问 ${group.code}`"
              @click.stop="$emit('select-code', group.code)"
            >
              填入下一问
            </button>
          </div>
        </fieldset>
      </div>
      <ol
        v-if="
          !receipt.mutationDetails.formGroups?.length && receipt.mutationDetails.materials.length
        "
        class="result-rows mutation-materials"
      >
        <li v-for="material in receipt.mutationDetails.materials.slice(0, 1)" :key="material.key">
          <strong class="material-role">{{ material.label }}</strong>
          <dl class="result-fields">
            <div v-for="(field, index) in material.fields" :key="index">
              <dt>{{ field.label }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
          <div v-if="material.code" class="code-actions">
            <button
              type="button"
              class="tool-copy-code"
              :aria-label="`复制${material.codeLabel || '编码'} ${material.code}`"
              @click.stop="$emit('copy-code', material.code)"
            >
              复制{{ material.codeLabel || '编码' }}
            </button>
            <button
              type="button"
              class="tool-select-code"
              :aria-label="`填入下一问 ${material.code}`"
              @click.stop="$emit('select-code', material.code)"
            >
              填入下一问
            </button>
          </div>
        </li>
      </ol>
      <p
        v-for="(warning, index) in receipt.mutationDetails.warnings"
        :key="index"
        class="detail-scope mutation-warning"
      >
        {{ warning }}
      </p>
      <details
        v-if="
          (receipt.mutationDetails.formGroups?.length
            ? receipt.mutationDetails.detailGroups?.length
            : receipt.mutationDetails.materials.length > 1 ||
              receipt.mutationDetails.facts.length) || receipt.mutationDetails.sections.length
        "
        class="tool-mutation-details"
        :class="{ 'tool-mutation-items': receipt.mutationDetails.sections.length }"
      >
        <summary>
          {{
            receipt.mutationDetails.formGroups?.length
              ? receipt.mutationDetails.detailsLabel || '更多BOM明细'
              : '查看已保存的业务明细'
          }}
        </summary>
        <div v-if="receipt.mutationDetails.detailGroups?.length" class="bom-detail-groups">
          <fieldset
            v-for="group in receipt.mutationDetails.detailGroups"
            :key="group.key"
            class="bom-form-group"
            :data-group="group.key"
          >
            <legend>{{ group.title }}</legend>
            <dl class="bom-form-fields">
              <div v-for="(field, index) in group.fields" :key="index">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
          </fieldset>
        </div>
        <ol
          v-if="
            !receipt.mutationDetails.formGroups?.length &&
            receipt.mutationDetails.materials.length > 1
          "
          class="result-rows mutation-materials"
        >
          <li v-for="material in receipt.mutationDetails.materials.slice(1)" :key="material.key">
            <strong class="material-role">{{ material.label }}</strong>
            <dl class="result-fields">
              <div v-for="(field, index) in material.fields" :key="index">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
            <div v-if="material.code" class="code-actions">
              <button
                type="button"
                class="tool-copy-code"
                :aria-label="`复制${material.codeLabel || '编码'} ${material.code}`"
                @click.stop="$emit('copy-code', material.code)"
              >
                复制{{ material.codeLabel || '编码' }}
              </button>
              <button
                type="button"
                class="tool-select-code"
                :aria-label="`填入下一问 ${material.code}`"
                @click.stop="$emit('select-code', material.code)"
              >
                填入下一问
              </button>
            </div>
          </li>
        </ol>
        <dl
          v-if="!receipt.mutationDetails.formGroups?.length && receipt.mutationDetails.facts.length"
          class="result-fields mutation-facts"
        >
          <div v-for="(field, index) in receipt.mutationDetails.facts" :key="index">
            <dt>{{ field.label }}</dt>
            <dd>{{ field.value }}</dd>
          </div>
        </dl>
        <p v-if="receipt.mutationDetails.scope" class="detail-scope">
          {{ receipt.mutationDetails.scope }}
        </p>
        <section
          v-for="section in receipt.mutationDetails.sections"
          :key="section.key"
          class="query-section"
        >
          <h4>{{ section.title }}（{{ section.rows.length }} 条）</h4>
          <ol class="result-rows">
            <li v-for="row in section.rows" :key="row.key" class="tool-mutation-row">
              <dl class="result-fields">
                <div v-for="(field, index) in row.fields" :key="index">
                  <dt>{{ field.label }}</dt>
                  <dd>{{ field.value }}</dd>
                </div>
              </dl>
              <div v-if="row.code" class="code-actions">
                <button
                  type="button"
                  class="tool-copy-code"
                  :aria-label="`复制编码 ${row.code}`"
                  @click.stop="$emit('copy-code', row.code)"
                >
                  复制编码
                </button>
                <button
                  type="button"
                  class="tool-select-code"
                  :aria-label="`填入下一问 ${row.code}`"
                  @click.stop="$emit('select-code', row.code)"
                >
                  填入下一问
                </button>
              </div>
            </li>
          </ol>
        </section>
      </details>
    </section>

    <div v-if="receipt.previewItems?.length" class="tool-preview-items">
      <table>
        <caption>
          提交前明细（{{
            receipt.previewItems.length
          }}
          项）
        </caption>
        <thead>
          <tr>
            <th scope="col">子件 / 物料</th>
            <th scope="col">数量 / 用量调整</th>
            <th scope="col">单位</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(item, index) in receipt.previewItems" :key="index">
            <td>{{ item.material || '—' }}</td>
            <td>{{ item.quantity || '—' }}</td>
            <td>{{ item.unit || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <section
      v-if="receipt.queryDetails?.candidates.length"
      class="tool-candidates"
      aria-label="物料候选"
    >
      <h4>候选物料编码</h4>
      <p class="detail-scope">{{ receipt.queryDetails.candidatesScope }}</p>
      <ol class="result-rows">
        <li
          v-for="candidate in receipt.queryDetails.candidates"
          :key="candidate.key"
          class="tool-candidate-row"
        >
          <strong v-if="candidate.code" class="candidate-code">{{ candidate.code }}</strong>
          <dl class="result-fields">
            <div v-for="(field, index) in candidate.fields" :key="index">
              <dt>{{ field.label }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
          <div v-if="candidate.code" class="code-actions">
            <button
              type="button"
              class="tool-copy-code"
              :aria-label="`复制编码 ${candidate.code}`"
              @click.stop="$emit('copy-code', candidate.code)"
            >
              复制编码
            </button>
            <button
              type="button"
              class="tool-select-code"
              :aria-label="`填入下一问 ${candidate.code}`"
              @click.stop="$emit('select-code', candidate.code)"
            >
              填入下一问
            </button>
          </div>
        </li>
      </ol>
    </section>

    <details
      v-if="
        receipt.queryDetails?.sections.length ||
        receipt.queryDetails?.facts.length ||
        receipt.queryDetails?.fullFacts?.length ||
        receipt.queryDetails?.factGroups?.length ||
        receipt.queryDetails?.fullFactGroups?.length
      "
      open
      class="tool-query-results"
    >
      <summary>查看返回的查询明细</summary>
      <p class="detail-scope">{{ receipt.queryDetails.scope }}</p>
      <div v-if="receipt.queryDetails.factGroups?.length" class="query-fact-groups">
        <section
          v-for="group in receipt.queryDetails.factGroups"
          :key="group.key"
          class="query-fact-group"
          :data-group="group.key"
          :aria-label="group.title"
        >
          <h4>{{ group.title }}</h4>
          <dl class="result-fields query-fact-form">
            <div v-for="(field, index) in group.fields" :key="index">
              <dt>{{ field.label }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
        </section>
      </div>
      <dl v-else-if="receipt.queryDetails.facts.length" class="result-fields query-facts">
        <div v-for="(field, index) in receipt.queryDetails.facts" :key="index">
          <dt>{{ field.label }}</dt>
          <dd>{{ field.value }}</dd>
        </div>
      </dl>
      <details
        v-if="receipt.queryDetails.fullFactGroups?.length || receipt.queryDetails.fullFacts?.length"
        class="tool-query-full-details"
      >
        <summary>
          {{
            receipt.queryDetails.fullFactGroups?.length
              ? '其他统计与判定规则'
              : '查看完整统计与判定规则'
          }}
        </summary>
        <div
          v-if="receipt.queryDetails.fullFactGroups?.length"
          class="query-fact-groups query-full-fact-groups"
        >
          <section
            v-for="group in receipt.queryDetails.fullFactGroups"
            :key="group.key"
            class="query-fact-group"
            :data-group="group.key"
            :aria-label="group.title"
          >
            <h4>{{ group.title }}</h4>
            <dl class="result-fields query-fact-form">
              <div v-for="(field, index) in group.fields" :key="index">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
          </section>
        </div>
        <dl v-else class="result-fields query-full-facts">
          <div v-for="(field, index) in receipt.queryDetails.fullFacts" :key="index">
            <dt>{{ field.label }}</dt>
            <dd>{{ field.value }}</dd>
          </div>
        </dl>
      </details>
      <section
        v-for="section in receipt.queryDetails.sections"
        :key="section.key"
        class="query-section"
      >
        <h4>{{ section.title }}（{{ section.rows.length }} 条）</h4>
        <p v-if="!section.rows.length" class="detail-scope">本次查询没有返回记录。</p>
        <ol v-else class="result-rows">
          <li v-for="row in section.rows" :key="row.key" class="tool-query-row">
            <dl class="result-fields query-row-summary">
              <div v-for="(field, index) in row.summaryFields || row.fields" :key="index">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
            <details v-if="row.detailFields?.length" class="tool-query-row-full-details">
              <summary>查看完整物料档案</summary>
              <dl class="result-fields">
                <div v-for="(field, index) in row.detailFields" :key="index">
                  <dt>{{ field.label }}</dt>
                  <dd>{{ field.value }}</dd>
                </div>
              </dl>
            </details>
            <div v-if="row.code || row.copyText" class="code-actions">
              <button
                v-if="row.copyText"
                type="button"
                class="tool-copy-record"
                :aria-label="`复制完整明细 ${row.code || row.key}`"
                @click.stop="copyRecord(row)"
              >
                复制完整明细
              </button>
              <template v-if="row.code">
                <button
                  type="button"
                  class="tool-copy-code"
                  :aria-label="`复制${row.codeLabel || '编码'} ${row.code}`"
                  @click.stop="$emit('copy-code', row.code)"
                >
                  复制{{ row.codeLabel || '编码' }}
                </button>
                <button
                  type="button"
                  class="tool-select-code"
                  :aria-label="`填入下一问 ${row.code}`"
                  @click.stop="$emit('select-code', row.code)"
                >
                  填入下一问
                </button>
              </template>
            </div>
          </li>
        </ol>
      </section>
    </details>
  </div>
</template>

<script setup>
  import { showToast } from 'vant'

  defineProps({ receipt: { type: Object, required: true } })
  defineEmits(['copy-code', 'select-code'])

  async function copyRecord(row) {
    if (typeof row.copyText !== 'string' || !row.copyText.trim()) return
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(row.copyText)
      else {
        const field = document.createElement('textarea')
        field.value = row.copyText
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.appendChild(field)
        try {
          field.select()
          if (!document.execCommand('copy')) throw new Error('复制失败')
        } finally {
          field.remove()
        }
      }
      showToast('完整明细已复制')
    } catch {
      showToast('复制失败，请展开完整明细后选择文字复制')
    }
  }
</script>

<style scoped lang="scss">
  .ai-receipt-details {
    width: 100%;
    min-width: 0;
  }
  .tool-preview-items {
    overflow-x: auto;
    margin: 8px 0;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    text-align: left;
  }
  caption {
    text-align: left;
    font-weight: 600;
    padding: 4px 0;
  }
  th,
  td {
    padding: 6px;
    border: 1px solid var(--border-subtle, #e2e8f0);
    overflow-wrap: anywhere;
  }
  th {
    background: var(--bg-tertiary, #f1f5f9);
  }
  .tool-query-results,
  .tool-candidates {
    margin: 8px 0;
    font-size: 12px;
  }
  .tool-mutation-summary {
    margin: 8px 0;
    font-size: 12px;
  }
  .tool-bom-result-form,
  .bom-detail-groups {
    display: grid;
    gap: 12px;
    margin: 12px 0;
    container-type: inline-size;
  }
  .bom-form-group {
    min-width: 0;
    margin: 0;
    padding: 10px;
    border: 1px solid var(--border-subtle, #e2e8f0);
    border-radius: 8px;
    background: var(--bg-secondary, #f8fafc);
  }
  .bom-form-group legend {
    padding: 0 5px;
    color: var(--text-primary, #1e293b);
    font-size: 13px;
    font-weight: 600;
    line-height: 1.5;
  }
  .bom-form-fields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin: 0;
  }
  .bom-form-fields > div {
    min-width: 0;
  }
  .bom-form-fields dt {
    margin: 0 0 4px;
    line-height: 1.5;
  }
  .bom-form-fields dd {
    min-width: 0;
    min-height: 34px;
    box-sizing: border-box;
    padding: 7px 8px;
    border: 1px solid var(--border-subtle, #e2e8f0);
    border-radius: 5px;
    background: var(--bg-primary, #fff);
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
  }
  .tool-material-result-form .bom-form-group legend {
    max-width: 100%;
    box-sizing: border-box;
    overflow-wrap: anywhere;
  }
  .tool-material-result-form .bom-form-fields > div {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: start;
    gap: 8px;
  }
  .tool-material-result-form .bom-form-fields dt {
    margin: 0;
    padding: 7px 0;
  }
  .tool-material-result-form .form-field-wide {
    grid-column: 1 / -1;
  }
  @container (max-width: 480px) {
    .tool-material-result-form .bom-form-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @container (max-width: 340px) {
    .bom-form-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 420px) {
    .bom-form-fields {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .material-role {
    color: var(--text-secondary);
  }
  summary {
    cursor: pointer;
    color: var(--color-primary-text, var(--color-primary));
    font-weight: 600;
    padding: 6px 0;
  }
  h4 {
    font-size: 0.75rem;
    margin: 8px 0 4px;
  }
  .detail-scope {
    color: var(--text-secondary);
    margin: 4px 0 8px;
    line-height: 1.5;
  }
  .result-rows {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .result-rows > li {
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 8px;
    margin: 6px 0;
  }
  .tool-query-row-full-details {
    margin-top: 8px;
    padding-top: 4px;
    border-top: 1px solid var(--border-subtle);
  }
  .tool-query-row-full-details > summary {
    line-height: 1.5;
  }
  .candidate-code {
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  .result-fields {
    margin: 4px 0;
  }
  .result-fields > div {
    display: grid;
    grid-template-columns: minmax(70px, 32%) minmax(0, 1fr);
    gap: 8px;
    margin: 3px 0;
  }
  dt {
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  dd {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .query-fact-groups {
    display: grid;
    gap: 12px;
    margin: 8px 0 12px;
  }
  .query-fact-group {
    min-width: 0;
  }
  .query-fact-group > h4 {
    margin: 0 0 7px;
    font-size: 0.8125rem;
    line-height: 1.5;
    color: var(--text-primary);
  }
  .query-fact-form {
    display: grid;
    gap: 7px;
    margin: 0;
  }
  .query-fact-form > div {
    grid-template-columns: minmax(95px, 44%) minmax(0, 1fr);
    align-items: start;
    margin: 0;
  }
  .query-fact-form dt {
    padding: 7px 0;
    line-height: 1.5;
  }
  .query-fact-form dd {
    min-width: 0;
    min-height: 32px;
    box-sizing: border-box;
    padding: 7px 9px;
    border: 1px solid var(--border-subtle);
    border-radius: 5px;
    background: var(--bg-primary);
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
  }
  .code-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .code-actions button {
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm, 4px);
    background: var(--bg-secondary);
    color: var(--color-primary-text, var(--color-primary));
    padding: 4px 8px;
    min-height: 28px;
    font-size: 0.75rem;
    font-weight: 500;
    transition:
      background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
      border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .code-actions button:active {
    background: var(--surface-active);
    transform: scale(0.98);
  }
</style>
