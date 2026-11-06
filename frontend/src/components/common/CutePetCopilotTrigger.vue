<!--
/**
 * CutePetCopilotTrigger.vue
 * @description MES 全站右下角动态桌面萌宠 AI 助手唤起组件 (基于开源多动作序列帧精灵图)
 * @version 2.1.0
 */
-->
<template>
  <div
    v-show="!modalOpen"
    class="cute-pet-copilot-trigger"
    :class="{
      'is-open': isOpen,
      'is-thinking': isThinking,
      'is-hovered': isHovered,
      'is-jumping': isJumping,
      [`pet-theme-${currentPet.id}`]: true
    }"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
    @click="handleClick"
    :title="bubbleText"
  >
    <!-- 1. 宠物交互对话气泡 (Speech Bubble) -->
    <transition name="pet-bubble-fade">
      <div v-if="bubbleVisible" class="pet-speech-bubble" @click.stop="handleClick">
        <span class="bubble-heart-icon">{{ currentPet.icon }}</span>
        <span class="bubble-text">{{ currentBubbleMessage }}</span>
        <button
          type="button"
          class="bubble-close-btn"
          @click.stop="dismissBubble"
          title="稍后提醒"
        >
          ×
        </button>
      </div>
    </transition>

    <!-- 2. 外部柔光脉冲呼吸光环与地面自然投影 -->
    <div class="pet-pulse-halo"></div>
    <div class="pet-ground-shadow"></div>

    <!-- 3. 漂浮爱心与星光 (Hover 时触发升空特效) -->
    <div class="pet-float-heart" aria-hidden="true">
      <svg viewBox="0 0 24 24" class="svg-heart">
        <path
          d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
        />
      </svg>
    </div>

    <!-- 4. 动态桌宠精灵主体 (支持 idle / waving / jumping / working 四态逐帧动画) -->
    <div class="pet-pod-button">
      <div
        class="pet-sprite-stage"
        :class="`state-${currentAnimState}`"
        :style="{ backgroundImage: `url(${currentPet.sheet})` }"
        role="img"
        :aria-label="currentPet.name"
      ></div>
    </div>

    <!-- 5. 底部治愈小铭牌 -->
    <div class="pet-pod-footer">
      <div class="pet-pod-badge">
        <span class="badge-dot" :class="{ 'is-pulse': isThinking }"></span>
        <span class="badge-text">{{ isThinking ? '思考中...' : currentPet.badgeName }}</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import {
  DEFAULT_PET_ID,
  PET_CHANGE_EVENT,
  getPetConfig,
  getStoredPetId
} from '@/utils/cutePets'

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false
  },
  isThinking: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['click', 'pet-change'])

const activePetId = ref(DEFAULT_PET_ID)
const isHovered = ref(false)
const isJumping = ref(false)
const userDismissed = ref(false)
const bubbleVisible = ref(true)
const greetingIndex = ref(0)
const modalOpen = ref(false)

let greetingTimer = null
let jumpTimer = null
let modalObserver = null
const syncModalVisibility = () => {
  modalOpen.value = document.body.classList.contains('el-popup-parent--hidden')
}

const currentPet = computed(() => getPetConfig(activePetId.value))

// 计算当前动作行状态: idle (默认呼吸眨眼) / waving (悬停招手) / jumping (点击跳跃) / working (思考忙碌)
const currentAnimState = computed(() => {
  if (isJumping.value) return 'jumping'
  if (props.isThinking) return 'working'
  if (isHovered.value) return 'waving'
  return 'idle'
})

const currentBubbleMessage = computed(() => {
  if (props.isThinking) {
    return '正在全力分析 BOM 与生产数据喵...'
  }
  if (isHovered.value) {
    return currentPet.value.hoverGreeting
  }
  const list = currentPet.value.greetings
  return list[greetingIndex.value % list.length]
})

const bubbleText = computed(() => {
  return props.isOpen
    ? '收起 MES 智能中枢'
    : `唤起 MES 智能萌宠 (${currentPet.value.name})`
})

const triggerJumpReaction = () => {
  isJumping.value = true
  if (jumpTimer) clearTimeout(jumpTimer)
  jumpTimer = setTimeout(() => {
    isJumping.value = false
  }, 680)
}

const handleExternalPetChange = (event) => {
  const nextId = event?.detail?.petId
  if (!nextId) return
  const target = getPetConfig(nextId)
  activePetId.value = target.id
  emit('pet-change', target.id)
  triggerJumpReaction()
  bubbleVisible.value = true
}

