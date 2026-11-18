<template>
  <el-popover
    v-model:visible="popoverVisible"
    placement="bottom-end"
    :width="284"
    trigger="click"
    :persistent="false"
    :hide-after="0"
    popper-class="theme-selector-popper"
    :popper-options="{
      modifiers: [{ name: 'offset', options: { offset: [0, 8] } }]
    }"
  >
    <template #reference>
      <button
        type="button"
        class="theme-selector"
        :class="{ 'is-open': popoverVisible }"
        :aria-label="`外观设置（当前：${currentPresetName} · ${currentFontSize}px）`"
        :aria-expanded="popoverVisible"
        aria-haspopup="dialog"
        :title="`外观设置：${currentPresetName} · ${currentFontSize}px`"
        @mouseenter="warmAlternateThemes"
        @focus="warmAlternateThemes"
      >
        <el-icon :size="16" aria-hidden="true">
          <Moon v-if="themeStore.isDark" />
          <Brush v-else />
        </el-icon>
        <span class="theme-selector__name">{{ currentPresetName }}</span>
      </button>
    </template>

    <div class="theme-popover" role="region" aria-label="外观与显示设置" @click.stop>
      <div class="theme-popover__header">
        <span class="theme-popover__title">外观与显示</span>
        <button
          type="button"
          class="theme-popover__reset"
          :disabled="isDefaultAppearance"
          @click="handleReset"
        >
          恢复默认
        </button>
      </div>

      <div class="theme-popover__section">
        <div class="theme-popover__label">界面主题</div>
        <div class="theme-popover__presets" role="radiogroup" aria-label="界面主题">
          <button
            v-for="preset in presetCards"
            :key="preset.id"
            type="button"
            role="radio"
            :aria-checked="activePresetId === preset.id"
            class="theme-preset-card"
            :class="{ 'is-active': activePresetId === preset.id }"
            :data-preset="preset.id"
            @mouseenter="prefetchThemeCss(preset.id)"
            @focus="prefetchThemeCss(preset.id)"
            @click="handleSelectPreset(preset.id)"
          >
            <span
              class="theme-preset-swatch"
              :style="{
                backgroundColor: preset.surfaceBg,
                borderColor: preset.borderColor
              }"
              aria-hidden="true"
            >
              <span
                class="theme-preset-swatch__bar"
                :style="{ backgroundColor: preset.railBg }"
              />
              <span
                class="theme-preset-swatch__dot"
                :style="{ backgroundColor: preset.primaryColor }"
              />
            </span>
            <span class="theme-preset-meta">
              <span class="theme-preset-meta__name">{{ preset.name }}</span>
              <span class="theme-preset-meta__hint">{{ preset.shortHint }}</span>
            </span>
            <el-icon
              v-if="activePresetId === preset.id"
              class="theme-preset-check"
              :size="14"
              aria-hidden="true"
            >
              <Check />
            </el-icon>
          </button>
        </div>
      </div>

      <div class="theme-popover__section">
        <div class="theme-popover__label-row">
          <span class="theme-popover__label">界面字号</span>
          <span class="theme-popover__value">{{ currentFontSize }}px</span>
        </div>
        <div class="theme-font-scale" role="radiogroup" aria-label="界面字号">
          <button
            v-for="step in FONT_STEPS"
            :key="step.size"
            type="button"
            role="radio"
            :aria-checked="currentFontSize === step.size"
            class="theme-font-step"
            :class="{ 'is-active': currentFontSize === step.size }"
            :data-font-size="step.size"
            :title="`${step.label} (${step.size}px)`"
            @click="handleSelectFontSize(step.size)"
          >
            <span class="theme-font-step__num">{{ step.size }}</span>
            <span class="theme-font-step__label">{{ step.label }}</span>
          </button>
        </div>
      </div>
    </div>
  </el-popover>
</template>

<script setup>
import { computed, ref } from 'vue'
import { Brush, Check, Moon } from '@element-plus/icons-vue'
import { useThemeStore } from '@/stores/theme'
import {
  DEFAULT_FONT_SIZE,
  DEFAULT_THEME_PRESET_ID,
  THEME_PRESET_LIST,
  getThemePreset
} from '@/config/themePresets'
import { prefetchThemeCss } from '@/utils/themeLoader'

const SWATCH_META = Object.freeze({
  workspace: {
    shortHint: '冷灰石板 · 钴蓝强调',
    surfaceBg: '#F8FAFC',
    railBg: '#E2E8F0',
    borderColor: '#CBD5E1'
  },
  kacon: {
    shortHint: '中性石板 · 翡翠品牌',
    surfaceBg: '#F8FAFC',
    railBg: '#DCFCE7',
    borderColor: '#CBD5E1'
  },
  dark: {
    shortHint: '夜间低亮 · 护眼深色',
    surfaceBg: '#121418',
    railBg: '#1F232B',
    borderColor: '#2C3038'
  }
})

const FONT_STEPS = Object.freeze([
  { size: 12, label: '紧凑' },
  { size: 13, label: '偏小' },
  { size: 14, label: '标准' },
  { size: 16, label: '舒适' },
  { size: 18, label: '大号' }
])

const themeStore = useThemeStore()
const popoverVisible = ref(false)

