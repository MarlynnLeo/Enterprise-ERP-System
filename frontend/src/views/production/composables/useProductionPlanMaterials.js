import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { formatLocalDate } from '@/utils/format'
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { productionApi, purchaseApi, baseDataApi } from '@/api'
import { bomApi } from '@/api/bom'
import { parseQuantity } from '@/utils/helpers/quantity'
import { SEARCH_CONFIG, searchMaterials, mapMaterialData } from '@/utils/searchConfig'
import { parseDataObject, parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { debounce } from '@/utils/commonHelpers'
import { BATCH_MATERIAL_QUERY_LIMIT, chunkArray, getSpecification, setSpecification, standardizeMaterialData, collectPurchaseStatusMaterialIds } from './productionPlanHelpers'

export function useProductionPlanMaterials({
  authStore,
  formData,
  modalVisible,
  modalLoading,
  planSaving,
  planFormSession,
  planDetailVisible,
  planAction,
  currentPlan,
  detailState,
  callbacks,
}) {
  const productOptions = ref([])

  const loadingProducts = ref(false)

  const materialList = ref([])

  const fetchActiveBom = async (productId) => {
    try {
      // 使用 bomApi 查询BOM（不过滤status，只按product_id查询）
      const response = await bomApi.getBoms({
        productId: productId,
        pageSize: 10
      });
      const bomList = parseListData(response, { enableLog: false });
      if (bomList.length > 0) {
        // 优先选择已审核的BOM，如果没有则选择第一个
        const activeBom = bomList.find(bom => bom.approvedBy) || bomList[0];
        return activeBom;
      }
      return null;
    } catch (error) {
      throw error;
    }
  };

  let currentSearchId = 0

  const searchProducts = async (query) => {
    const searchId = ++currentSearchId; // 记录当前请求ID
    loadingProducts.value = true
    try {
      if (!query || query.trim().length < SEARCH_CONFIG.MIN_SEARCH_LENGTH) {
        // 搜索词太短时，从API加载默认产品列表
        try {
          const defaultResults = await searchMaterials(baseDataApi, '', {
            pageSize: getThemeDefaultPageSize(10),
            category: 'product',
            includeAll: true
          })
          if (searchId === currentSearchId) {
            productOptions.value = mapMaterialData(defaultResults)
          }
        } catch {
          if (searchId === currentSearchId) {
            productOptions.value = []
          }
        }
        return
      }
      const searchTerm = query.trim()
      // 使用统一的搜索函数
      const searchResults = await searchMaterials(baseDataApi, searchTerm, {
        pageSize: SEARCH_CONFIG.REMOTE_SEARCH_PAGE_SIZE,
        category: 'product',
        includeAll: true
      })
      // 仅当当前请求ID未被更新请求覆盖时，才更新结果
      if (searchId === currentSearchId) {
        // 映射搜索结果
        const mappedResults = mapMaterialData(searchResults)
        productOptions.value = mappedResults
      }
    } catch (error) {
      console.error('搜索产品失败:', error)
      if (searchId === currentSearchId) {
        productOptions.value = []
      }
    } finally {
      if (searchId === currentSearchId) {
        loadingProducts.value = false
      }
    }
  }

  const debouncedSearchProducts = debounce(searchProducts, 300)

  const handleProductSelectFocus = () => {
    // 不再触发空搜索，避免大量无用数据并降低竞态可能
  }

  const handleSelectVisibleChange = () => {
    // 不再触发空搜索
  }

  const handlePasteSearch = (e) => {
    const pasteText = (e.clipboardData || window.clipboardData).getData('text')
    if (pasteText) {
      // 稍微延迟，以便与Element Plus内部事件协调
      setTimeout(() => {
        debouncedSearchProducts(pasteText)
      }, 50)
    }
  }

  const handleQuantityInput = (val) => {
    if (planSaving.value) return
    formData.value.quantity = val == null ? '' : String(val)
  }

  const calculateMaterials = async (ownerSession) => {
    if (planSaving.value) return
    if (!formData.value?.productId || !formData.value?.quantity) {
      ElMessage.warning('请先选择产品并输入数量')
      return
    }
    const _selectedProduct = productOptions.value.find(p => p.id === formData.value.productId)
    if (!formData.value.bomId) {
      ElMessage.warning('未找到有效的BOM，请确保产品已关联BOM')
      return
    }
    const session = ownerSession?.isCurrent ? ownerSession : planFormSession.begin()
    if (!session) return
    const form = formData.value
    const { productId, bomId, quantity } = form
    const isCurrent = () => session.isCurrent() && formData.value === form
      && form.productId === productId && form.bomId === bomId && form.quantity === quantity
    try {
      modalLoading.value = true

      // 1. 先获取BOM详情，包含规格信息
      const bomDetailResponse = await bomApi.getBom(bomId);
      if (!isCurrent()) return
      // 2. 计算物料需求（已包含智能分析）
      const response = await productionApi.calculateMaterials({
        productId,
        bomId,
        quantity
      })
      if (!isCurrent()) return

      if (Array.isArray(response.data)) {
        let materials = response.data;
        // 从BOM详情中提取物料规格信息
        const bomDetails = bomDetailResponse.data?.details || [];
        // 创建物料编码到规格的映射
        const bomMaterialSpecMap = {};
        if (bomDetails.length > 0) {
          bomDetails.forEach(detail => {
            if (detail.materialCode && detail.specification) {
              bomMaterialSpecMap[detail.materialCode] = detail.specification;
              }
          });
        }

        // 获取物料ID列表
        const materialIds = [...new Set(materials
          .filter(mat => mat.materialId || mat.id)
          .map(mat => mat.materialId || mat.id))];

        if (materialIds.length > 0) {
          try {
            // 批量获取物料信息以获取规格
            // 创建物料ID映射
            const materialsMap = {};
            const materialsData = [];
            for (const chunk of chunkArray(materialIds, BATCH_MATERIAL_QUERY_LIMIT)) {
              const materialsResponse = await baseDataApi.getMaterialsByIds(chunk);
              if (!isCurrent()) return
              materialsData.push(...parseListData(materialsResponse, { enableLog: false }));
            }
            // 构建映射
            materialsData.forEach(mat => {
              if (mat.id) {
                materialsMap[mat.id] = mat;
              }
            });

            // 更新物料的规格信息 - 优化版本
            for (const mat of materials) {
              const materialId = mat.materialId || mat.id;
              const materialCode = mat.code || mat.materialCode;

              // 1. 首先尝试从BOM详情中获取规格信息
              if (materialCode && bomMaterialSpecMap[materialCode]) {
                setSpecification(mat, bomMaterialSpecMap[materialCode]);
                continue;
              }

              // 2. 尝试从物料映射中获取规格
              if (materialId && materialsMap[materialId]) {
                const materialInfo = materialsMap[materialId];
                const specValue = getSpecification(materialInfo) || getSpecification(mat);
                if (specValue) {
                  setSpecification(mat, specValue);
                  continue;
                }
              }

              // 3. 使用已有的规格信息
              const existingSpec = getSpecification(mat);
              if (existingSpec) {
                setSpecification(mat, existingSpec);
                continue;
              }

              // 4. 设置为空字符串
              setSpecification(mat, '');
            }

            // 然后处理其他属性，保持智能分析的结果
            materials = materials.map(mat => {
              const materialId = mat.materialId || mat.id;
              const materialInfo = materialId && materialsMap[materialId] ? materialsMap[materialId] : null;
              return standardizeMaterialData(mat, materialInfo);
            });

            } catch (error) {
            console.error('获取物料规格信息失败:', error);
          }
        }

        if (isCurrent()) materialList.value = materials;
      } else {
        if (isCurrent()) materialList.value = []
      }
    } catch (error) {
      if (!isCurrent()) return
      console.error('计算物料需求失败:', error)
      ElMessage.error(`计算物料需求失败：${getApiErrorMessage(error, '请稍后重试')}`)
      materialList.value = []
    } finally {
      session.finish()
    }
  }

  const purchaseRequestStatus = ref({});

  const loadPurchaseRequestStatus = async (planId, plan) => {
    if (!planId || !authStore.hasPermission('purchase:requisitions:view')) return {};

    try {
      const materialIds = collectPurchaseStatusMaterialIds(plan);
      const response = await purchaseApi.getProductionPlanRequisitionStatus({
        planId,
        ...(materialIds.length > 0 ? { materialIds: materialIds.join(',') } : {})
      });
      return response.data || {};
    } catch (e) {
      console.error('加载采购申请状态失败:', e);
      return {};
    }
  };

  const materialSpecCache = ref({});

  const preloadMaterialSpecs = async () => {
    try {
      const response = await baseDataApi.getMaterials({ page: 1, pageSize: SEARCH_CONFIG.DEFAULT_PAGE_SIZE });
      // 拦截器已解包，response.data 就是业务数据
      const materialsData = response.data?.list || response.data || [];
      if (Array.isArray(materialsData)) {
        const materials = materialsData;

        materials.forEach(material => {
          if (material.id && (material.specs || material.specification)) {
            const specValue = getSpecification(material);
            if (specValue) {
              materialSpecCache.value[`id_${material.id}`] = specValue;
              if (material.code) {
                materialSpecCache.value[`code_${material.code}`] = specValue;
              }
            }
          }
        });


      }
    } catch (err) {
      console.error('预加载物料规格信息失败:', err);
    }
  };

  const handleCreatePurchaseRequest = async (material) => {
    if (callbacks.isDetailBusy() || modalLoading.value || !currentPlan.value?.id) return;
    const plan = currentPlan.value;
    const requestId = detailState.requestId;
    const context = {
      plan,
      isCurrent: () => !detailState.disposed && requestId === detailState.requestId &&
        currentPlan.value === plan && (planDetailVisible.value || modalVisible.value)
    };
    planAction.value = 'purchase';
    try {
      const materialName = material.name || material.materialName || '未知物料';
      const materialCode = material.code || material.materialCode || '';
      // 检查是否有缺料的子物料需要采购
      if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
        // 有缺料的子物料，应该采购子物料而不是父物料
        for (const missingMaterial of material.substitutionInfo.missingMaterials) {
          if (!context.isCurrent()) return;
          await createPurchaseRequestForMaterial({
            materialId: missingMaterial.materialId,
            code: missingMaterial.code,
            name: missingMaterial.name,
            stockQuantity: missingMaterial.stockQuantity,
            requiredQuantity: missingMaterial.requiredQuantity,
            shortage: missingMaterial.shortage
          }, context);
        }
        return;
      }
      // 如果该物料已申请，阻止重复操作
      if (getMaterialRequestStatus(material)) {
        ElMessage.warning(`物料 [${materialCode}] ${materialName} 已申请采购，请勿重复操作`);
        return;
      }
      // 没有子物料缺料，直接采购当前物料
      await createPurchaseRequestForMaterial(material, context);
    } finally {
      planAction.value = '';
    }
  };

  const createPurchaseRequestForMaterial = async (material, context) => {
    if (!context.isCurrent()) return;
    const { plan, isCurrent } = context;
    const materialId = material.materialId || material.id;
    const materialName = material.name || material.materialName || '未知物料';
    const materialCode = material.code || material.materialCode || '';
    const specification = getSpecification(material);
    const unit = material.unitName || material.unit || '';
    const unitId = material.unitId || null;
    const stockQty = parseQuantity(material.stockQuantity || 0);
    const requiredQty = parseQuantity(material.requiredQuantity || material.shortage || 0);
    if (getMaterialRequestStatus(material)) {
      ElMessage.warning(`物料 [${materialCode}] ${materialName} 已申请采购，请勿重复操作`);
      return;
    }
    try {
      modalLoading.value = true;
      // 先获取物料详情，包括最小库存信息
      let minStock = 0;
      try {
        const materialDetailResponse = await baseDataApi.getMaterial(materialId);
        // 使用统一解析方式获取物料数据
        const materialData = parseDataObject(materialDetailResponse, { enableLog: false });
        if (materialData && typeof materialData.minStock !== 'undefined') {
          minStock = parseQuantity(materialData.minStock);
        } else {
        }
      } catch (detailError) {
        if (!isCurrent()) return;
        console.error('获取物料详情失败:', detailError);
        ElMessage.warning(`无法获取物料 [${materialCode}] 的详细信息，将使用默认最小库存0`);
      }
      if (!isCurrent()) return;

      // 计算需要采购的数量：
      // 1. 首先满足生产需求的不足量
      // 2. 如果库存低于最小库存，补充到最小库存
      let needQty = requiredQty - stockQty > 0 ? requiredQty - stockQty : 0;

      // 如果当前库存量加上已确定的采购量仍然低于最小库存，增加采购量
      if ((stockQty + needQty) < minStock) {
        const additionalQty = minStock - (stockQty + needQty);
        needQty += additionalQty;
        }

      // 如果没有需要采购的数量，给出提示
      if (needQty <= 0) {
        ElMessage.info(`物料 [${materialCode}] ${materialName} 当前库存充足，无需创建采购`);
        return;
      }

      // 准备采购申请数据
      const requestData = {
        requestDate: formatLocalDate(new Date()),
        remarks: `从生产计划${plan.code || ''}自动生成的采购申请，考虑最小库存${minStock}`,
        sourceType: 'production_plan',
        sourceId: plan.id,
        sourceMaterialId: materialId,
        materials: [
          {
            materialId,
            materialCode,
            materialName,
            specification,
            unit,
            unitId,
            quantity: needQty
          }
        ]
      };

      try {
        // 直接创建采购申请
        const response = await purchaseApi.createRequisition(requestData);
        if (!isCurrent()) return;
        const requisition = parseDataObject(response, { enableLog: false }) || response.data || response;

        ElMessage.success(`已成功创建采购申请: ${requisition.requisition_number || '采购'}`);
        // 更新申请状态
        purchaseRequestStatus.value[materialId] = {
          requested: true,
          requisitionId: requisition.id || null,
          requestTime: new Date(),
          requestNumber: requisition.requisition_number || null,
          requisitionStatus: requisition.status || 'draft'
        };
      } catch (apiError) {
        if (!isCurrent()) return;
        console.error('采购申请API错误:', apiError);

        // 检查是否是主键重复错误
        const duplicateMessage = [
          apiError.response?.data?.sqlMessage,
          apiError.response?.data?.error?.message,
          apiError.response?.data?.error,
          apiError.message
        ].filter(value => typeof value === 'string').join(' ')
        if (apiError.response &&
            apiError.response.data &&
            (duplicateMessage.includes('Duplicate entry') ||
             apiError.response.data.code === 'ER_DUP_ENTRY')) {

          // 这是重复申请，可能是多次点击或者已有申请
          ElMessage.info(`物料 [${materialCode}] ${materialName} 的采购申请已经存在，无需重复申请`);

          // 标记为已申请
          purchaseRequestStatus.value[materialId] = {
            requested: true,
            requestTime: new Date(),
            requestNumber: '已存在申请'
          };
          return;
        }

        // 其他错误
        throw apiError;
      }

    } catch (error) {
      if (!isCurrent()) return;
      console.error('创建采购申请失败:', error);
      ElMessage.error(`创建采购申请失败：${getApiErrorMessage(error, '请稍后重试')}`);
    } finally {
      modalLoading.value = false;
    }
  };

  const getMaterialRequestStatus = (material) => {
    if (!material) return false;
    // 修复：正确获取物料ID，包括materialId字段
    const materialId = material.materialId || material.id;
    // 如果ID不存在，返回false
    if (!materialId) return false;
    // 返回该ID的申请状态，确保返回布尔值
    return Boolean(purchaseRequestStatus.value && purchaseRequestStatus.value[materialId]);
  };

  const shouldShowPurchaseButton = (material) => {
    // 如果物料库存不足，显示采购按钮
    const stockQty = parseQuantity(material.stockQuantity || 0);
    const requiredQty = parseQuantity(material.requiredQuantity || 0);
    if (stockQty < requiredQty) {
      return true;
    }
    // 如果有缺料的子物料，也显示采购按钮
    if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
      return true;
    }
    return false;
  };

  const canPurchasePlanMaterials = computed(() => Boolean(currentPlan.value &&
    currentPlan.value.status !== 'completed' && authStore.hasPermission('purchase:requisitions:create')));

  const hasFormMaterialPurchaseActions = computed(() => canPurchasePlanMaterials.value &&
    materialList.value.some(shouldShowPurchaseButton));

  const hasDetailMaterialPurchaseActions = computed(() => canPurchasePlanMaterials.value &&
    (currentPlan.value?.materials || []).some(shouldShowPurchaseButton));

  const getPurchaseButtonText = (material) => {
    // 如果有缺料的子物料，显示"采购子料"
    if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
      return '采购子料';
    }
    return '采购';
  };

  return {
    productOptions,
    loadingProducts,
    materialList,
    fetchActiveBom,
    debouncedSearchProducts,
    handleProductSelectFocus,
    handleSelectVisibleChange,
    handlePasteSearch,
    handleQuantityInput,
    calculateMaterials,
    purchaseRequestStatus,
    loadPurchaseRequestStatus,
    preloadMaterialSpecs,
    handleCreatePurchaseRequest,
    getMaterialRequestStatus,
    shouldShowPurchaseButton,
    hasFormMaterialPurchaseActions,
    hasDetailMaterialPurchaseActions,
    getPurchaseButtonText,
  }
}