const onMouseEnter = () => {
  isHovered.value = true
  if (!userDismissed.value) {
    bubbleVisible.value = true
  }
}

const onMouseLeave = () => {
  isHovered.value = false
}

const handleClick = () => {
  if (modalOpen.value) return
  triggerJumpReaction()
  emit('click')
}

const dismissBubble = () => {
  bubbleVisible.value = false
  userDismissed.value = true
}

onMounted(() => {
  activePetId.value = getStoredPetId()
  window.addEventListener(PET_CHANGE_EVENT, handleExternalPetChange)
  syncModalVisibility()
  modalObserver = new MutationObserver(syncModalVisibility)
  modalObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] })

  greetingTimer = setInterval(() => {
    greetingIndex.value = (greetingIndex.value + 1) % 4
  }, 12000)
})

onBeforeUnmount(() => {
  modalObserver?.disconnect()
  modalObserver = null
  window.removeEventListener(PET_CHANGE_EVENT, handleExternalPetChange)
  if (greetingTimer) {
    clearInterval(greetingTimer)
    greetingTimer = null
  }
  if (jumpTimer) {
    clearTimeout(jumpTimer)
    jumpTimer = null
  }
})
</script>

<style scoped>
/* 1. 浮动根容器 (固定在右下角桌面伴随位置) */
.cute-pet-copilot-trigger {
  position: fixed;
  right: 26px;
  bottom: 24px;
  z-index: 1900;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  user-select: none;
  transition:
    opacity 0.32s cubic-bezier(0.34, 1.56, 0.64, 1),
    transform 0.32s cubic-bezier(0.34, 1.56, 0.64, 1);
}

/* 抽屉打开时平滑隐藏，避免遮挡输入区域 */
.cute-pet-copilot-trigger.is-open {
  opacity: 0;
  pointer-events: none;
  transform: scale(0.65) translateY(32px);
}

/* 2. 对话气泡 (Speech Bubble) */
.pet-speech-bubble {
  position: absolute;
  bottom: calc(100% + 6px);
  right: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.96);
  border: 1.5px solid rgba(251, 146, 60, 0.45);
  color: #1e293b;
  padding: 6px 12px;
  border-radius: 18px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow:
    0 10px 24px rgba(15, 23, 42, 0.14),
    0 2px 8px rgba(251, 146, 60, 0.18);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  animation: bubbleFloating 3.2s ease-in-out infinite;
  transition: all 0.25s ease;
}

.pet-speech-bubble::after {
  content: '';
  position: absolute;
  bottom: -6px;
  right: 34px;
  width: 10px;
  height: 10px;
  background: rgba(255, 255, 255, 0.96);
  border-right: 1.5px solid rgba(251, 146, 60, 0.45);
  border-bottom: 1.5px solid rgba(251, 146, 60, 0.45);
  transform: rotate(45deg);
}

.bubble-heart-icon {
  font-size: 14px;
  line-height: 1;
  animation: pawWiggle 2.2s ease infinite;
}

.bubble-close-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  font-size: 14px;
  line-height: 1;
  padding: 0 0 0 4px;
  cursor: pointer;
  transition: color 0.2s ease;
}

.bubble-close-btn:hover {
  color: #f43f5e;
}

.pet-bubble-fade-enter-active,
.pet-bubble-fade-leave-active {
  transition: all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
}

.pet-bubble-fade-enter-from,
.pet-bubble-fade-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.9);
}

/* 3. 柔和桌面光晕与自然脚底投影 */
.pet-pulse-halo {
  position: absolute;
  width: 82px;
  height: 82px;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    rgba(251, 191, 36, 0.22) 0%,
    rgba(56, 189, 248, 0.14) 45%,
    rgba(56, 189, 248, 0) 72%
  );
  animation: pulseHaloGlow 3s ease-in-out infinite;
  pointer-events: none;
}

.pet-ground-shadow {
  position: absolute;
  bottom: 10px;
  width: 56px;
  height: 14px;
  border-radius: 50%;
  background: radial-gradient(ellipse at center, rgba(15, 23, 42, 0.26) 0%, rgba(15, 23, 42, 0) 75%);
  transition: transform 0.28s ease, opacity 0.28s ease;
  pointer-events: none;
}

/* 4. 桌宠无边框透明舞台 (摆脱生硬黑圈束缚，展现真实自然动态萌宠) */
.pet-pod-button {
  position: relative;
  width: 92px;
  height: 92px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: transparent;
  transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
  overflow: visible;
}

