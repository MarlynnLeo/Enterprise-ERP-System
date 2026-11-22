<template>
  <el-select
    :model-value="modelValue"
    :multiple="multiple"
    :clearable="clearable"
    :disabled="disabled"
    :placeholder="placeholder"
    :loading="loading"
    :value-key="valueKey"
    filterable
    remote
    reserve-keyword
    :remote-method="handleRemoteSearch"
    @update:model-value="handleUpdate"
    @visible-change="handleVisibleChange"
    @focus="handleFocus"
    @change="handleChange"
  >
    <el-option
      v-for="item in displayOptions"
      :key="resolveKey(item)"
      :label="resolveLabel(item)"
      :value="resolveValue(item)"
      :disabled="Boolean(item?.disabled)"
    >
      <slot name="option" :item="item">
        <span>{{ resolveLabel(item) }}</span>
      </slot>
    </el-option>
    <template v-if="$slots.empty" #empty>
      <slot name="empty" />
    </template>
  </el-select>
</template>

<script setup>
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'

const props = defineProps({
  modelValue: { type: [String, Number, Array, Object], default: undefined },
  fetchOptions: { type: Function, required: true },
  selectedItems: { type: Array, default: () => [] },
  valueKey: { type: String, default: 'id' },
  optionValueKey: { type: String, default: 'id' },
  labelFormatter: { type: Function, default: null },
  debounceMs: { type: Number, default: 250 },
  pageSize: { type: Number, default: 50 },
  placeholder: { type: String, default: '输入编码或名称搜索' },
  multiple: { type: Boolean, default: false },
  clearable: { type: Boolean, default: true },
  disabled: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'change', 'options-loaded'])

const loading = ref(false)
const options = ref([])
const initialized = ref(false)
let debounceTimer = null
let requestSeq = 0

const resolveValue = (item) => (item && typeof item === 'object' ? item[props.optionValueKey] : item)
const resolveKey = (item) => {
  const val = resolveValue(item)
  return val != null ? String(val) : JSON.stringify(item)
}
const resolveLabel = (item) => {
  if (!item || typeof item !== 'object') return String(item ?? '')
  if (typeof props.labelFormatter === 'function') return props.labelFormatter(item)
  const code = item.code || item.materialCode || item.supplierCode || item.customerCode || ''
  const name = item.name || item.materialName || item.supplierName || item.customerName || item.orderNo || ''
  if (code && name && !String(name).startsWith(String(code))) {
    return `${code} - ${name}`
  }
  return name || code || String(resolveValue(item) ?? '')
}

const retainedSelected = computed(() => {
  const activeValues = Array.isArray(props.modelValue)
    ? new Set(props.modelValue.map((v) => String(v)))
    : props.modelValue !== undefined && props.modelValue !== null && props.modelValue !== ''
      ? new Set([String(props.modelValue)])
      : new Set()
  if (activeValues.size === 0) return []

  const known = [...(props.selectedItems || []), ...options.value]
  const picked = []
  const seen = new Set()
  for (const item of known) {
    const val = resolveValue(item)
    if (val === undefined || val === null) continue
    const key = String(val)
    if (activeValues.has(key) && !seen.has(key)) {
      seen.add(key)
      picked.push(item)
    }
  }
  return picked
})

const displayOptions = computed(() => {
  const merged = new Map()
  for (const item of retainedSelected.value) {
    merged.set(resolveKey(item), item)
  }
  for (const item of options.value) {
    const key = resolveKey(item)
    if (!merged.has(key)) merged.set(key, item)
  }
  return Array.from(merged.values())
})

const runSearch = async (keyword = '') => {
  const seq = ++requestSeq
  loading.value = true
  try {
    const list = await props.fetchOptions(String(keyword || '').trim(), {
      page: 1,
      pageSize: props.pageSize,
    })
    if (seq !== requestSeq) return
    options.value = Array.isArray(list) ? list : []
    initialized.value = true
    emit('options-loaded', options.value)
  } catch {
    if (seq !== requestSeq) return
    options.value = []
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

const clearPendingTimer = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

const handleRemoteSearch = (query = '') => {
  clearPendingTimer()
  const keyword = String(query || '').trim()
  if (!keyword || props.debounceMs <= 0) {
    void runSearch(keyword)
    return
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void runSearch(keyword)
  }, props.debounceMs)
}

const handleVisibleChange = (visible) => {
  if (visible && !initialized.value && !loading.value) {
    void runSearch('')
  }
}

const handleFocus = () => {
  if (!initialized.value && !loading.value) {
    void runSearch('')
  }
}

const handleUpdate = (val) => {
  emit('update:modelValue', val)
}

const handleChange = (val) => {
  const matched = Array.isArray(val)
    ? displayOptions.value.filter((item) => val.some((v) => String(v) === String(resolveValue(item))))
    : displayOptions.value.find((item) => String(resolveValue(item)) === String(val)) || null
  emit('change', val, matched)
}

watch(
  () => props.selectedItems,
  () => {
    // Allow computed retainedSelected to reflect external prefill items without extra API fetch.
  },
  { deep: true }
)

const cancelPendingSearch = () => {
  clearPendingTimer()
  requestSeq += 1
  loading.value = false
}

onDeactivated(cancelPendingSearch)
onBeforeUnmount(cancelPendingSearch)

defineExpose({
  refresh: (keyword = '') => runSearch(keyword),
})
</script>
