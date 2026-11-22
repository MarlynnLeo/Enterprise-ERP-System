<template>
  <div class="record-page">
    <NavBar :title="config.title" left-arrow @click-left="router.back()" />

    <div v-if="loading" class="state">
      <Loading size="24px" vertical>加载中...</Loading>
    </div>

    <div v-else-if="record" class="content">
      <div class="hero">
        <div class="hero-icon">
          <SvgIcon :name="config.icon || 'description'" size="1.35rem" />
        </div>
        <div class="hero-main">
          <div class="hero-title">{{ valueOf(config.titleField) || '-' }}</div>
          <div class="hero-sub">{{ valueOf(config.subtitleField) || config.subtitle || '' }}</div>
        </div>
        <Tag v-if="statusText" :type="statusType">{{ statusText }}</Tag>
      </div>

      <CellGroup inset :title="config.groupTitle || '基础信息'">
        <Cell
          v-for="field in config.fields"
          :key="field.label"
          :title="field.label"
          :value="formatValue(field)"
        />
      </CellGroup>

      <CellGroup v-if="config.extraFields?.length" inset title="补充信息">
        <Cell
          v-for="field in config.extraFields"
          :key="field.label"
          :title="field.label"
          :label="formatValue(field)"
        />
      </CellGroup>
    </div>

    <Empty v-else :description="loadError ? '加载失败，请重试' : '记录不存在或已被删除'">
      <Button v-if="loadError" type="primary" @click="fetchRecord">重试加载</Button>
    </Empty>
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Empty, Loading, NavBar, Tag, showToast } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { baseDataApi, qualityApi, systemApi } from '@/api'
  import { extractApiData, extractApiPaginated } from '@/utils/apiHelper'
  import { flattenTree } from '@/utils/treeData'

  const route = useRoute()
  const router = useRouter()
  const loading = ref(true)
  const record = ref(null)
  const loadError = ref(false)
  let requestId = 0
  let disposed = false
  onBeforeUnmount(() => { disposed = true; requestId++ })

  const statusMap = {
    1: '启用',
    0: '停用',
    active: '启用',
    inactive: '停用',
    normal: '正常',
    void: '已作废',
    enabled: '启用',
    disabled: '停用'
  }
  const bomStatusMap = {
    1: '已审核',
    0: '草稿',
    2: '历史版本',
    draft: '草稿',
    approved: '已审核',
    disabled: '已停用'
  }
  const inspectionTypeMap = { IQC: '来料检验', IPQC: '过程检验', FQC: '成品检验' }
  const permissionTypeMap = { menu: '菜单', button: '按钮', api: 'API', permission: '权限' }

  const resourceConfigs = {
    baseCategory: {
      title: '分类详情',
      icon: 'label-o',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => baseDataApi.getCategory(id),
      fields: [
        { label: '分类编码', field: 'code' },
        { label: '分类名称', field: 'name' },
        { label: '上级分类', field: 'parentName' },
        { label: '状态', field: 'status', map: statusMap },
        { label: '说明', field: 'remark' }
      ]
    },
    baseUnit: {
      title: '单位详情',
      icon: 'orders-o',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => baseDataApi.getUnit(id),
      fields: [
        { label: '单位名称', field: 'name' },
        { label: '单位编码', field: 'code' },
        { label: '状态', field: 'status', map: statusMap },
        { label: '说明', field: 'remark' }
      ]
    },
    baseLocation: {
      title: '库位详情',
      icon: 'location',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => baseDataApi.getLocation(id),
      fields: [
        { label: '库位编码', field: 'code' },
        { label: '库位名称', field: 'name' },
        { label: '所属仓库', field: 'warehouseName' },
        { label: '库位类型', field: 'type' },
        { label: '状态', field: 'status', map: statusMap },
        { label: '说明', field: 'remark' }
      ]
    },
    baseBom: {
      title: 'BOM详情',
      icon: 'cog',
      titleField: (r) => r.productName || r.product_name || 'BOM详情',
      subtitleField: (r) => r.productCode || r.product_code || '',
      get: (id) => baseDataApi.getBom(id),
      fields: [
        { label: '产品编码', field: (r) => r.productCode || r.product_code || '—' },
        { label: '产品名称', field: (r) => r.productName || r.product_name || '—' },
        { label: '规格型号', field: (r) => r.productSpecs || r.product_specs || '—' },
        { label: '版本', field: 'version' },
        {
          label: '组件数',
          field: (r) => `${r.details?.length ?? r.componentCount ?? r.component_count ?? 0} 项`
        },
        { label: '状态', field: 'status', map: bomStatusMap },
        { label: '创建人', field: (r) => r.createdBy || r.created_by || '—' },
        { label: '创建时间', field: 'createdAt', type: 'datetime' },
        { label: '备注', field: (r) => r.remark || '—' }
      ],
      extraFields: [{ label: '组件明细', field: 'details', type: 'list' }]
    },
    baseProcessTemplate: {
      title: '工序模板详情',
      icon: 'cog',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => baseDataApi.getProcessTemplate(id),
      fields: [
        { label: '模板编码', field: 'code' },
        { label: '模板名称', field: 'name' },
        { label: '适用产品', field: 'productName' },
        { label: '工序数', field: record => record.details?.length ?? 0 },
        { label: '状态', field: 'status', map: statusMap },
        { label: '说明', field: 'description' }
      ],
      extraFields: [{ label: '工序明细', field: 'details', type: 'list' }]
    },
    qualityTemplate: {
      title: '检验模板详情',
      icon: 'description',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => qualityApi.getInspectionTemplate(id),
      fields: [
        { label: '模板编码', field: 'code' },
        { label: '模板名称', field: 'name' },
        { label: '检验类型', field: 'inspectionType', map: inspectionTypeMap },
        { label: '项目数', field: 'itemCount' },
        { label: '状态', field: 'status', map: statusMap },
        { label: '更新时间', field: 'updatedAt', type: 'datetime' }
      ],
      extraFields: [{ label: '检验项目', field: 'items', type: 'list' }]
    },
    systemDepartment: {
      title: '部门详情',
      icon: 'cluster-o',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => systemApi.getDepartment(id),
      fields: [
        { label: '部门编码', field: 'code' },
        { label: '部门名称', field: 'name' },
        { label: '上级部门', field: 'parentName' },
        { label: '负责人', field: 'managerName' },
        { label: '人数', field: 'userCount' },
        { label: '状态', field: 'status', map: statusMap }
      ]
    },
    systemRole: {
      title: '角色详情',
      icon: 'shield-o',
      titleField: 'name',
      subtitleField: 'code',
      get: (id) => systemApi.getRole(id),
      list: (params) => systemApi.getRoles(params),
      fields: [
        { label: '角色编码', field: 'code' },
        { label: '角色名称', field: 'name' },
        { label: '用户数', field: 'userCount' },
        { label: '状态', field: 'status', map: statusMap },
        { label: '说明', field: 'description' }
      ]
    },
    systemPermission: {
      title: '权限详情',
      icon: 'lock',
      titleField: 'name',
      subtitleField: 'code',
      list: (params) => systemApi.getPermissions(params),
      fields: [
        { label: '权限编码', field: 'code' },
        { label: '权限名称', field: 'name' },
        { label: '类型', field: 'type', map: permissionTypeMap },
        { label: '归属模块', field: 'module' },
        { label: '说明', field: 'description' }
      ]
    },
    systemLog: {
      title: '日志详情',
      icon: 'notes-o',
      titleField: 'action',
      subtitleField: 'username',
      list: (params) => systemApi.getLogs(params),
      fields: [
        { label: '操作用户', field: 'username' },
        { label: '操作动作', field: 'action' },
        { label: '操作类型', field: 'type' },
        { label: '操作模块', field: 'module' },
        { label: 'IP地址', field: 'ipAddress' },
        { label: '操作时间', field: 'createdAt', type: 'datetime' }
      ],
      extraFields: [{ label: '详细内容', field: 'description' }]
    }
  }

  const config = computed(() => resourceConfigs[route.meta.resource] || resourceConfigs.baseCategory)

  const valueOf = (field) => {
    if (!field || !record.value) return ''
    if (typeof field === 'function') return field(record.value)
    return record.value[field]
  }

  const statusText = computed(() => {
    const statusField = config.value.fields.find((field) => field.field === 'status')
    return statusField ? formatValue(statusField) : ''
  })

  const statusType = computed(() => {
    const status = record.value?.status
    if (['active', 'normal', 'approved', 'enabled', 1, '1'].includes(status)) return 'success'
    if (['inactive', 'disabled', 'void', 0, '0'].includes(status)) return 'default'
    return 'primary'
  })

  const formatValue = (field) => {
    const value = typeof field.field === 'function' ? field.field(record.value) : record.value?.[field.field]
    if (field.map) return field.map[value] || value || '-'
    if (field.type === 'date' && value) return String(value).slice(0, 10)
    if (field.type === 'datetime' && value) return new Date(value).toLocaleString('zh-CN')
    if (field.type === 'list') return formatList(value)
    return value === undefined || value === null || value === '' ? '-' : String(value)
  }

  const formatList = (value) => {
    if (!Array.isArray(value) || value.length === 0) return '-'
    return value
      .map((item, index) => item.itemName || item.processName || item.materialName || item.name || `明细${index + 1}`)
      .join('、')
  }

  const findRecordFromList = async (id, currentConfig, request) => {
    const MAX_LOOKUP_PAGES = 10
    const seen = new Set()
    for (let page = 1; page <= MAX_LOOKUP_PAGES; page++) {
      const response = await currentConfig.list({ page, pageSize: 100, limit: 100 })
      if (disposed || request !== requestId) return null
      const parsed = extractApiPaginated(response, { totalFallback: -1 })
      const rows = flattenTree(parsed.list)
      const result = rows.find(item => String(item.id ?? item.code) === String(id))
      if (result) return result
      const additions = rows.filter(item => !seen.has(item.id ?? item.code))
      rows.forEach(item => seen.add(item.id ?? item.code))
      if (!parsed.list.length || !additions.length || (parsed.total >= 0 && seen.size >= parsed.total)) return null
    }
  }

  const fetchRecord = async () => {
    const request = ++requestId
    const currentConfig = config.value
    const id = route.params.id
    loading.value = true
    loadError.value = false
    record.value = null
    try {
      let result = null
      if (currentConfig.get) result = extractApiData(await currentConfig.get(id), null)
      else if (currentConfig.list) result = await findRecordFromList(id, currentConfig, request)
      if (disposed || request !== requestId) return
      record.value = result
    } catch {
      if (disposed || request !== requestId) return
      loadError.value = true
      showToast('加载详情失败')
    } finally {
      if (request === requestId) loading.value = false
    }
  }

  watch(() => [route.meta.resource, route.params.id], fetchRecord, { immediate: true })
</script>

<style lang="scss" scoped>
  .record-page {
    min-height: 100%;
    background: var(--bg-primary);
  }

  .content {
    padding: 12px 0 24px;
  }

  .hero {
    margin: 0 12px 12px;
    padding: 16px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--surface-border);
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .hero-icon {
    width: 42px;
    height: 42px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: color-mix(in srgb, var(--ds-blue) 10%, transparent);
    color: var(--color-primary-text);
  }

  .hero-main {
    flex: 1;
    min-width: 0;
  }

  .hero-title {
    font-size: 1rem;
    font-weight: 800;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hero-sub {
    margin-top: 3px;
    font-size: 0.75rem;
    color: var(--text-tertiary);
  }

  .state {
    padding-top: 35vh;
  }
</style>
