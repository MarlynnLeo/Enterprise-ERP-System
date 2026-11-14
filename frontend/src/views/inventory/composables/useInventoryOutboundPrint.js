import { ref, computed } from 'vue'
import { formatQuantityNumber } from '@/utils/helpers/quantity'
import { ElMessage } from 'element-plus/es/components/message/index'
import { inventoryApi } from '@/api'
import printService from '@/services/printService'
import { parseResponseData } from '@/utils/responseParser'
import { formatDate } from '@/utils/helpers/dateUtils'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { getStatusText, getOutboundTypeText, _buildExpandedItems } from './outboundHelpers'

export function useInventoryOutboundPrint({
  authStore,
  currentOutbound,
  printDialogVisible,
  printLoading,
  selectedOutbounds,
  callbacks,
}) {
  const printContent = ref(null)
  
  const printData = ref({})
  
  const handlePrint = async (row) => {
        if (printLoading.value || !authStore.hasPermission('inventory:outbound:view')) return
        printLoading.value = true
        try {
          const res = await inventoryApi.getOutbound(row.id)
  
          // 后端使用 ResponseHandler.success 返回，统一由 parser 解包
          printData.value = parseResponseData(res)
  
          printDialogVisible.value = true
        } catch (error) {
          console.error('获取出库单详情失败:', error)
          ElMessage.error('获取出库单详情失败')
        } finally {
          printLoading.value = false
        }
      }
  
  const outboundPrintTemplate = (outbound) =>
        outbound.productionTaskId || ['bom_issue', 'batch_issue', 'production', 'production_outbound'].includes(outbound.outboundType)
          ? 'production_outbound' : 'outbound'
  
  const buildOutboundPrintData = (outbound) => ({
        outboundNo: outbound.outboundNo || '',
        documentNo: outbound.outboundNo || '',
        outboundDate: formatDate(outbound.outboundDate),
        date: formatDate(outbound.outboundDate),
        outboundTypeText: getOutboundTypeText(outbound),
        locationName: outbound.locationName || '',
        operator: outbound.operatorName || outbound.operator || '',
        productionPlanCode: outbound.productionTaskCode || outbound.productionPlanCode || '',
        status: getStatusText(outbound.status),
        remarks: outbound.remarks || '无',
        remark: outbound.remarks || '无',
        printTime: new Date().toLocaleString(),
        items: (outbound.items || []).map((item, index) => ({
          index: index + 1,
          materialCode: item.materialCode || '',
          materialName: item.materialName || '',
          specification: item.specification || '',
          unitName: item.unitName || item.unit || '',
          plannedQuantity: formatQuantityNumber(item.plannedQuantity ?? item.quantity),
          actualQuantity: formatQuantityNumber(item.actualQuantity ?? item.quantity),
          shortageQuantity: formatQuantityNumber(item.shortageQuantity),
          quantity: formatQuantityNumber(item.actualQuantity ?? item.quantity),
          locationName: item.locationName || ''
        }))
      })
  
  const printOutboundDocument = async (outbound) => {
        if (printLoading.value || !outbound?.outboundNo || !authStore.hasPermission('inventory:outbound:view')) return
        printLoading.value = true
        try {
          const htmlContent = await printService.generateByDefaultTemplate(
            'inventory',
            outboundPrintTemplate(outbound),
            buildOutboundPrintData(outbound)
          )
          await printService.previewDocument(htmlContent)
        } catch (error) {
          console.error('打印出库单失败:', error)
          ElMessage.error(getApiErrorMessage(error, '打印出库单失败'))
        } finally {
          printLoading.value = false
        }
      }
  
  const printOutbound = () => printOutboundDocument(printData.value)
  
  const handlePrintDetail = () => {
        if (!callbacks.isDetailBusy()) return printOutboundDocument(currentOutbound)
      }
  
  const printExpandedTableData = computed(() =>
        _buildExpandedItems(printData.value?.items)
      )
  
  const handleBatchPrint = async () => {
        if (selectedOutbounds.value.length === 0) {
          ElMessage.warning('请先选择要打印的出库单')
          return
        }
  
        try {
          ElMessage.info('正在准备打印...')
  
          // 收集所有出库单的详情
          const outboundDetails = []
          for (const outbound of selectedOutbounds.value) {
            const res = await inventoryApi.getOutbound(outbound.id)
            outboundDetails.push(parseResponseData(res, {}))
          }
  
          // 合并物料
          const materialMap = new Map()
          const outboundNos = []
  
          for (const detail of outboundDetails) {
            outboundNos.push(detail.outboundNo)
  
            if (detail.items && detail.items.length > 0) {
              for (const item of detail.items) {
                const key = `${item.materialCode}_${item.materialName}_${item.specification}_${item.unitName}`
  
                if (materialMap.has(key)) {
                  // 物料已存在，累加数量
                  const existing = materialMap.get(key)
                  existing.quantity = parseFloat(existing.quantity) + parseFloat(item.quantity || 0)
                } else {
                  // 保留真实明细供打印数据构造器读取。
                  materialMap.set(key, {
                    materialCode: item.materialCode,
                    materialName: item.materialName,
                    specification: item.specification,
                    unitName: item.unitName,
                    quantity: parseFloat(item.quantity || 0)
                  })
                }
              }
            }
          }
  
          // 转换为数组
          const mergedItems = Array.from(materialMap.values())
  
          // 创建合并后的出库单数据（纯 camel）
          const mergedOutbound = {
            outboundType: outboundDetails.every(detail => outboundPrintTemplate(detail) === 'production_outbound') ? 'production_outbound' : 'outbound',
            outboundNo: outboundNos.join(', '),
            outboundDate: outboundDetails[0].outboundDate,
            operatorName: outboundDetails[0].operatorName || outboundDetails[0].operator,
            remarks: `批量打印 (${selectedOutbounds.value.length}个出库单)`,
            items: mergedItems
          }
  
          const htmlContent = await printService.generateByDefaultTemplate(
            'inventory',
            outboundPrintTemplate(mergedOutbound),
            buildOutboundPrintData(mergedOutbound)
          )
  
          // 打开打印窗口
          printService.previewDocument(htmlContent)
  
          ElMessage.success('打印准备完成')
        } catch (error) {
          console.error('批量打印失败:', error)
          ElMessage.error('批量打印失败')
        }
      }

  return {
    printContent,
    printData,
    handlePrint,
    outboundPrintTemplate,
    buildOutboundPrintData,
    printOutboundDocument,
    printOutbound,
    handlePrintDetail,
    printExpandedTableData,
    handleBatchPrint,
  }
}
