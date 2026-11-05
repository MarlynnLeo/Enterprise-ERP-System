// Labels emitted by useTodos; both dashboard layouts share the same semantics.
const priorityClasses = {
  '高优先级': 'badge-danger',
  '中优先级': 'badge-warning',
  '低优先级': 'badge-info'
}
const statusClasses = {
  '待处理': 'is-warning',
  '即将到期': 'is-warning',
  '已逾期': 'is-danger',
  '已完成': 'status-completed'
}

export const getTodoPriorityClass = type => priorityClasses[type] || 'badge-default'
export const getTodoStatusClass = status => statusClasses[status] || 'is-info'
