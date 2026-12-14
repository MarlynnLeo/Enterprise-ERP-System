/**
 * 生产管理 API 模块
 */
import api from '../client'
import { buildResourceUrl } from '@/config/app'

function postWithIdempotency(path, data, idempotencyKey, options) {
  let payload = data
  let resolvedKey = idempotencyKey
  if (
    resolvedKey === undefined &&
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    'idempotencyKey' in data
  ) {
    const { idempotencyKey: inlineKey, ...rest } = data
    payload = rest
    resolvedKey = inlineKey
  }
  if (resolvedKey === undefined) {
    return options === undefined ? api.post(path, payload) : api.post(path, payload, options)
  }
  if (typeof resolvedKey !== 'string' || !resolvedKey.trim()) {
    throw new Error('请提供有效的创建请求标识')
  }
  return api.post(path, payload, {
    ...options,
    idempotent: true,
    headers: { ...options?.headers, 'Idempotency-Key': resolvedKey }
  })
}

export const productionApi = {
  // 仪表盘数据
  getDashboardStatistics() {
    return api.get('/production/dashboard/statistics')
  },

  getDashboardTrends() {
    return api.get('/production/dashboard/trends')
  },

  getPendingTasks() {
    return api.get('/production/dashboard/pending-tasks')
  },

  getProductionReportDetail(params) {
    return api.get('/production/reports/detail', { params })
  },

  // 生产计划
  getProductionPlans(params) {
    return api.get('/production/plans', { params })
  },

  getProductionPlan(id) {
    return api.get(`/production/plans/${id}`)
  },

  createProductionPlan(data, idempotencyKey, options) {
    return postWithIdempotency('/production/plans', data, idempotencyKey, options)
  },

  updateProductionPlan(id, data) {
    return api.put(`/production/plans/${id}`, data)
  },

  updateProductionPlanStatus(id, status) {
    return api.put(`/production/plans/${id}/status`, { status })
  },

  deleteProductionPlan(id) {
    return api.delete(`/production/plans/${id}`)
  },

  // 获取计划物料需求
  getPlanMaterials(planId) {
    return api.get(`/production/plans/${planId}/materials`)
  },

  // 生产任务
  getProductionTasks(params) {
    return api.get('/production/tasks', { params })
  },

  getTasks(params) {
    return this.getProductionTasks(params)
  },

  getProductionTask(id) {
    return api.get(`/production/tasks/${id}`)
  },

  createProductionTask(data, idempotencyKey, options) {
    return postWithIdempotency('/production/tasks', data, idempotencyKey, options)
  },

  createMaterialRequest(taskId, data, idempotencyKey, options = {}) {
    const id = Number(taskId)
    if (!Number.isSafeInteger(id) || id <= 0 || typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      throw new Error('生产任务或申请重试标识无效，请重新核对')
    }
    return api.post(`/production/tasks/${id}/material-requests`, data, {
      ...options,
      idempotent: true,
      headers: { ...options.headers, 'Idempotency-Key': idempotencyKey }
    })
  },

  updateProductionTask(id, data) {
    return api.put(`/production/tasks/${id}`, data)
  },

  updateProductionTaskStatus(id, status) {
    return api.put(`/production/tasks/${id}/status`, { status })
  },

  batchSchedule(data) {
    return api.post('/production/scheduling/batch', data)
  },

  startProductionTask(id) {
    return this.updateProductionTaskStatus(id, 'in_progress')
  },

  updateProductionTaskProgress(id, progress) {
    return api.post(`/production/tasks/${id}/progress`, progress)
  },

  reportProductionProgress(data) {
    // HTTP camelCase；兼容历史 snake 入参
    const {
      taskId,
      task_id: taskIdSnake,
      processId,
      process_id: processIdSnake,
      processName,
      completedQuantity,
      completed_quantity: completedQuantitySnake,
      defectiveQuantity,
      defective_quantity: defectiveQuantitySnake,
      unqualifiedQuantity,
      quantity,
      remarks,
      remark,
      expectedReportedQuantity,
    } = data || {}
    const id = Number(taskId ?? taskIdSnake)
    const completed = Number(completedQuantity ?? completedQuantitySnake ?? quantity)
    const selectedProcess = processId ?? processIdSnake
    const process = selectedProcess == null || selectedProcess === '' ? null : Number(selectedProcess)
    if (process !== null && (!Number.isSafeInteger(process) || process <= 0)) {
      throw new Error('请选择有效的生产工序')
    }
    const defective = Number(defectiveQuantity ?? defectiveQuantitySnake ?? unqualifiedQuantity ?? 0)
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('请选择有效的生产任务')
    }
    if (!Number.isFinite(completed) || completed <= 0) {
      throw new Error('完成数量必须是大于0的有效数字')
    }
    if (!Number.isFinite(defective) || defective < 0 || defective > completed) {
      throw new Error('不良数量必须在0与完成数量之间')
    }
    if (!['number', 'string'].includes(typeof expectedReportedQuantity) || String(expectedReportedQuantity).trim() === '' || !Number.isFinite(Number(expectedReportedQuantity)) || Number(expectedReportedQuantity) < 0) {
      throw new Error('请先重新读取当前已报工数量后再提交')
    }
    return api.post('/production/reports', {
      taskId: id,
      expectedReportedQuantity: Number(expectedReportedQuantity),
      ...(process === null ? {} : { processId: process, processName: processName || '' }),
      completedQuantity: completed,
      qualifiedQuantity: completed - defective,
      defectiveQuantity: defective,
      unqualifiedQuantity: defective,
      remarks: remarks ?? remark ?? '',
    })
  },

  generateTaskCode() {
    return api.get('/production/tasks/generate-code')
  },

  getTaskReportStats(taskId, params) {
    return api.get(`/production/reports/task/${taskId}/stats`, { params })
  },

  getTaskReportProcesses(taskId) {
    return api.get(`/production/reports/task/${taskId}/processes`)
  },

  // 获取生产过程
  getProcesses(params) {
    return api.get('/production/processes', { params })
  },

  updateProcess(id, data) {
    return api.put(`/production/processes/${id}`, data)
  },

  // 物料需求计算
  calculateMaterials(data) {
    return api.post('/production/calculate-materials', data)
  },

  // 获取产品BOM
  getProductBom(productId) {
    return api.get(`/production/product-bom/${productId}`)
  },

  // 获取今日最大序号
  getTodayMaxSequence() {
    return api.get('/production/today-sequence')
  },

  // 删除生产任务（仅pending状态）
  deleteProductionTask(id) {
    return api.delete(`/production/tasks/${id}`)
  },

  // 取消生产计划
  cancelProductionPlan(id) {
    return api.put(`/production/plans/${id}/status`, { status: 'cancelled' })
  },

  // 扫码防错
  scanVerify(data) {
    return api.post('/production/assist/scan-verify', data)
  },

  // 异常上报
  getAnomalyTaskOptions(params) {
    return api.get('/production/anomaly-reports/task-options', { params })
  },
  uploadAnomalyImage(data) {
    return api.post('/production/anomaly-reports/images', data, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  downloadAnomalyImage(path) {
    const url = buildResourceUrl(path)
    if (!url) return Promise.reject(new Error('图片地址不可用'))
    return api.get(url, { baseURL: '', responseType: 'blob' })
  },
  createAnomaly(data, idempotencyKey, options) {
    return postWithIdempotency('/production/anomaly-reports', data, idempotencyKey, options)
  },
  getAnomalies(params) {
    return api.get('/production/anomaly-reports', { params })
  },
  getAnomalyById(id) {
    return api.get(`/production/anomaly-reports/${id}`)
  },
  getAnomalyStats() {
    return api.get('/production/anomaly-reports/stats')
  },
  assignAnomaly(id, data) {
    return api.patch(`/production/anomaly-reports/${id}/assign`, data)
  },
  resolveAnomaly(id, data) {
    return api.patch(`/production/anomaly-reports/${id}/resolve`, data)
  },
  closeAnomaly(id) {
    return api.patch(`/production/anomaly-reports/${id}/close`)
  },

  // ==================== 装配执行 ====================
  // 生成工序步骤
  generateAssemblySteps(taskId) {
    return api.post(`/production/assembly/tasks/${taskId}/generate-steps`)
  },
  // 获取任务的装配步骤
  getAssemblySteps(taskId) {
    return api.get(`/production/assembly/tasks/${taskId}/steps`)
  },
  // 开始工序
  startStep(stepId, data) {
    return api.post(`/production/assembly/steps/${stepId}/start`, data)
  },
  // 完成工序
  completeStep(stepId, data) {
    return api.post(`/production/assembly/steps/${stepId}/complete`, data)
  },
  // 获取步骤详情 (含 SOP)
  getStepDetail(stepId) {
    return api.get(`/production/assembly/steps/${stepId}`)
  },
  // 装配看板
  getAssemblyBoard() {
    return api.get('/production/assembly/board')
  }
}
