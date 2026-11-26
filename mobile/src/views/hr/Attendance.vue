<!--
/**
 * Attendance.vue
 * @description 考勤记录
 */
-->
<template>
  <UniversalListPage :config="pageConfig" :api-function="loadAttendance" />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import dayjs from 'dayjs'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { hrApi } from '@/api'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '考勤记录',
    searchPlaceholder: '搜索员工、工号或部门',
  showDataYear: false,

    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待确认', value: 'pending' },
      { label: '已确认', value: 'confirmed' }
    ],

    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'period',
      icon: 'calendar-o',
      status: 'status',

      details: [
        { label: '部门', field: 'departmentName' },
        { label: '应出勤', field: 'daysInMonth', suffix: '天' },
        { label: '请假/缺勤', field: 'leaveDays', suffix: '天' },
        { label: '加班', field: 'overtimeHours', suffix: '小时' }
      ],

      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            pending: { text: '待确认', color: 'warning' },
            draft: { text: '草稿', color: 'warning' },
            confirmed: { text: '已确认', color: 'success' },
            normal: { text: '正常', color: 'success' }
          }
        }
      ]
    },

    headerActions: [
      { icon: 'passed', label: '月度考勤调整', action: 'create', permission: 'hr:attendance:update', handler: () => router.push('/hr/attendance/manual') }
    ]
  }))

  const loadAttendance = async (params = {}) => {
    return hrApi.getAttendance({ period: dayjs().format('YYYY-MM'), page: params.page, pageSize: params.pageSize,
      keyword: params.search, status: params.status === 'all' ? undefined : params.status })
  }
</script>
