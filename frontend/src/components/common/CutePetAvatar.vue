<!--
/**
 * CutePetAvatar.vue
 * @description 动态萌宠头像组件（基于真实多帧序列帧动画精灵图）
 * @version 2.1.0
 */
-->
<template>
  <div
    class="cute-pet-avatar-root"
    :class="{
      'is-animated': animated,
      'is-happy': happy,
      [`pet-${activePetConfig.id}`]: true
    }"
    :style="{ width: `${size}px`, height: `${size}px` }"
  >
    <div
      class="cute-pet-avatar-sprite"
      :style="sheetUrl ? { backgroundImage: `url(${sheetUrl})` } : undefined"
      role="img"
      aria-label="AI 萌宠头像"
    ></div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import {
  DEFAULT_PET_ID,
  PET_CHANGE_EVENT,
  getCachedPetSheet,
  getPetConfig,
  getStoredPetId,
  loadPetSheet
} from '@/utils/cutePets'

const props = defineProps({
  size: {
    type: Number,
    default: 32
  },
  animated: {
    type: Boolean,
    default: true
  },
  happy: {
    type: Boolean,
    default: false
  },
  petId: {
    type: String,
    default: ''
  }
})

const syncedPetId = ref(DEFAULT_PET_ID)
const sheetUrl = ref('')
let loadRequest = 0

const handlePetChange = (event) => {
  const nextId = event?.detail?.petId
  if (nextId) {
    syncedPetId.value = getPetConfig(nextId).id
  }
}

const activePetConfig = computed(() => {
  if (props.petId) {
    return getPetConfig(props.petId)
  }
  return getPetConfig(syncedPetId.value)
})

watch(
  () => activePetConfig.value.id,
  async (id) => {
    const cached = getCachedPetSheet(id)
    if (cached) {
      sheetUrl.value = cached
      return
    }
    const req = ++loadRequest
    try {
      const url = await loadPetSheet(id)
      if (req === loadRequest) sheetUrl.value = url
    } catch {
      // Ignore transient image chunk errors in decorative avatar.
    }
  },
  { immediate: true }
)

onMounted(() => {
  syncedPetId.value = getStoredPetId()
  window.addEventListener(PET_CHANGE_EVENT, handlePetChange)
})

onBeforeUnmount(() => {
  window.removeEventListener(PET_CHANGE_EVENT, handlePetChange)
})
</script>

<style scoped>
.cute-pet-avatar-root {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  vertical-align: middle;
  border-radius: 50%;
  overflow: hidden;
  background: radial-gradient(circle at 50% 35%, rgba(255, 255, 255, 0.95) 0%, rgba(226, 232, 240, 0.85) 100%);
  box-shadow: inset 0 0 0 1px rgba(148, 163, 184, 0.35);
}

.cute-pet-avatar-sprite {
  width: 112%;
  height: 112%;
  background-repeat: no-repeat;
  background-size: 600% 400%;
  background-position: 0% 0%;
  transform: translateY(2%);
}

/* 开心状态切换至第 2 行 (waving 招手笑脸帧) */
.cute-pet-avatar-root.is-happy .cute-pet-avatar-sprite {
  background-position-y: 33.3333%;
}

/* 逐帧精灵动画 */
.cute-pet-avatar-root.is-animated .cute-pet-avatar-sprite {
  animation: petAvatarSpriteLoop 0.96s steps(6, end) infinite;
}

@keyframes petAvatarSpriteLoop {
  from {
    background-position-x: 0%;
  }
  to {
    background-position-x: 120%;
  }
}
</style>
