<!--
/**
 * EditProfile.vue
 * @description 移动端应用文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="unified-page">
    <NavBar title="编辑资料" left-arrow @click-left="$router.back()" />

    <div class="content-container">
      <!-- 头像编辑 -->
      <div class="avatar-section">
        <div class="avatar-container" @click="handleAvatarClick">
          <img v-if="form.avatar" :src="form.avatar" alt="用户头像" class="avatar-img" @error="handleAvatarError" />
          <Icon v-else name="user-o" size="40" color="var(--text-tertiary)" />
          <div class="avatar-overlay">
            <Icon name="camera-o" size="20" color="var(--text-on-dark)" />
          </div>
        </div>
        <div class="avatar-hint">{{ uploading ? '头像上传中...' : '点击更换头像，上传后立即生效' }}</div>
      </div>

      <!-- 表单 -->
      <Form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <Field
          v-model="form.name" :disabled="saving || completed"
          name="name"
          label="姓名"
          placeholder="请输入姓名"
          :rules="rules.name"
        />
        <Field
          v-model="form.email" :disabled="saving || completed"
          name="email"
          label="邮箱"
          placeholder="请输入邮箱"
          :rules="rules.email"
        />
        <Field
          v-model="form.phone" :disabled="saving || completed"
          name="phone"
          label="手机号"
          placeholder="请输入手机号"
          :rules="rules.phone"
        />
        <Field
          v-model="form.departmentName"
          name="department"
          label="部门"
          placeholder="部门信息"
          readonly
        />
      </Form>

      <!-- 保存按钮 -->
      <div class="action-buttons">
        <Button type="primary" block @click="handleSave" :disabled="uploading || completed" :loading="saving"> 保存修改 </Button>
      </div>
    </div>

    <!-- 头像上传 -->
    <input
      ref="fileInput"
      type="file"
      accept="image/*"
      style="display: none"
      @change="handleFileChange"
    />
  </div>
</template>

<script setup>
  import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
  import { useRouter } from 'vue-router'
  import { NavBar, Icon, Field, Form, Button, showToast, showLoadingToast } from 'vant'
  import { useAuthStore } from '@/stores/auth'
  import { authApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'

  const router = useRouter()
  const authStore = useAuthStore()
  const formRef = ref(null)
  const fileInput = ref(null)
  const saving = ref(false)
  const uploading = ref(false)
  const completed = ref(false)
  let disposed = false
  onBeforeUnmount(() => { disposed = true })

  // 表单数据
  const form = reactive({
    name: '',
    email: '',
    phone: '',
    departmentName: '',
    avatar: ''
  })
  const { markSaved } = useUnsavedChanges(() => ({ name: form.name, email: form.email, phone: form.phone }), {
    busy: computed(() => saving.value || uploading.value)
  })

  // 验证规则
  const rules = {
    name: [
      { required: true, message: '请输入姓名' },
      { min: 2, max: 20, message: '姓名长度为2-20个字符' }
    ],
    email: [
      { required: true, message: '请输入邮箱' },
      { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: '请输入正确的邮箱格式' }
    ],
    phone: [
      { required: true, message: '请输入手机号' },
      { pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号' }
    ]
  }

  // 初始化数据
  onMounted(() => {
    const userInfo = authStore.user
    if (userInfo) {
      form.name = userInfo.realName || userInfo.name || ''
      form.email = userInfo.email || ''
      form.phone = userInfo.phone || ''
      form.departmentName = userInfo.departmentName || ''
      form.avatar = userInfo.avatar || ''
    }
    markSaved()
  })

  // 头像点击
  const handleAvatarClick = () => {
    if (!saving.value && !uploading.value && !completed.value) fileInput.value?.click()
  }

  const handleAvatarError = () => {
    form.avatar = ''
    authStore.clearInvalidAvatar(authStore.user?.avatar)
  }

  // 文件选择
  const handleFileChange = async (event) => {
    if (uploading.value || saving.value || completed.value) return
    const file = event.target.files[0]
    if (!file) return

    // 检查文件类型
    if (!file.type.startsWith('image/')) {
      showToast('请选择图片文件')
      return
    }

    // 检查文件大小（2MB）
    if (file.size > 2 * 1024 * 1024) {
      showToast('图片大小不能超过2MB')
      return
    }

    uploading.value = true
    try {
      const body = new FormData()
      body.append('avatar', file)
      const response = await authApi.uploadAvatar(body)
      if (disposed) return
      const data = extractApiData(response)
      if (!data.avatarUrl) throw new Error('上传结果缺少头像地址，请重试')
      form.avatar = data.avatarUrl
      await authStore.fetchUserProfile()
      if (!disposed) showToast('头像已更新')
    } catch (error) { if (!disposed) showToast(getApiErrorMessage(error, '头像上传失败')) }
    finally { uploading.value = false; if (fileInput.value) fileInput.value.value = '' }
  }

  // 保存修改
  const handleSave = async () => {
    if (saving.value || uploading.value || completed.value || disposed) return
    saving.value = true
    let loadingToast
    try {
      // 表单验证
      await formRef.value.validate()

      const snapshot = { ...form }
      loadingToast = showLoadingToast({
        message: '保存中...',
        forbidClick: true
      })

      // 调用更新接口
      await authStore.updateProfile({
        name: snapshot.name.trim(),
        email: snapshot.email.trim(),
        phone: snapshot.phone.trim(),
        avatar: snapshot.avatar
      })

      if (disposed) return
      completed.value = true
      markSaved()
      saving.value = false
      showToast('保存成功')
      router.back()
    } catch (error) {
      if (!disposed && !Array.isArray(error)) showToast(getApiErrorMessage(error, '保存失败，请重试'))
    } finally {
      saving.value = false
      loadingToast?.close()
    }
  }
</script>

<style lang="scss" scoped>
  .unified-page {
    min-height: 100%;
    background-color: var(--bg-primary);
  }

  .content-container {
    padding-top: 46px;
    padding-bottom: 20px;
  }

  .avatar-section {
    text-align: center;
    padding: 30px 20px;
    background: var(--bg-secondary);
    margin-bottom: 10px;

    .avatar-container {
      position: relative;
      display: inline-block;
      width: 80px;
      height: 80px;
      border-radius: 50%;
      overflow: hidden;
      background-color: var(--bg-secondary);
      cursor: pointer;

      .avatar-img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      .avatar-overlay {
        position: absolute;
        bottom: 0;
        left: 0;
        right: 0;
        height: 24px;
        background: rgba(0, 0, 0, 0.5);
        display: flex;
        align-items: center;
        justify-content: center;
      }
    }

    .avatar-hint {
      margin-top: 10px;
      font-size: 0.875rem;
      color: var(--text-secondary);
    }
  }

  .action-buttons {
    padding: 20px;
  }

  :deep(.van-cell) {
    background: var(--bg-secondary);
    margin-bottom: 1px;
  }

  :deep(.van-field__label) {
    width: 80px;
    color: var(--text-primary);
    font-weight: 500;
  }
</style>
