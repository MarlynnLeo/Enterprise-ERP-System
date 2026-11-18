<template>
  <div class="module-container" :class="[moduleName ? `${moduleName}-container` : '', padding ? 'with-padding' : '']">
    <router-view v-slot="{ Component }">
      <keep-alive :max="8">
        <component :is="Component" />
      </keep-alive>
    </router-view>
  </div>
</template>

<script setup>
defineProps({
  moduleName: {
    type: String,
    default: ''
  },
  padding: {
    type: Boolean,
    default: false
  }
});
</script>

<style scoped>
.module-container {
  width: 100%;
  height: 100%;
  position: relative;
  background-color: transparent;
}

.module-container.with-padding,
.finance-container {
  padding: 0;
}
</style>

<style>
/* 浏览器全屏默认黑底；必须跟当前主题页面底色走，且不能写在 scoped 里 */
.module-container:fullscreen,
.module-container:-webkit-full-screen,
.module-container:-moz-full-screen,
.module-container:-ms-fullscreen {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  background-color: var(--el-bg-color-page, var(--color-bg-page, var(--el-bg-color, #fff))) !important;
  color: var(--color-text-primary, var(--el-text-color-primary));
  padding: 20px;
  overflow: auto;
}

.module-container:fullscreen::backdrop,
.module-container:-webkit-full-screen::backdrop {
  background-color: var(--el-bg-color-page, var(--color-bg-page, var(--el-bg-color, #fff)));
}
</style>
