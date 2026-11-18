<!--
  Theme.vue - 移动端外观与主题设置
-->
<template>
  <div class="theme-settings">
    <div class="nav-bar">
      <button type="button" class="back-btn" aria-label="返回" @click="goBack">
        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M15 19l-7-7 7-7" />
        </svg>
      </button>
      <h1 class="title">外观与主题</h1>
      <button
        type="button"
        class="reset-btn"
        :disabled="isDefaultAppearance"
        @click="handleReset"
      >
        恢复默认
      </button>
    </div>

    <div class="content">
      <section class="settings-section" aria-labelledby="mobile-theme-heading">
        <div class="section-header">
          <h2 id="mobile-theme-heading" class="section-title">界面主题</h2>
          <span class="section-meta">{{ currentThemeLabel }}</span>
        </div>

        <div class="theme-list" role="radiogroup" aria-label="界面主题">
          <button
            v-for="item in themeOptions"
            :key="item.name"
            type="button"
            role="radio"
            :aria-checked="currentThemeName === item.name"
            class="theme-item"
            :class="{ active: currentThemeName === item.name }"
            :data-theme-option="item.name"
            @click="handleSelectTheme(item.name)"
          >
            <span
              class="theme-swatch"
              :style="{
                backgroundColor: item.preview.bg,
                borderColor: item.isDark ? 'rgba(255, 255, 255, 0.14)' : '#CBD5E1'
              }"
              aria-hidden="true"
            >
              <span
                class="theme-swatch__accent"
                :style="{ backgroundColor: item.preview.primary }"
              />
            </span>

            <span class="theme-info">
              <span class="theme-name">{{ item.label }}</span>
              <span class="theme-desc">{{ item.description }}</span>
            </span>

            <span v-if="currentThemeName === item.name" class="theme-check" aria-hidden="true">
              <VanIcon name="success" size="16px" />
            </span>
          </button>
        </div>
      </section>

      <section class="settings-section" aria-labelledby="mobile-font-heading">
        <div class="section-header">
          <h2 id="mobile-font-heading" class="section-title">界面字号</h2>
          <span class="section-meta section-meta--mono">{{ fontSize }}px</span>
        </div>

        <div class="font-card">
          <div class="font-scale" role="radiogroup" aria-label="界面字号">
            <button
              v-for="step in FONT_STEPS"
              :key="step.size"
              type="button"
              role="radio"
              :aria-checked="fontSize === step.size"
              class="font-step"
              :class="{ active: fontSize === step.size }"
              :data-font-size="step.size"
              @click="handleSelectFontSize(step.size)"
            >
              <span class="font-step__num">{{ step.size }}</span>
              <span class="font-step__label">{{ step.label }}</span>
            </button>
          </div>

          <div class="font-preview">
            <div class="font-preview__row">
              <span class="font-preview__code">SO261118001</span>
              <span class="font-preview__amount">¥128,400.00</span>
            </div>
            <p class="font-preview__caption">字号调整自动同步当前账号的电脑端与移动端显示。</p>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useTheme } from '@/composables/useTheme'
import { defaultThemeName, getTheme } from '@/config/themes'

const FONT_STEPS = Object.freeze([
  { size: 12, label: '紧凑' },
  { size: 14, label: '标准' },
  { size: 16, label: '舒适' },
  { size: 18, label: '大号' }
])

const router = useRouter()
const {
  currentThemeName,
  availableThemes,
  fontSize,
  setTheme,
  setFontSize,
  resetTheme
} = useTheme()

const themeOptions = availableThemes

const currentThemeLabel = computed(() => {
  return getTheme(currentThemeName.value)?.label || currentThemeName.value
})

const isDefaultAppearance = computed(() => {
  return currentThemeName.value === defaultThemeName && fontSize.value === 14
})

const handleSelectTheme = async (name) => {
  if (name === currentThemeName.value) return
  await setTheme(name)
}

const handleSelectFontSize = async (size) => {
  if (size === fontSize.value) return
  await setFontSize(size)
}

const handleReset = async () => {
  if (isDefaultAppearance.value) return
  await resetTheme()
}

const goBack = () => {
  router.back()
}
</script>

<style lang="scss" scoped>
.theme-settings {
  min-height: 100%;
  background: var(--bg-primary);
  display: flex;
  flex-direction: column;
}

.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 auto;
  min-height: var(--app-nav-bar-height);
  margin: 0;
  padding: var(--safe-area-top, 0px) 12px 0;
  background: var(--bg-secondary);
  border-bottom: 1px solid var(--van-border-color, var(--surface-border));
  position: sticky;
  top: 0;
  z-index: 100;
}

.back-btn {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: 8px;
  color: var(--text-primary);
  cursor: pointer;

  svg {
    width: 20px;
    height: 20px;
  }
}

.title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text-primary);
  margin: 0;
}

.reset-btn {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 6px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

.content {
  width: 100%;
  flex: 1 0 auto;
  padding: 16px 12px var(--app-bottom-space);
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.settings-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
}

.section-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
  margin: 0;
  letter-spacing: 0;
}

.section-meta {
  font-size: 12px;
  color: var(--text-tertiary);
}

.section-meta--mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.theme-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.theme-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  background: var(--bg-secondary);
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 12px;
  cursor: pointer;
  transition:
    background-color 0.16s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.16s cubic-bezier(0.22, 1, 0.36, 1);

  &:active {
    transform: scale(0.99);
  }

  &.active {
    background: var(--color-primary-bg);
    border-color: var(--color-primary);
  }
}

.theme-swatch {
  position: relative;
  flex-shrink: 0;
  width: 40px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--surface-border);
  display: flex;
  align-items: center;
  justify-content: center;
}

.theme-swatch__accent {
  width: 14px;
  height: 14px;
  border-radius: 999px;
}

.theme-info {
  flex: 1;
  min-width: 0;

  .theme-name {
    display: block;
    font-size: 14px;
    font-weight: 500;
    color: var(--text-primary);
    margin: 0 0 2px;
  }

  .theme-desc {
    display: block;
    font-size: 12px;
    color: var(--text-secondary);
    margin: 0;
    line-height: 1.4;
  }
}

.theme-check {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-primary-text, var(--color-primary));
}

.font-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  background: var(--bg-secondary);
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 12px;
}

.font-scale {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
  padding: 4px;
  background: var(--bg-tertiary, var(--bg-primary));
  border-radius: 8px;
}

.font-step {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 44px;
  padding: 4px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition:
    background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.15s cubic-bezier(0.22, 1, 0.36, 1);

  &.active {
    background: var(--bg-secondary);
    border-color: var(--surface-border, var(--border-subtle));
    color: var(--color-primary-text, var(--color-primary));
  }
}

.font-step__num {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.font-step__label {
  font-size: 12px;
  line-height: 1.2;
}

.font-preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-tertiary, var(--bg-primary));
}

.font-preview__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
}

.font-preview__amount {
  font-weight: 600;
}

.font-preview__caption {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.4;
}

@media (min-width: 640px) {
  .content {
    max-width: 760px;
    margin: 0 auto;
  }

  .theme-list {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
