<!--
/**
 * CutePetCopilotTrigger.vue
 * @description 全站 AI 协同助手悬浮唤起器（默认轻量安静胶囊，支持个人菜单切换桌面萌宠模式）
 * @version 3.0.0
 */
-->
<template>
  <div
    v-show="!modalOpen"
    class="cute-pet-copilot-trigger"
    :class="{
      'is-capsule': isCapsuleMode,
      'is-pet': !isCapsuleMode,
      'is-open': isOpen,
      'is-thinking': isThinking,
      'is-hovered': isHovered,
      'is-jumping': isJumping,
      [`pet-theme-${currentPet.id}`]: !isCapsuleMode
    }"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
    @click="handleClick"
    :title="bubbleText"
  >
    <!-- 默认模式：克制干净的轻量胶囊入口，不遮挡表格分页 -->
    <button v-if="isCapsuleMode" type="button" class="copilot-capsule-btn" :aria-label="bubbleText">
      <svg class="capsule-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M8 10h8M8 14h5m-7 6l-3 1 1-3.5A8 8 0 1112 20H8z" />
      </svg>
      <span class="badge-dot" :class="{ 'is-busy': isThinking }"></span>
      <span class="badge-text">{{ isThinking ? '思考中...' : 'AI 助手' }}</span>
    </button>

    <!-- 可选桌宠模式（由右上角个人菜单主动开启） -->
    <template v-else>
      <transition name="pet-bubble-fade">
        <div v-if="bubbleVisible" class="pet-speech-bubble" @click.stop="handleClick">
          <span class="bubble-text">{{ currentBubbleMessage }}</span>
          <button
            type="button"
            class="bubble-close-btn"
            @click.stop="dismissBubble"
            title="关闭提示"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      </transition>

      <div class="pet-pulse-halo"></div>
      <div class="pet-ground-shadow"></div>

      <div class="pet-pod-button">
        <div
          class="pet-sprite-stage"
          :class="`state-${currentAnimState}`"
          :style="petSpriteStyle"
          role="img"
          :aria-label="currentPet.name"
        ></div>
      </div>

      <div class="pet-pod-footer">
        <div class="pet-pod-badge">
          <span class="badge-dot" :class="{ 'is-busy': isThinking }"></span>
          <span class="badge-text">{{ isThinking ? '思考中...' : currentPet.badgeName }}</span>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useVisibilityInterval } from '@/composables/useVisibilityInterval'
import {
  PET_CHANGE_EVENT,
  getCachedPetSheet,
  getPetConfig,
  getStoredPetId,
  getStoredPetMode,
  loadPetSheet
} from '@/utils/cutePets'

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false
  },
  isThinking: {
    type: Boolean,
    default: false
  },
  mode: {
    type: String,
    default: ''
  }
})

const emit = defineEmits(['click', 'pet-change'])

const activePetId = ref(getStoredPetId())
const activeMode = ref(getStoredPetMode())
const isHovered = ref(false)
const isJumping = ref(false)
const userDismissed = ref(false)
const bubbleVisible = ref(true)
const greetingIndex = ref(0)
const modalOpen = ref(false)

let jumpTimer = null
let modalObserver = null
const syncModalVisibility = () => {
  modalOpen.value = document.body.classList.contains('el-popup-parent--hidden')
}

const isCapsuleMode = computed(() => {
  const resolved = props.mode || activeMode.value
  return resolved !== 'pet'
})

const currentPet = computed(() => getPetConfig(activePetId.value))
const petSheetUrl = ref(getCachedPetSheet(activePetId.value))
const petSpriteStyle = computed(() => (
  petSheetUrl.value ? { backgroundImage: `url(${petSheetUrl.value})` } : {}
))

let sheetRequestToken = 0
const syncPetSheet = async () => {
  if (isCapsuleMode.value) return
  const targetId = currentPet.value.id
  const cached = getCachedPetSheet(targetId)
  if (cached) {
    petSheetUrl.value = cached
    return
  }
  const token = ++sheetRequestToken
  const resolvedUrl = await loadPetSheet(targetId)
  if (token === sheetRequestToken && currentPet.value.id === targetId) {
    petSheetUrl.value = resolvedUrl || ''
  }
}

watch([isCapsuleMode, () => currentPet.value.id], () => {
  void syncPetSheet()
}, { immediate: true })

const currentAnimState = computed(() => {
  if (isJumping.value) return 'jumping'
  if (props.isThinking) return 'working'
  if (isHovered.value) return 'waving'
  return 'idle'
})

const currentBubbleMessage = computed(() => {
  if (props.isThinking) {
    return '正在全力分析 BOM 与生产数据...'
  }
  if (isHovered.value) {
    return currentPet.value.hoverGreeting
  }
  const list = currentPet.value.greetings
  return list[greetingIndex.value % list.length]
})

const bubbleText = computed(() => {
  if (props.isOpen) return '收起制造协同助手'
  return isCapsuleMode.value ? '打开制造协同助手' : `打开制造协同助手 (${currentPet.value.name})`
})

const triggerJumpReaction = () => {
  isJumping.value = true
  if (jumpTimer) clearTimeout(jumpTimer)
  jumpTimer = setTimeout(() => {
    isJumping.value = false
  }, 680)
}

const handleExternalPetChange = (event) => {
  const nextMode = event?.detail?.mode
  if (nextMode === 'capsule' || nextMode === 'pet') {
    activeMode.value = nextMode
  }
  const nextId = event?.detail?.petId
  if (nextId) {
    const target = getPetConfig(nextId)
    activePetId.value = target.id
    emit('pet-change', target.id)
    if (activeMode.value === 'pet') {
      bubbleVisible.value = true
    }
  }
}

