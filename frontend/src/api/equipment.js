import { api } from '../services/axiosInstance'

export const equipmentApi = {
  getList: (params) => api.get('/equipment/list', { params }),
  getEquipments: (params) => api.get('/equipment/list', { params }),
  getEquipmentList: (params) => api.get('/equipment/list', { params }),
  getById: (id) => api.get(`/equipment/${id}`),
  getEquipment: (id) => api.get(`/equipment/${id}`),
  getEquipmentById: (id) => api.get(`/equipment/${id}`),
  createEquipment: (data) => api.post('/equipment', data),
  updateEquipment: (id, data) => api.put(`/equipment/${id}`, data),
  deleteEquipment: (id) => api.delete(`/equipment/${id}`),
  importEquipment: (data) =>
    api.post('/equipment/import', Array.isArray(data) ? { equipments: data } : data),

  getMaintenances: (params) => api.get('/equipment/maintenance', { params }),
  getMaintenanceRecords: (params) => api.get('/equipment/maintenance', { params }),
  createMaintenance: (equipmentId, data) => api.post(`/equipment/${equipmentId}/maintenance`, data),
  addMaintenance: (equipmentId, data) => api.post(`/equipment/${equipmentId}/maintenance`, data),
  updateMaintenance: (id, data) => api.put(`/equipment/maintenance/${id}`, data),

  getFailures: (params) => api.get('/equipment/failures', { params }),
  getFailureRecords: (params) => api.get('/equipment/failures', { params }),
  createFailure: (equipmentId, data) => api.post(`/equipment/${equipmentId}/failure`, data),
  addFailure: (equipmentId, data) => api.post(`/equipment/${equipmentId}/failure`, data),
  updateFailure: (id, data) => api.put(`/equipment/failures/${id}`, data),

  getInspections: (params) => api.get('/equipment/inspections', { params }),
  getInspectionRecords: (params) => api.get('/equipment/inspections', { params }),
  createInspection: (equipmentId, data) => api.post(`/equipment/${equipmentId}/inspection`, data),
  addInspection: (equipmentId, data) => api.post(`/equipment/${equipmentId}/inspection`, data),

  updateStatus: (id, status) => api.put(`/equipment/${id}/status`, { status }),

  getStats: () => api.get('/equipment/stats'),
  getStatistics: () => api.get('/equipment/stats'),
  getEquipmentStats: () => api.get('/equipment/stats')
}