const presetList = computed(() => themeStore.themePresetList || THEME_PRESET_LIST)
const activePreset = computed(() => getThemePreset(themeStore.appearance?.preset))
const activePresetId = computed(() => activePreset.value.id)
const currentPresetName = computed(() => activePreset.value.name)
const currentFontSize = computed(() => Number(themeStore.appearance?.fontSize) || DEFAULT_FONT_SIZE)

const isDefaultAppearance = computed(() => {
  return activePresetId.value === DEFAULT_THEME_PRESET_ID && currentFontSize.value === DEFAULT_FONT_SIZE
})

const presetCards = computed(() =>
  presetList.value.map((preset) => ({
    ...preset,
    ...(SWATCH_META[preset.id] || SWATCH_META.workspace)
  }))
)

const warmAlternateThemes = () => {
  for (const preset of presetList.value) {
    if (preset.id !== activePresetId.value) {
      prefetchThemeCss(preset.id)
    }
  }
}

const handleSelectPreset = async (presetId) => {
  if (presetId === activePresetId.value) return
  await themeStore.applyPreset?.(presetId)
}

const handleSelectFontSize = async (fontSize) => {
  if (fontSize === currentFontSize.value) return
  await themeStore.updateAppearance?.({ fontSize })
}

const handleReset = async () => {
  if (isDefaultAppearance.value) return
  if (typeof themeStore.resetTheme === 'function') {
    await themeStore.resetTheme()
    return
  }
  await themeStore.updateAppearance?.({
    preset: DEFAULT_THEME_PRESET_ID,
    fontSize: DEFAULT_FONT_SIZE
  })
}
</script>

<style scoped>
.theme-selector {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  white-space: nowrap;
  transition:
    color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    background-color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    border-color var(--transition-fast, 0.15s) var(--transition-timing, ease);
}

.theme-selector:hover,
.theme-selector.is-open {
  background: var(--color-bg-hover);
  border-color: var(--color-border-light);
  color: var(--color-text-primary);
}

.theme-selector:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.theme-selector__name {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.theme-popover {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 4px;
  color: var(--color-text-primary);
}

.theme-popover__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--color-border-light);
}

.theme-popover__title {
  font-size: var(--font-size-base, 14px);
  font-weight: 600;
  color: var(--color-text-primary);
  line-height: 20px;
}

.theme-popover__reset {
  padding: 2px 8px;
  height: 24px;
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-sm, 6px);
  background: var(--color-bg-base);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs, 12px);
  font-weight: 500;
  cursor: pointer;
  transition:
    color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    background-color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    border-color var(--transition-fast, 0.15s) var(--transition-timing, ease);
}

.theme-popover__reset:hover:not(:disabled) {
  background: var(--color-bg-hover);
  border-color: var(--color-border-darker, var(--color-border-base));
  color: var(--color-text-primary);
}

.theme-popover__reset:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.theme-popover__section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.theme-popover__label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.theme-popover__label {
  font-size: var(--font-size-xs, 12px);
  font-weight: 500;
  color: var(--color-text-secondary);
  line-height: 16px;
}

.theme-popover__value {
  font-family: var(--font-mono);
  font-size: var(--font-size-xs, 12px);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted, var(--color-text-secondary));
}

.theme-popover__presets {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.theme-preset-card {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-md, 8px);
  background: var(--color-bg-base);
  color: var(--color-text-primary);
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    border-color var(--transition-fast, 0.15s) var(--transition-timing, ease);
}

.theme-preset-card:hover {
  background: var(--color-bg-hover);
  border-color: var(--color-border-darker, var(--color-border-base));
}

.theme-preset-card.is-active {
  background: var(--color-bg-section);
  border-color: var(--color-primary);
}

.theme-preset-card:focus-visible,
.theme-font-step:focus-visible,
.theme-popover__reset:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 1px;
}

.theme-preset-swatch {
  position: relative;
  flex-shrink: 0;
  width: 32px;
  height: 24px;
  border-radius: 4px;
  border: 1px solid var(--color-border-base);
  overflow: hidden;
}

.theme-preset-swatch__bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 10px;
}

.theme-preset-swatch__dot {
  position: absolute;
  right: 5px;
  bottom: 5px;
  width: 8px;
  height: 8px;
  border-radius: 999px;
}

.theme-preset-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}

.theme-preset-meta__name {
  font-size: var(--font-size-sm, 13px);
  font-weight: 500;
  color: var(--color-text-primary);
  line-height: 18px;
}

.theme-preset-meta__hint {
  font-size: 11px;
  color: var(--color-text-muted, var(--color-text-secondary));
  line-height: 15px;
}

.theme-preset-check {
  flex-shrink: 0;
  color: var(--color-primary);
}

.theme-font-scale {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-md, 8px);
  background: var(--color-bg-section);
  border: 1px solid var(--color-border-light);
}

.theme-font-step {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  height: 40px;
  padding: 4px 2px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition:
    color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    background-color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    border-color var(--transition-fast, 0.15s) var(--transition-timing, ease);
}

.theme-font-step:hover:not(.is-active) {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
}

.theme-font-step.is-active {
  background: var(--color-bg-base);
  border-color: var(--color-border-base);
  color: var(--color-primary-text, var(--color-primary));
}

.theme-font-step__num {
  font-family: var(--font-mono);
  font-size: var(--font-size-xs, 12px);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 14px;
}

.theme-font-step__label {
  font-size: 11px;
  line-height: 13px;
}
</style>
