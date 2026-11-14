<template>
  <div
    class="decorative-avatar-frame"
    :class="rootClasses"
    :style="frameCssVars"
    role="img"
    :aria-label="ariaLabel"
  >
    <!-- 背景柔光层：仅 opacity/transform 动画，走合成层不触发重绘 -->
    <span v-if="showGlow" class="avatar-frame-glow" aria-hidden="true"></span>

    <!-- 原有图片特效框（全部保留） -->
    <img
      v-if="frameImage"
      class="avatar-frame-image"
      :src="frameImage"
      alt=""
      aria-hidden="true"
      draggable="false"
      decoding="async"
      :loading="lazy ? 'lazy' : 'eager'"
      @error="onFrameImageError"
    />

    <el-avatar
      :size="resolvedAvatarSize"
      :src="resolvedAvatarSrc"
      class="decorative-avatar"
      @error="handleError"
    >
      {{ fallbackInitial }}
    </el-avatar>
  </div>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { getAvatarInnerRatio } from '@/utils/avatarFrames'

/** 不大于该尺寸（顶栏 / 排行榜小头像）时关闭动效与柔光，只保留静态外框 */
const COMPACT_FRAME_SIZE = 48

const props = defineProps({
  frame: {
    type: Object,
    default: null
  },
  avatar: {
    type: String,
    default: ''
  },
  name: {
    type: String,
    default: ''
  },
  size: {
    type: Number,
    default: 140
  },
  /** 传 0 则按特效配置自动算占比 */
  avatarSize: {
    type: Number,
    default: 0
  },
  defaultAvatar: {
    type: String,
    default: '/default-avatar.webp'
  },
  /** 列表/选择器中大量出现时开启，延迟加载离屏特效图 */
  lazy: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['avatar-error'])

const imageLoadFailed = ref(false)
const avatarLoadFailed = ref(false)
const defaultAvatarLoadFailed = ref(false)

watch(
  () => props.avatar,
  () => {
    avatarLoadFailed.value = false
    defaultAvatarLoadFailed.value = false
  }
)

watch(
  () => props.defaultAvatar,
  () => {
    defaultAvatarLoadFailed.value = false
  }
)

watch(
  () => props.frame?.image,
  () => {
    imageLoadFailed.value = false
  }
)

const frameImage = computed(() => {
  if (imageLoadFailed.value) return ''
  return props.frame?.image || ''
})

const resolvedAvatarSrc = computed(() => {
  if (props.avatar && !avatarLoadFailed.value) return props.avatar
  if (props.defaultAvatar && !defaultAvatarLoadFailed.value) return props.defaultAvatar
  return ''
})

const isNone = computed(
  () => !props.frame || props.frame.variant === 'none' || props.frame.id === 'none' || !frameImage.value
)

const isCompact = computed(() => props.size <= COMPACT_FRAME_SIZE)

const resolvedAvatarSize = computed(() => {
  if (props.avatarSize > 0) return props.avatarSize
  // 特效图缺失/加载失败时不再预留外框空间，头像占满容器
  const ratio = isNone.value ? 1 : getAvatarInnerRatio(props.frame)
  return Math.max(20, Math.round(props.size * ratio))
})

const motion = computed(() => {
  if (isNone.value || isCompact.value) return ''
  const value = props.frame?.motion
  return value && value !== 'none' ? value : ''
})

const showGlow = computed(() => !isNone.value && !isCompact.value && Boolean(props.frame?.glow))

const rootClasses = computed(() => [
  `frame-${props.frame?.id || 'none'}`,
  `variant-${props.frame?.variant || 'none'}`,
  motion.value ? `frame-motion-${motion.value}` : '',
  { 'is-none': isNone.value, 'is-compact': isCompact.value }
])

const frameCssVars = computed(() => {
  const vars = {
    '--frame-size': `${props.size}px`,
    '--avatar-size': `${resolvedAvatarSize.value}px`
  }
  if (showGlow.value) vars['--frame-glow'] = props.frame.glow
  return vars
})

const ariaLabel = computed(() => (props.name ? `${props.name}的头像` : '用户头像'))

const fallbackInitial = computed(() => {
  return props.name ? props.name.slice(0, 1).toUpperCase() : 'U'
})

function handleError() {
  if (props.avatar && !avatarLoadFailed.value) {
    avatarLoadFailed.value = true
    emit('avatar-error', props.avatar)
    return
  }

  if (props.defaultAvatar && !defaultAvatarLoadFailed.value) {
    defaultAvatarLoadFailed.value = true
  }
}

function onFrameImageError() {
  imageLoadFailed.value = true
}
</script>

<style scoped>
.decorative-avatar-frame {
  --frame-size: 140px;
  --avatar-size: 100px;
  --frame-glow: transparent;
  position: relative;
  width: var(--frame-size);
  height: var(--frame-size);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 var(--frame-size);
  box-sizing: border-box;
  /* 允许光环/星点外溢，避免被裁成硬边 */
  overflow: visible;
  isolation: isolate;
  line-height: 1;
  vertical-align: middle;
  /* 禁止 contain:layout，避免 fixed/绝对定位子层错位 */
  contain: style;
}

/* —— 背景柔光：静态径向渐变只绘制一次，动画仅改 opacity/transform —— */
.avatar-frame-glow {
  position: absolute;
  inset: 6%;
  z-index: 0;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(
    circle,
    color-mix(in srgb, var(--frame-glow) 46%, transparent) 0%,
    color-mix(in srgb, var(--frame-glow) 20%, transparent) 55%,
    transparent 72%
  );
  opacity: 0.7;
}

/* —— 图片特效框 —— */
.avatar-frame-image {
  position: absolute;
  inset: 0;
  width: var(--frame-size);
  height: var(--frame-size);
  z-index: 2;
  display: block;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
  transform-origin: center center;
  /* 无偏移的对称投影：旋转时阴影不会跟着绕圈晃动 */
  filter: drop-shadow(0 0 4px color-mix(in srgb, var(--color-text-primary) 14%, transparent));
}

.decorative-avatar {
  position: relative;
  z-index: 1;
  width: var(--avatar-size) !important;
  height: var(--avatar-size) !important;
  flex: 0 0 var(--avatar-size);
  border: 2px solid var(--el-bg-color, var(--color-bg-base));
  background: var(--el-fill-color, var(--color-fill-light));
  color: var(--el-text-color-secondary);
  font-size: calc(var(--avatar-size) * 0.32);
  font-weight: 600;
  box-shadow:
    0 1px 2px color-mix(in srgb, var(--color-text-primary) 8%, transparent),
    0 4px 12px color-mix(in srgb, var(--color-text-primary) 6%, transparent);
}

:deep(.decorative-avatar img) {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: cover;
}

.is-none .decorative-avatar {
  border-color: var(--color-border-lighter, var(--el-border-color-lighter));
  box-shadow: 0 2px 8px color-mix(in srgb, var(--color-text-primary) 6%, transparent);
}

/* 顶栏/排行榜等小尺寸：减弱阴影，静态展示 */
.is-compact .avatar-frame-image {
  filter: drop-shadow(0 0 2px color-mix(in srgb, var(--color-text-primary) 10%, transparent));
}

.is-compact .decorative-avatar {
  box-shadow: 0 1px 2px color-mix(in srgb, var(--color-text-primary) 8%, transparent);
}

/* Keep motion on transform/opacity so avatar frames reuse their painted
   image instead of recalculating a drop-shadow on every animation frame.
   低配 / 减少动效模式由全局 performance-policy.css 统一降级。 */
.frame-motion-breath .avatar-frame-image {
  animation: avatarFrameImageBreath 4s ease-in-out infinite;
}

.frame-motion-slow-spin .avatar-frame-image {
  animation: avatarFrameImageSpin 22s linear infinite;
}

.frame-motion-breath .avatar-frame-glow,
.frame-motion-slow-spin .avatar-frame-glow {
  animation: avatarFrameGlowPulse 4s ease-in-out infinite;
}

@keyframes avatarFrameImageBreath {
  0%, 100% {
    transform: scale(1);
    opacity: 0.94;
  }
  50% {
    transform: scale(1.018);
    opacity: 1;
  }
}

@keyframes avatarFrameImageSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@keyframes avatarFrameGlowPulse {
  0%, 100% {
    transform: scale(0.96);
    opacity: 0.55;
  }
  50% {
    transform: scale(1.04);
    opacity: 0.9;
  }
}
</style>
