<template>
  <div class="business-table__skeleton" role="status" aria-label="列表数据加载中">
    <div v-for="rowIndex in rows" :key="rowIndex" class="business-table__skeleton-row">
      <span class="business-table__skeleton-bar is-short"></span>
      <span class="business-table__skeleton-bar is-medium"></span>
      <span class="business-table__skeleton-bar is-wide"></span>
      <span class="business-table__skeleton-bar is-short"></span>
    </div>
  </div>
</template>

<script setup>
defineProps({
  rows: {
    type: Number,
    default: 6
  }
})
</script>

<style scoped>
.business-table__skeleton {
  padding: 12px 0;
}

.business-table__skeleton-row {
  display: grid;
  grid-template-columns: 1fr 1.6fr 2.4fr 1fr;
  gap: 12px;
  padding: 10px 8px;
  border-bottom: 1px solid var(--color-border-lighter, rgba(148, 163, 184, 0.2));
}

.business-table__skeleton-bar {
  height: 14px;
  border-radius: 4px;
  background: var(--color-fill-light, rgba(148, 163, 184, 0.16));
}
</style>