const onMouseEnter = () => {
  isHovered.value = true
  if (!isCapsuleMode.value && !userDismissed.value) {
    bubbleVisible.value = true
  }
}

const onMouseLeave = () => {
  isHovered.value = false
}

const handleClick = () => {
  if (modalOpen.value) return
  if (!isCapsuleMode.value) {
    triggerJumpReaction()
  }
  emit('click')
}

const dismissBubble = () => {
  bubbleVisible.value = false
  userDismissed.value = true
}

useVisibilityInterval(
  () => {
    greetingIndex.value = (greetingIndex.value + 1) % 4
  },
  15000,
  { pauseOnDeactivate: false }
)

onMounted(() => {
  activePetId.value = getStoredPetId()
  activeMode.value = getStoredPetMode()
  window.addEventListener(PET_CHANGE_EVENT, handleExternalPetChange)
  syncModalVisibility()
  modalObserver = new MutationObserver(syncModalVisibility)
  modalObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })
})

onBeforeUnmount(() => {
  modalObserver?.disconnect()
  modalObserver = null
  window.removeEventListener(PET_CHANGE_EVENT, handleExternalPetChange)
  if (jumpTimer) {
    clearTimeout(jumpTimer)
    jumpTimer = null
  }
})
</script>

<style scoped>
.cute-pet-copilot-trigger {
  position: fixed;
  right: 20px;
  bottom: 16px;
  z-index: 1900;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  user-select: none;
  transition:
    opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.cute-pet-copilot-trigger.is-open {
  opacity: 0;
  pointer-events: none;
  transform: translateY(12px);
}

/* 默认安静胶囊模式 */
.copilot-capsule-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 14px;
  border-radius: 18px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-primary, #0f172a);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
  font: inherit;
  font-size: var(--font-size-xs, 12px);
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}

.copilot-capsule-btn:hover {
  background: var(--color-bg-hover, #f4f4f5);
  border-color: var(--color-border-darker, #d4d4d8);
  color: var(--color-text-primary, #171717);
}

.copilot-capsule-btn:active {
  transform: scale(0.98);
}

.capsule-icon {
  width: 16px;
  height: 16px;
  color: var(--color-text-secondary, #475569);
  flex-shrink: 0;
}

.copilot-capsule-btn:hover .capsule-icon {
  color: currentColor;
}

/* 可选桌宠模式（收敛光晕与气泡干扰） */
.pet-speech-bubble {
  position: absolute;
  bottom: calc(100% + 8px);
  right: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--color-bg-base, #ffffff);
  border: 1px solid var(--color-border-base, #e2e8f0);
  color: var(--color-text-primary, #0f172a);
  padding: 6px 12px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
  transition:
    border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}

.bubble-close-btn {
  background: transparent;
  border: none;
  color: var(--color-text-muted, #64748b);
  font-size: 14px;
  line-height: 1;
  padding: 0 0 0 4px;
  cursor: pointer;
  transition: color 0.15s ease;
}

.bubble-close-btn:hover {
  color: var(--color-text-primary, #0f172a);
}

.pet-bubble-fade-enter-active,
.pet-bubble-fade-leave-active {
  transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1), transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.pet-bubble-fade-enter-from,
.pet-bubble-fade-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

.pet-pulse-halo {
  position: absolute;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  background: transparent;
  pointer-events: none;
}

.pet-ground-shadow {
  position: absolute;
  bottom: 8px;
  width: 44px;
  height: 10px;
  border-radius: 50%;
  background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.14) 0%, rgba(15, 23, 42, 0) 75%);
  pointer-events: none;
}

.pet-pod-button {
  position: relative;
  width: 72px;
  height: 72px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: transparent;
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  overflow: visible;
}

.pet-sprite-stage {
  width: 72px;
  height: 72px;
  background-repeat: no-repeat;
  background-size: 600% 400%;
  background-position: 0% 0%;
  will-change: background-position;
}

.pet-sprite-stage.state-idle {
  background-position-y: 0%;
  animation: petSpriteStepX 0.96s steps(6, end) infinite;
}

.pet-sprite-stage.state-waving {
  background-position-y: 33.3333%;
  animation: petSpriteStepX 0.72s steps(6, end) infinite;
}

.pet-sprite-stage.state-jumping {
  background-position-y: 66.6667%;
  animation: petSpriteStepX 0.66s steps(6, end) infinite;
}

.pet-sprite-stage.state-working {
  background-position-y: 100%;
  animation: petSpriteStepX 0.68s steps(6, end) infinite;
}

.pet-pod-footer {
  position: relative;
  margin-top: -4px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  z-index: 2;
}

.pet-pod-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-secondary, #475569);
  font-size: 12px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  white-space: nowrap;
  transition: border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--color-text-primary, #171717);
  flex-shrink: 0;
}

.badge-dot.is-busy {
  background: var(--color-text-secondary, #71717a);
}

.cute-pet-copilot-trigger.is-pet:hover .pet-pod-badge,
.cute-pet-copilot-trigger.is-pet:hover .pet-speech-bubble {
  border-color: var(--color-border-darker, #cbd5e1);
}

.cute-pet-copilot-trigger.is-pet:active .pet-pod-button {
  transform: scale(0.97);
}

@keyframes petSpriteStepX {
  from {
    background-position-x: 0%;
  }
  to {
    background-position-x: 120%;
  }
}
</style>
