/**
 * 设备管理 API 模块
 */
import api from '../client'

export const equipmentApi = {
  getList(params) {
    return api.get('/equipment/list', { params })
  },
  getEquipments(params) {
    return api.get('/equipment/list', { params })
  },
  getEquipmentList(params) {
    return api.get('/equipment/list', { params })
  },
  getTypes(params) {
    return api.get('/equipment/types', { params })
  },
  createType(data) {
    return api.post('/equipment/types', data)
  },
  createEquipment(data) {
    return api.post('/equipment', data)
  },
  updateEquipment(id, data) {
    return api.put(`/equipment/${id}`, data)
  },
  getStats() {
    return api.get('/equipment/stats')
  },
  getStatistics() {
    return api.get('/equipment/stats')
  },
  getEquipmentStats() {
    return api.get('/equipment/stats')
  },
  getMaintenanceRecords(params) {
    return api.get('/equipment/maintenance', { params })
  },
  getMaintenances(params) {
    return api.get('/equipment/maintenance', { params })
  },
  getFailureRecords(params) {
    return api.get('/equipment/failures', { params })
  },
  getFailures(params) {
    return api.get('/equipment/failures', { params })
  },
  updateMaintenance(id, data) {
    return api.put(`/equipment/maintenance/${id}`, data)
  },
  updateFailure(id, data) {
    return api.put(`/equipment/failures/${id}`, data)
  },
  getInspectionRecords(params) {
    return api.get('/equipment/inspections', { params })
  },
  getInspections(params) {
    return api.get('/equipment/inspections', { params })
  },
  getById(id) {
    return api.get(`/equipment/${id}`)
  },
  getEquipment(id) {
    return api.get(`/equipment/${id}`)
  },
  getEquipmentById(id) {
    return api.get(`/equipment/${id}`)
  },
  addInspection(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/inspection`, data)
  },
  createInspection(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/inspection`, data)
  },
  addFailure(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/failure`, data)
  },
  createFailure(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/failure`, data)
  },
  addMaintenance(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/maintenance`, data)
  },
  createMaintenance(equipmentId, data) {
    return api.post(`/equipment/${equipmentId}/maintenance`, data)
  }
}
