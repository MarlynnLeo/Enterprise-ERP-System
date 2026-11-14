<!--
  统一空状态
-->
<template>
  <div class="erp-empty-state" role="status" :aria-label="title || description || '暂无数据'">
    <el-empty :description="title || description" :image-size="imageSize">
      <template #image>
        <svg
          class="erp-empty-illustration"
          viewBox="0 0 64 64"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect x="10" y="14" width="44" height="36" rx="4" stroke="currentColor" stroke-width="1.5" />
          <path d="M10 24H54" stroke="currentColor" stroke-width="1.5" />
          <path d="M18 33H36" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          <path d="M18 40H29" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          <circle cx="44" cy="36.5" r="4.5" stroke="currentColor" stroke-width="1.5" />
        </svg>
      </template>
      <template v-if="$slots.default" #default>
        <slot />
      </template>
    </el-empty>
    <p v-if="description && title" class="erp-empty-desc">{{ description }}</p>
  </div>
</template>

<script setup>
defineProps({
  title: {
    type: String,
    default: '',
  },
  description: {
    type: String,
    default: '暂无数据',
  },
  imageSize: {
    type: Number,
    default: 120,
  },
});
</script>

<style scoped>
.erp-empty-state {
  padding: 24px 12px;
  text-align: center;
}
.erp-empty-illustration {
  width: 56px;
  height: 56px;
  color: var(--color-text-tertiary);
}
.erp-empty-desc {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}
</style>
