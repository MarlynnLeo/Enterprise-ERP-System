<template>
  <span class="theme-selector" role="status" aria-label="当前主题：经典主题" title="经典主题">
    <el-icon :size="20" aria-hidden="true"><Briefcase /></el-icon>
    <span class="theme-selector__name">经典主题</span>
  </span>
</template>

<script setup>
import { Briefcase } from '@element-plus/icons-vue'
</script>

<style scoped>
.theme-selector {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  color: var(--color-text-secondary);
  white-space: nowrap;
}

/* The shell reserves an icon-sized slot; its status and tooltip name the theme. */
.theme-selector__name {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
