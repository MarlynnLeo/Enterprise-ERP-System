import { api } from '@/services/axiosInstance'

export const hrApi = {
  // --------- Employees ---------
  getEmployees(params) {
    return api.get('/hr/employees', { params })
  },
  createEmployee(data) {
    return api.post('/hr/employees', data)
  },
  updateEmployee(id, data) {
    return api.put(`/hr/employees/${id}`, data)
  },
  deleteEmployee(id) {
    return api.delete(`/hr/employees/${id}`)
  },
  syncDingtalk() {
    return api.post('/hr/employees/sync/dingtalk')
  },

  // --------- Attendance ---------
  getAttendance(periodOrParams, params = {}) {
    if (periodOrParams && typeof periodOrParams === 'object') {
      return api.get('/hr/attendance', { params: periodOrParams })
    }
    return api.get('/hr/attendance', { params: { ...params, period: periodOrParams } })
  },
  batchSaveAttendance(period, records) {
    return api.post('/hr/attendance/batch', { period, records })
  },
  syncAttendanceDingtalk(period) {
    return api.post('/hr/attendance/sync/dingtalk', { period })
  },
  importAttendanceExcel(formData) {
    return api.post('/hr/attendance/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  },
  getAttendanceRules() {
    return api.get('/hr/attendance/rules')
  },
  updateAttendanceRule(id, data) {
    return api.put(`/hr/attendance/rules/${id}`, data)
  },
  updateAttendanceRules(rules) {
    return api.put('/hr/attendance/rules', { rules })
  },

  // --------- Salary ---------
  getSalaryRecords(periodOrParams) {
    const params =
      periodOrParams && typeof periodOrParams === 'object'
        ? periodOrParams
        : { period: periodOrParams }
    return api.get('/hr/salary', { params })
  },
  getSalary(periodOrParams) {
    return this.getSalaryRecords(periodOrParams)
  },
  calculateSalary(period) {
    return api.post('/hr/salary/calculate', { period })
  },
  confirmSalary(id) {
    return api.put(`/hr/salary/${id}/confirm`)
  },
  batchConfirmSalary(period) {
    return api.post('/hr/salary/batch-confirm', { period })
  },
  paySalary(id, data = {}) {
    return api.put(`/hr/salary/${id}/pay`, data)
  },
  batchPaySalary(period, data = {}) {
    return api.post('/hr/salary/batch-pay', { period, ...data })
  },
  exportSalary(period) {
    return api.get('/hr/salary/export', { params: { period }, responseType: 'blob' })
  }
}