/* 6列 × 4行 高清序列帧画布 */
.pet-sprite-stage {
  width: 92px;
  height: 92px;
  background-repeat: no-repeat;
  background-size: 600% 400%;
  background-position: 0% 0%;
  filter: drop-shadow(0 6px 12px rgba(15, 23, 42, 0.18));
  will-change: background-position, transform;
}

/* Row 0: idle (自然呼吸眨眼摇尾) */
.pet-sprite-stage.state-idle {
  background-position-y: 0%;
  animation: petSpriteStepX 0.96s steps(6, end) infinite;
}

/* Row 1: waving (悬停热情挥爪打招呼) */
.pet-sprite-stage.state-waving {
  background-position-y: 33.3333%;
  animation: petSpriteStepX 0.72s steps(6, end) infinite;
}

/* Row 2: jumping (点击欢快蹦跳) */
.pet-sprite-stage.state-jumping {
  background-position-y: 66.6667%;
  animation: petSpriteStepX 0.66s steps(6, end) infinite;
}

/* Row 3: working (AI 思考/分析中) */
.pet-sprite-stage.state-working {
  background-position-y: 100%;
  animation: petSpriteStepX 0.68s steps(6, end) infinite;
}

/* 5. 底部铭牌 */
.pet-pod-footer {
  position: relative;
  margin-top: -8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  z-index: 2;
}

.pet-pod-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: rgba(255, 255, 255, 0.95);
  color: #334155;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(203, 213, 225, 0.85);
  box-shadow: 0 4px 10px rgba(15, 23, 42, 0.1);
  letter-spacing: 0.3px;
  white-space: nowrap;
  transition: all 0.25s ease;
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 6px rgba(16, 185, 129, 0.8);
}

.badge-dot.is-pulse {
  background: #f59e0b;
  box-shadow: 0 0 8px #f59e0b;
  animation: dotBlink 0.75s infinite alternate;
}

/* 6. 漂浮爱心 (Hover 动画) */
.pet-float-heart {
  position: absolute;
  top: 2px;
  right: 8px;
  opacity: 0;
  pointer-events: none;
  transform: translate(0, 0) scale(0);
  z-index: 3;
}

.svg-heart {
  width: 18px;
  height: 18px;
  fill: #f43f5e;
  filter: drop-shadow(0 2px 4px rgba(244, 63, 94, 0.45));
}

/* ==================== 7. 悬停与点击交互反馈 ==================== */
.cute-pet-copilot-trigger:hover .pet-pod-button {
  transform: translateY(-5px) scale(1.06);
}

.cute-pet-copilot-trigger:hover .pet-ground-shadow {
  transform: scale(0.84);
  opacity: 0.65;
}

.cute-pet-copilot-trigger:hover .pet-pod-badge {
  border-color: rgba(244, 63, 94, 0.45);
  color: #e11d48;
  box-shadow: 0 4px 12px rgba(244, 63, 94, 0.2);
}

.cute-pet-copilot-trigger:hover .pet-float-heart {
  animation: petHeartAscend 1.4s ease-out infinite;
}

.cute-pet-copilot-trigger:hover .pet-speech-bubble {
  border-color: rgba(244, 63, 94, 0.5);
  box-shadow:
    0 10px 26px rgba(15, 23, 42, 0.16),
    0 2px 12px rgba(244, 63, 94, 0.22);
}

.cute-pet-copilot-trigger:active .pet-pod-button {
  transform: translateY(1px) scale(0.95);
}

/* ==================== 8. 关键帧动画 ==================== */
@keyframes petSpriteStepX {
  from {
    background-position-x: 0%;
  }
  to {
    background-position-x: 120%;
  }
}

@keyframes pulseHaloGlow {
  0%,
  100% {
    transform: scale(0.92);
    opacity: 0.45;
  }
  50% {
    transform: scale(1.15);
    opacity: 0.85;
  }
}

@keyframes bubbleFloating {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-4px);
  }
}

@keyframes petHeartAscend {
  0% {
    transform: translate(0, 0) scale(0);
    opacity: 0;
  }
  25% {
    transform: translate(4px, -8px) scale(1.1);
    opacity: 1;
  }
  75% {
    transform: translate(-3px, -22px) scale(0.95);
    opacity: 0.85;
  }
  100% {
    transform: translate(3px, -32px) scale(0.5);
    opacity: 0;
  }
}

@keyframes pawWiggle {
  0%,
  100% {
    transform: rotate(0);
  }
  25% {
    transform: rotate(-14deg);
  }
  75% {
    transform: rotate(14deg);
  }
}

@keyframes dotBlink {
  from {
    opacity: 0.4;
  }
  to {
    opacity: 1;
  }
}
</style>
