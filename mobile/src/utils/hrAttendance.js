import { getBusinessDate } from '@/utils/format'
import { extractApiList } from '@/utils/apiHelper'

export const getCurrentPeriod = () => getBusinessDate().slice(0, 7)

export const getPeriodFromDate = (date) => (date || getBusinessDate()).slice(0, 7)

export const getAttendanceList = extractApiList

export const findEmployeeAttendance = async (hrApi, employeeId, period) => {
  const response = await hrApi.getAttendance({ period, employeeId, page: 1, pageSize: 1 })
  return getAttendanceList(response).find((item) => String(item.employeeId) === String(employeeId)) || null
}

export const buildAttendanceRecord = (employeeId, existing, patch = {}) => ({
  employeeId,
  daysInMonth: Number(patch.daysInMonth ?? existing?.daysInMonth ?? 21.75),
  leaveDays: Number(patch.leaveDays ?? existing?.leaveDays ?? 0),
  vacationDays: Number(patch.vacationDays ?? existing?.vacationDays ?? 0),
  overtimeHours: Number(patch.overtimeHours ?? existing?.overtimeHours ?? 0),
  fullAttendance: [true, 1].includes(patch.fullAttendance ?? existing?.fullAttendance ?? false),
  remark: patch.remark ?? existing?.remark ?? ''
})
