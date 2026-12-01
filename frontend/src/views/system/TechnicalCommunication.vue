<!--
/**
 * TechnicalCommunication.vue
 * @description 即时通讯管理页面
 * @date 2025-11-03
 */
-->
<template>
  <div class="module-page technical-communication-container">
    <PageHeader title="即时通讯" subtitle="发布与查看即时通讯">
      <template #actions>
        <el-button type="primary" :icon="Plus" @click="handleCreate" v-permission="'system:tech-comm:create'">发布通讯</el-button>
      </template>
    </PageHeader>

    <!-- 筛选栏 -->
    <FinanceQueryCard
      :model="filterForm"
      :loading="loading"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="关键词">
          <el-input
            v-model="filterForm.keyword"
            placeholder="搜索标题或内容"
            clearable
            @keyup.enter="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="分类">
          <el-select  v-model="filterForm.category" placeholder="全部分类" clearable>
            <el-option v-for="item in dictStore.getOptions('communication_category')" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select  v-model="filterForm.status" placeholder="全部状态" clearable>
            <el-option v-for="item in dictStore.getOptions('communication_status')" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 通讯列表 -->
    <el-card class="data-card journal-card" shadow="never">
      <BusinessTable
        :batch-actions="batchActions" :batch-loading="submitting || deleting || interactionLoading || commentLoading"
        :batch-refresh="loadCommunications"
        ref="tableRef"
        title="即时通讯"
        :data="communicationList"
        :loading="loading"
        row-key="id"
        label-key="title"
        v-loading="loading"
        border
        stripe
        @row-open="handleView"
      >

        <el-table-column prop="title" label="标题" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            <div class="communication-title">
              <el-tag v-if="row.isPinned" type="danger" size="small">置顶</el-tag>
              <span class="communication-title__text">{{ row.title }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="category" label="分类" width="100">
          <template #default="{ row }">
            <el-tag :type="getCategoryType(row.category)" size="small">{{ getCategoryText(row.category) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="90">
          <template #default="{ row }">
            <el-tag :type="getStatusType(row.status)" size="small">{{ getStatusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="visibility" label="可见性" width="90">
          <template #default="{ row }">
            <el-tag :type="row.visibility === 'private' ? 'warning' : 'info'" size="small">
              <el-icon v-if="row.visibility === 'private'"><Lock /></el-icon>
              {{ row.visibility === 'private' ? '私有' : '公开' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="authorName" label="作者" width="100" show-overflow-tooltip />
        <el-table-column label="发布时间 / 创建时间" width="180">
          <template #default="{ row }">{{ formatDate(row.publishedAt || row.createdAt) }}</template>
        </el-table-column>
        <el-table-column prop="viewCount" label="浏览" width="70" align="right">
          <template #default="{ row }">{{ row.viewCount || 0 }}</template>
        </el-table-column>
        <el-table-column prop="commentCount" label="评论" width="70" align="right">
          <template #default="{ row }">{{ row.commentCount || 0 }}</template>
        </el-table-column>
        <el-table-column prop="likeCount" label="点赞" width="70" align="right">
          <template #default="{ row }">{{ row.likeCount || 0 }}</template>
        </el-table-column>
        <el-table-column prop="favoriteCount" label="收藏" width="70" align="right">
          <template #default="{ row }">{{ row.favoriteCount || 0 }}</template>
        </el-table-column>
        <el-table-column label="抄送人数" width="90" align="right">
          <template #default="{ row }">{{ row.visibility === 'private' ? (row.recipientCount || 0) : '-' }}</template>
        </el-table-column>
        <template #actions="{ row }">
          <el-button size="small" @click="handleEdit(row)" v-permission="'system:tech-comm:edit'">
            <el-icon><Edit /></el-icon> 编辑
          </el-button>
          <el-button size="small" type="danger" @click="handleDelete(row)" v-permission="'system:tech-comm:delete'">
            <el-icon><Delete /></el-icon> 删除
          </el-button>
        </template>
        <template #empty>
          <EmptyState description="暂无即时通讯" />
        </template>
      </BusinessTable>

      <!-- 分页 -->
      <div v-if="total > 0" class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>

    <!-- 查看/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      :mode="dialogType === 'view' ? 'view' : 'form'"
      :detail-source="tableRef"
      :detail-navigation="detailNavigation"
      :detail-record="viewData.id ? viewData : null"
      :detail-loading="detailLoading || interactionLoading || commentLoading"
      :loading="detailLoading"
      width="800px"
      content-width="wide"
      :close-on-click-modal="false"
      :show-close="!submitting"
      :close-on-press-escape="!submitting"
      @closed="handleDialogClose"
    >
      <el-form
        ref="formRef"
        :model="form"
        :disabled="submitting"
        :rules="formRules"
        label-width="100px"
        v-if="dialogType !== 'view'"
      >
        <el-form-item label="标题" prop="title">
          <el-input v-model="form.title" placeholder="请输入标题" />
        </el-form-item>
        <el-form-item label="分类" prop="category">
          <el-select v-model="form.category" placeholder="请选择分类">
            <el-option v-for="item in dictStore.getOptions('communication_category')" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="摘要" prop="summary">
          <el-input
            v-model="form.summary"
            type="textarea"
            :rows="3"
            placeholder="请输入摘要"
            maxlength="500"
            show-word-limit
          />
        </el-form-item>
        <el-form-item label="标签">
          <el-select
            v-model="form.tags"
            multiple
            filterable
            allow-create
            placeholder="请选择或输入标签"
          >
            <el-option
              v-for="tag in commonTags"
              :key="tag"
              :label="tag"
              :value="tag"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="内容" prop="content">
          <RichTextEditor v-model="form.content" placeholder="请输入内容" />
        </el-form-item>
        <el-form-item label="附件">
          <AttachmentUpload v-model="form.attachments" />
        </el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="form.status">
            <el-radio value="draft">草稿</el-radio>
            <el-radio value="published">发布</el-radio>
            <el-radio value="archived">归档</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="置顶">
          <el-switch v-model="form.isPinned" />
        </el-form-item>

        <!-- 可见性选择 -->
        <el-form-item label="可见性" prop="visibility">
          <el-radio-group v-model="form.visibility">
            <el-radio v-permission="NOTIFICATION_PERMISSIONS.TECH_COMM_BROADCAST" value="public">
              <el-icon><View /></el-icon> 公开（所有人可见）
            </el-radio>
            <el-radio value="private">
              <el-icon><Lock /></el-icon> 私有（仅抄送人可见）
            </el-radio>
          </el-radio-group>
          <div style="color: var(--color-text-secondary); font-size: 12px; margin-top: 5px;">
            私有模式下，只有被抄送的人员才能查看此通讯
          </div>
        </el-form-item>

        <!-- 抄送人员选择（仅私有模式显示） -->
        <el-form-item
          v-if="form.visibility === 'private'"
          label="抄送人员"
          required
        >
          <UserSelector v-model="selectedRecipients" />
          <div style="color: var(--color-warning); font-size: 12px; margin-top: 5px;">
            <el-icon><Warning /></el-icon> 请至少选择一个用户或部门
          </div>
        </el-form-item>
      </el-form>

      <!-- 查看模式 -->
      <div v-else-if="viewData.id" class="view-content">
        <div class="view-header">
          <h2>{{ viewData.title }}</h2>
          <div class="view-meta">
            <el-tag :type="getCategoryType(viewData.category)">
              {{ getCategoryText(viewData.category) }}
            </el-tag>
            <span class="author">作者：{{ viewData.authorName }}</span>
            <span class="time">发布时间：{{ formatDate(viewData.publishedAt) }}</span>
            <span class="views">浏览：{{ viewData.viewCount || 0 }} 次</span>
          </div>
          <div class="view-stats">
            <span><el-icon><Star /></el-icon> {{ viewData.likeCount || 0 }} 点赞</span>
            <span><el-icon><Collection /></el-icon> {{ viewData.favoriteCount || 0 }} 收藏</span>
            <span><el-icon><ChatDotRound /></el-icon> {{ comments.length }} 评论</span>
          </div>
          <div class="view-actions">
            <el-button
              :type="userLiked ? 'primary' : 'default'"
              @click="handleToggleLike"
              :loading="interactionLoading"
            >
              <el-icon><Star /></el-icon> {{ userLiked ? '已点赞' : '点赞' }}
            </el-button>
            <el-button
              :type="userFavorited ? 'warning' : 'default'"
              @click="handleToggleFavorite"
              :loading="interactionLoading"
            >
              <el-icon><Collection /></el-icon> {{ userFavorited ? '已收藏' : '收藏' }}
            </el-button>
          </div>
        </div>
        <div class="view-summary">{{ viewData.summary }}</div>
        <div v-if="viewData.tags && viewData.tags.length > 0" class="view-tags" aria-label="通讯标签">
          <strong>标签</strong>
          <el-tag v-for="tag in viewData.tags" :key="tag" size="small" effect="plain">{{ tag }}</el-tag>
        </div>
        <div class="view-body" v-html="sanitizedContent"></div>

        <!-- 附件列表 -->
        <div v-if="viewData.attachments && viewData.attachments.length > 0" class="view-attachments">
          <h3>附件</h3>
          <AttachmentUpload :model-value="viewData.attachments" :readonly="true" />
        </div>

        <!-- 抄送人员信息（仅私有通讯显示） -->
        <div v-if="viewData.visibility === 'private'" class="recipients-section">
          <el-divider />
          <div class="section-header">
            <h3>
              <el-icon><Lock /></el-icon> 抄送人员
            </h3>
            <el-button
              type="primary"
              link
              @click="showRecipients = !showRecipients"
            >
              {{ showRecipients ? '收起' : '展开' }}
              <el-icon>
                <ArrowDown v-if="!showRecipients" />
                <ArrowUp v-else />
              </el-icon>
            </el-button>
          </div>

          <transition name="recipients-expand">
            <div v-show="showRecipients" class="recipients-expand">
              <div class="recipients-expand__inner">
                <RecipientsList :communication-id="viewData.id" ref="recipientsListRef" />
              </div>
            </div>
          </transition>
        </div>

        <!-- 评论区 -->
        <div class="comments-section">
          <h3>评论 ({{ comments.length }})</h3>
          <div class="comment-input">
            <el-input
              v-model="commentContent"
              type="textarea"
              :rows="3"
              placeholder="写下你的评论..."
            />
            <el-button type="primary" @click="handleAddComment" :loading="commentLoading" class="mt-10">
              发表评论
            </el-button>
          </div>
          <div class="comment-list">
            <div v-for="comment in comments" :key="comment.id" class="comment-item">
              <div class="comment-header">
                <span class="comment-author">{{ comment.userName || '-' }}</span>
                <span class="comment-time">{{ formatDate(comment.createdAt) }}</span>
              </div>
              <div class="comment-content">{{ comment.content }}</div>
            </div>
          </div>
        </div>
      </div>

      <template #footer v-if="dialogType !== 'view'">
        <el-button :disabled="submitting" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" v-permission="dialogType === 'create' ? 'system:tech-comm:create' : 'system:tech-comm:edit'" @click="handleSubmit" :loading="submitting" :disabled="detailLoading">
          {{ dialogType === 'create' ? '发布' : '保存' }}
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { NOTIFICATION_PERMISSIONS } from '@/constants/notification'
import { useAuthStore } from '@/stores/auth'
import { useDictionaryStore } from '@/stores/dictionary'
import { ref, reactive, computed, onMounted, onActivated, onBeforeUnmount, onDeactivated, watch } from 'vue'
import { formatDateTime } from '@/utils/helpers/dateUtils'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import {
  Plus, View, Star, Collection, ChatDotRound,
  Lock, Warning, ArrowDown, ArrowUp, Edit, Delete
} from '@element-plus/icons-vue'
import technicalCommunicationApi from '@/api/technicalCommunication'
import RichTextEditor from '@/components/RichTextEditor.vue'
import AttachmentUpload from '@/components/AttachmentUpload.vue'
import UserSelector from '@/components/UserSelector.vue'
import RecipientsList from '@/components/RecipientsList.vue'
import DOMPurify from 'dompurify'
import { parseResponseData } from '@/utils/responseParser'

const dictStore = useDictionaryStore()
// 路由 - 必须在 setup 顶层调用
const route = useRoute()

// 数据
const loading = ref(false)
const communicationList = ref([])
const total = ref(0)
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(10)
})

const filterForm = reactive({
  category: '',
  status: '',  // 默认显示所有状态
  keyword: ''
})

const dialogVisible = ref(false)
const dialogType = ref('create') // create, edit, view
const tableRef = ref(null)
const detailLoading = ref(false)
const detailCursor = ref(null)
let detailRequestId = 0
let detailReady = false
const detailNavigation = computed(() => dialogType.value === 'view' && detailCursor.value
  ? tableRef.value?.getDetailNavigation(detailCursor.value) : null)
watch(dialogVisible, (visible) => {
  if (!visible) { detailReady = false; resetDetailSession(true) }
}, { flush: 'sync' })
const dialogTitle = computed(() => {
  const titleMap = {
    create: '发布即时通讯',
    edit: '编辑即时通讯',
    view: '查看即时通讯'
  }
  return titleMap[dialogType.value]
})

const form = reactive({
  title: '',
  category: '',
  tags: [],
  summary: '',
  content: '',
  attachments: [],
  status: 'published',  // 默认为已发布
  isPinned: false,
  visibility: 'private',
  recipients: [],
  departmentRecipients: []
})

const formRef = ref(null)
const formRules = {
  title: [{ required: true, message: '请输入标题', trigger: 'blur' }],
  category: [{ required: true, message: '请选择分类', trigger: 'change' }],
  summary: [{ required: true, message: '请输入摘要', trigger: 'blur' }],
  content: [{ required: true, message: '请输入内容', trigger: 'blur' }]
}

const commonTags = ['系统更新', '功能优化', '问题修复', '新功能', '操作指南', '最佳实践']
const submitting = ref(false)
const deleting = ref(false)
const authStore = useAuthStore()
const viewData = ref({})
const comments = ref([])
const commentContent = ref('')

// ✅ 安全修复: 使用 DOMPurify 替代正则表达式清洗，防止 XSS
const sanitizeHtml = (html) => {
  if (!html) return ''
  return DOMPurify.sanitize(html)
}

// 安全的内容渲染
const sanitizedContent = computed(() => sanitizeHtml(viewData.value.content))

// 互动状态
const userLiked = ref(false)
const userFavorited = ref(false)
const interactionLoading = ref(false)
const commentLoading = ref(false)

// 抄送相关
const selectedRecipients = ref({ users: [], departments: [] })
const showRecipients = ref(false)
const recipientsListRef = ref(null)

// 监听抄送选择变化
watch(selectedRecipients, (val) => {
  form.recipients = val.users
  form.departmentRecipients = val.departments
}, { deep: true })


// 方法
let listRequestSeq = 0

const loadCommunications = async () => {
  const reqSeq = ++listRequestSeq
  try {
    loading.value = true
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize,
      ...filterForm
    }
    const res = await technicalCommunicationApi.getCommunications(params)
    if (reqSeq !== listRequestSeq) return
    const responseData = parseResponseData(res)
    communicationList.value = responseData.list || []
    total.value = Number(responseData.total) || 0
  } catch {
    if (reqSeq !== listRequestSeq) return
    ElMessage.error('加载失败')
  } finally {
    if (reqSeq === listRequestSeq) loading.value = false
  }
}

const handleSearch = () => {
  pagination.page = 1
  loadCommunications()
}

const handleReset = () => {
  filterForm.category = ''
  filterForm.status = ''  // 重置为显示所有状态
  filterForm.keyword = ''
  handleSearch()
}

const handleSizeChange = () => {
  pagination.page = 1
  loadCommunications()
}

const handlePageChange = () => {
  loadCommunications()
}

const handleCreate = () => {
  if (submitting.value || deleting.value || !authStore.hasPermission('system:tech-comm:create')) return
  resetDetailSession()
  dialogType.value = 'create'
  resetForm()
  dialogVisible.value = true
  detailReady = true
}

const handleEdit = async (item) => {
  if (submitting.value || deleting.value || !authStore.hasPermission('system:tech-comm:edit')) return
  const viewedRecord = viewData.value.id === item.id ? { ...viewData.value } : null
  resetDetailSession(true)
  const requestId = detailRequestId
  const isCurrent = () => requestId === detailRequestId && dialogVisible.value
  detailLoading.value = true
  dialogVisible.value = true
  try {
    const record = viewedRecord || parseResponseData(await technicalCommunicationApi.getCommunicationDetail(item.id))
    if (!isCurrent()) return
    if (!record?.id) throw new Error('无法获取即时通讯数据')
    let recipients = { users: [], departments: [] }
    // 使用完整详情编辑，避免列表摘要覆盖正文或遗留上一条的抄送人。
    if (record.visibility === 'private') {
      const res = await technicalCommunicationApi.getRecipients(item.id)
      if (!isCurrent()) return
      const data = parseResponseData(res)
      recipients = {
        users: data.recipients?.filter(r => r.recipientType === 'cc').map(r => r.userId) || [],
        departments: data.departments?.map(d => d.departmentId) || []
      }
    }
    resetForm()
    dialogType.value = 'edit'
    Object.assign(form, {
      id: record.id,
      title: record.title,
      category: record.category,
      tags: [...(record.tags || [])],
      summary: record.summary || '',
      content: record.content || '',
      attachments: [...(record.attachments || [])],
      status: record.status,
      isPinned: record.isPinned === true || Number(record.isPinned) === 1,
      visibility: record.visibility || 'public'
    })
    selectedRecipients.value = recipients
    detailReady = true
  } catch (error) {
    if (!isCurrent()) return
    console.error('加载通讯编辑数据失败:', error)
    ElMessage.error('加载编辑信息失败')
    if (!detailReady) dialogVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

const handleView = async (item) => {
  if (submitting.value || deleting.value) return
  resetDetailSession(true)
  const requestId = detailRequestId
  const isCurrent = () => requestId === detailRequestId && dialogVisible.value
  detailLoading.value = true
  dialogVisible.value = true
  try {
    const res = await technicalCommunicationApi.getCommunicationDetail(item.id)
    if (!isCurrent()) return
    const responseData = parseResponseData(res)
    if (!responseData?.id) throw new Error('无法获取即时通讯数据')

    // 加载用户互动状态
    const interaction = await loadUserInteraction(item.id)
    if (!isCurrent()) return

    // 自动标记为已读
    try {
      await technicalCommunicationApi.markAsRead(item.id)
    } catch (error) {
      // 静默失败，不影响用户体验
      console.error('标记已读失败:', error)
    }
    if (!isCurrent()) return
    dialogType.value = 'view'
    detailCursor.value = responseData
    viewData.value = responseData
    comments.value = responseData.comments || []
    userLiked.value = Boolean(interaction.liked)
    userFavorited.value = Boolean(interaction.favorited)
    detailReady = true
  } catch {
    if (!isCurrent()) return
    ElMessage.error('加载详情失败')
    if (!detailReady) dialogVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

// 加载用户互动状态
const loadUserInteraction = async (id) => {
  try {
    const res = await technicalCommunicationApi.getUserInteraction(id)
    return parseResponseData(res) || {}
  } catch (error) {
    console.error('加载互动状态失败:', error)
    return {}
  }
}

// 切换点赞
const handleToggleLike = async () => {
  if (interactionLoading.value || detailLoading.value || !viewData.value.id) return
  const id = viewData.value.id
  const requestId = detailRequestId
  const isCurrent = () => requestId === detailRequestId && dialogVisible.value

  try {
    interactionLoading.value = true
    await technicalCommunicationApi.toggleLike(id)
    if (!isCurrent()) return
    userLiked.value = !userLiked.value

    // 更新统计数据
    if (userLiked.value) {
      viewData.value.likeCount = (viewData.value.likeCount || 0) + 1
    } else {
      viewData.value.likeCount = Math.max((viewData.value.likeCount || 0) - 1, 0)
    }

    ElMessage.success(userLiked.value ? '点赞成功' : '取消点赞')

    // 刷新列表
    loadCommunications()
  } catch {
    if (!isCurrent()) return
    ElMessage.error('操作失败')
  } finally {
    if (isCurrent()) interactionLoading.value = false
  }
}

// 切换收藏
const handleToggleFavorite = async () => {
  if (interactionLoading.value || detailLoading.value || !viewData.value.id) return
  const id = viewData.value.id
  const requestId = detailRequestId
  const isCurrent = () => requestId === detailRequestId && dialogVisible.value

  try {
    interactionLoading.value = true
    await technicalCommunicationApi.toggleFavorite(id)
    if (!isCurrent()) return
    userFavorited.value = !userFavorited.value

    // 更新统计数据
    if (userFavorited.value) {
      viewData.value.favoriteCount = (viewData.value.favoriteCount || 0) + 1
    } else {
      viewData.value.favoriteCount = Math.max((viewData.value.favoriteCount || 0) - 1, 0)
    }

    ElMessage.success(userFavorited.value ? '收藏成功' : '取消收藏')

    // 刷新列表
    loadCommunications()
  } catch {
    if (!isCurrent()) return
    ElMessage.error('操作失败')
  } finally {
    if (isCurrent()) interactionLoading.value = false
  }
}

const handleDelete = async (item) => {
  if (deleting.value || submitting.value || !authStore.hasPermission('system:tech-comm:delete')) return
  const id = item.id
  deleting.value = true
  try {
    await ElMessageBox.confirm('确定要删除这条即时通讯吗？', '提示', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning'
    })
      await technicalCommunicationApi.deleteCommunication(id)
      ElMessage.success('删除成功')
      if (dialogType.value === 'view' && viewData.value.id === id) dialogVisible.value = false
      await loadCommunications()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error('删除失败')
  } finally { deleting.value = false }
}

const handleSubmit = async () => {
  if (!formRef.value || detailLoading.value || submitting.value || deleting.value || dialogType.value === 'view') return
  if (!authStore.hasPermission(dialogType.value === 'create' ? 'system:tech-comm:create' : 'system:tech-comm:edit')) return

  // 私有模式验证
  if (form.visibility === 'private') {
    if (selectedRecipients.value.users.length === 0 &&
        selectedRecipients.value.departments.length === 0) {
      ElMessage.warning('私有模式下请至少选择一个用户或部门')
      return
    }
  }

  submitting.value = true
  const mode = dialogType.value
  const id = form.id
  try {
      const valid = await formRef.value.validate().catch(() => false)
      if (!valid) return
      const data = {
        title: form.title,
        category: form.category,
        tags: [...form.tags],
        summary: form.summary,
        content: form.content,
        attachments: [...form.attachments],
        status: form.status,
        isPinned: form.isPinned ? 1 : 0,
        visibility: form.visibility,
        recipients: [...form.recipients],
        departmentRecipients: [...form.departmentRecipients]
      }

      if (mode === 'create') {
        await technicalCommunicationApi.createCommunication(data)
        ElMessage.success('发布成功')
      } else {
        await technicalCommunicationApi.updateCommunication(id, data)
        ElMessage.success('保存成功')
      }

      dialogVisible.value = false
      loadCommunications()
  } catch {
      ElMessage.error('操作失败')
  } finally {
      submitting.value = false
  }
}

const handleAddComment = async () => {
  if (commentLoading.value || detailLoading.value || !viewData.value.id) return
  if (!commentContent.value.trim()) {
    ElMessage.warning('请输入评论内容')
    return
  }

  const id = viewData.value.id
  const requestId = detailRequestId
  const isCurrent = () => requestId === detailRequestId && dialogVisible.value
  commentLoading.value = true
  try {
    await technicalCommunicationApi.addComment(id, {
      content: commentContent.value
    })
    if (!isCurrent()) return
    ElMessage.success('评论成功')
    commentContent.value = ''
    // 重新加载详情
    const res = await technicalCommunicationApi.getCommunicationDetail(id)
    if (!isCurrent()) return
    const responseData = parseResponseData(res)
    comments.value = responseData.comments || []
  } catch {
    if (!isCurrent()) return
    ElMessage.error('评论失败')
  } finally {
    if (isCurrent()) commentLoading.value = false
  }
}

const resetDetailSession = (preserveContent = false) => {
  detailRequestId++
  detailLoading.value = false
  interactionLoading.value = false
  commentLoading.value = false
  if (!preserveContent) {
    detailCursor.value = null
    viewData.value = {}
    comments.value = []
    commentContent.value = ''
    userLiked.value = false
    userFavorited.value = false
    showRecipients.value = false
  }
}

const handleDialogClose = () => {
  if (dialogVisible.value) return
  resetDetailSession()
  resetForm()
}
onBeforeUnmount(() => { detailRequestId++ })
onDeactivated(() => { dialogVisible.value = false; detailRequestId++ })

const resetForm = () => {
  form.id = null
  form.title = ''
  form.category = ''
  form.tags = []
  form.summary = ''
  form.content = ''
  form.attachments = []
  form.status = 'published'  // 默认为已发布
  form.isPinned = false
  form.visibility = 'private'
  form.recipients = []
  form.departmentRecipients = []

  // 重置抄送选择
  selectedRecipients.value = { users: [], departments: [] }
  showRecipients.value = false

  if (formRef.value) {
    formRef.value.clearValidate()
  }

  // 重置互动状态
  userLiked.value = false
  userFavorited.value = false
}

const getCategoryType = (category) => {
  const typeMap = {
    update: 'primary',
    guide: 'success',
    specification: 'warning',
    announcement: 'danger'
  }
  return typeMap[category] || 'info'
}

const getCategoryText = (category) => {
  const textMap = {
    update: '更新日志',
    guide: '操作指南',
    specification: '技术规范',
    announcement: '公告'
  }
  return textMap[category] || category
}

const getStatusType = (status) => {
  const typeMap = {
    published: 'success',
    draft: 'info',
    archived: 'warning'
  }
  return typeMap[status] || 'info'
}

const getStatusText = (status) => {
  const textMap = {
    published: '已发布',
    draft: '草稿',
    archived: '已归档'
  }
  return textMap[status] || status
}

const formatDate = (date) => formatDateTime(date)

// 生命周期
let lastAutoOpenedQueryId = null
let mountedReady = false

const openRouteCommunication = async () => {
  const rawId = route.query?.id
  if (!rawId) {
    lastAutoOpenedQueryId = null
    return
  }
  const id = Number.parseInt(rawId, 10)
  if (!Number.isInteger(id) || id <= 0 || id === lastAutoOpenedQueryId) return
  lastAutoOpenedQueryId = id
  const item = communicationList.value.find(c => c.id === id)
  await handleView(item || { id })
}

watch(dialogVisible, (visible) => {
  if (!visible && !route.query?.id) lastAutoOpenedQueryId = null
})

watch(() => route.query?.id, async () => {
  if (!mountedReady || route.path !== '/system/technical-communication') return
  await openRouteCommunication()
})

onMounted(async () => {
  await loadCommunications()
  mountedReady = true
  await openRouteCommunication()
})

onActivated(async () => {
  if (!mountedReady) return
  await loadCommunications()
  await openRouteCommunication()
})
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:tech-comm:delete', execute: row => technicalCommunicationApi.deleteCommunication(row.id) }
]
</script>

<style scoped>
.communication-title {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.communication-title :deep(.el-tag) {
  flex-shrink: 0;
}

.communication-title__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.communication-preview {
  display: grid;
  gap: 12px;
  padding: 16px 24px;
  color: var(--color-text-secondary);
}

.communication-preview strong {
  color: var(--color-text-primary);
}

.communication-preview__summary p {
  margin: 6px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.6;
}

.communication-preview__tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.editor-container {
  width: 100%;
}

.content-editor {
  width: 100%;
  padding: 10px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  font-family: var(--font-ui);
  font-size: 14px;
  line-height: 1.6;
  resize: vertical;
}

.content-editor:focus {
  outline: none;
  border-color: var(--el-color-primary);
}

.view-content {
  padding: 20px;
}

.view-header {
  margin-bottom: 20px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.view-header h2 {
  margin: 0 0 12px 0;
  font-size: 28px;
  font-weight: 600;
}

.view-meta {
  display: flex;
  gap: 20px;
  align-items: center;
  font-size: 14px;
  color: var(--el-text-color-secondary);
  margin-bottom: 12px;
}

.view-stats {
  display: flex;
  gap: 24px;
  margin-bottom: 16px;
  font-size: 14px;
  color: var(--el-text-color-regular);
}

.view-stats span {
  display: flex;
  align-items: center;
  gap: 4px;
}

.view-actions {
  display: flex;
  gap: 12px;
  margin-bottom: 20px;
}

.view-attachments {
  margin-top: 20px;
  padding-top: 20px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.view-attachments h3 {
  margin: 0 0 16px 0;
  font-size: 18px;
  font-weight: 600;
}

.view-summary {
  padding: 16px;
  background-color: var(--el-fill-color-light);
  border-left: 4px solid var(--el-color-primary);
  margin-bottom: 24px;
  font-size: 15px;
  line-height: 1.6;
}

.view-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 24px;
}

.view-body {
  line-height: 1.8;
  font-size: 15px;
  color: var(--el-text-color-primary);
  margin-bottom: 40px;
}

.view-body :deep(h1),
.view-body :deep(h2),
.view-body :deep(h3) {
  margin-top: 24px;
  margin-bottom: 16px;
  font-weight: 600;
}

.view-body :deep(p) {
  margin-bottom: 16px;
}

.view-body :deep(code) {
  background-color: var(--el-fill-color-light);
  padding: 2px 6px;
  border-radius: 4px;
  font-family: var(--font-ui);
}

.view-body :deep(pre) {
  background-color: var(--el-fill-color-dark);
  padding: 16px;
  border-radius: 8px;
  overflow-x: auto;
}

.comments-section {
  margin-top: 40px;
  padding-top: 20px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.comments-section h3 {
  margin: 0 0 20px 0;
  font-size: 18px;
  font-weight: 600;
}

.comment-input {
  margin-bottom: 24px;
}

.comment-list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.comment-item {
  padding: 16px;
  background-color: var(--el-fill-color-light);
  border-radius: 8px;
}

.comment-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 8px;
}

.comment-author {
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.comment-time {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.comment-content {
  color: var(--el-text-color-regular);
  line-height: 1.6;
}

/* 抄送相关样式 */
.recipients-section {
  margin-top: 20px;
  padding: 20px;
  background-color: var(--el-fill-color-light);
  border-radius: 8px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 15px;
}

.section-header h3 {
  margin: 0;
  color: var(--color-text-primary);
  font-size: 16px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.recipients-expand {
  display: grid;
  grid-template-rows: 1fr;
}

.recipients-expand__inner {
  min-height: 0;
  overflow: hidden;
}

.recipients-expand-enter-active,
.recipients-expand-leave-active {
  transition: grid-template-rows 0.22s cubic-bezier(0.2, 0, 0, 1),
    opacity 0.16s ease;
}

.recipients-expand-enter-from,
.recipients-expand-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}

.recipients-expand-enter-to,
.recipients-expand-leave-from {
  grid-template-rows: 1fr;
  opacity: 1;
}
</style>
