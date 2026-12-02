<template>
  <EquipmentRecordPage
    title="设备状态台账"
    api-method="getEquipmentList"
    :columns="columns"
    :status-options="statusOptions"
    :status-labels="statusLabels"
  />
</template>

<script setup>
import { computed } from 'vue'
import EquipmentRecordPage from './components/EquipmentRecordPage.vue'
import { EQUIPMENT_STATUS, toStatusOptions } from '@/constants/systemConstants'

const columns = [
  { prop: 'code', label: '设备编号', minWidth: 130 },
  { prop: 'name', label: '设备名称', minWidth: 160 },
  { prop: 'model', label: '型号', minWidth: 130 },
  { prop: 'location', label: '位置', minWidth: 140 },
  { prop: 'responsiblePerson', label: '负责人', minWidth: 120 },
  { prop: 'status', label: '状态', type: 'status', minWidth: 110 },
  { prop: 'inspectionDate', label: '最近点检', type: 'date', minWidth: 120 },
  { prop: 'nextInspectionDate', label: '下次点检', type: 'date', minWidth: 120 }
]

const statusOptions = computed(() => toStatusOptions(EQUIPMENT_STATUS))
const statusLabels = EQUIPMENT_STATUS
</script>
