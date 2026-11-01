import { getApiErrorMessage } from '@/utils/errorHandler'
/**
 * 策略字段管理composable
 * 包含策略字段的CRUD操作
 */
import { ref, reactive, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { financeApi } from '@/api/finance';

export function useStrategyFields() {
    // ========== 状态 ==========
    const fieldsList = ref([]);
    const fieldsLoading = ref(false);
    const availableFields = ref([]);
    const selectedFieldIds = ref([]);

    const dialogVisible = ref(false);
    const submitting = ref(false);
    const formRef = ref(null);
    let formSession = 0;
    watch(dialogVisible, () => { formSession++; }, { flush: 'sync' });

    const form = reactive({
        id: null,
        fieldName: '',
        fieldLabel: '',
        fieldType: 'amount',
        unit: '元',
        sortOrder: 999,
        description: '',
        isAdditive: 1
    });

    const rules = {
        fieldLabel: [{ required: true, message: '请输入显示标签', trigger: 'blur' }],
        fieldName: [
            { required: true, message: '请输入字段名', trigger: 'blur' },
            { pattern: /^[a-z_][a-z0-9_]*$/i, message: '只能包含英文字母、数字和下划线', trigger: 'blur' }
        ],
        fieldType: [{ required: true, message: '请选择字段类型', trigger: 'change' }],
        unit: [{ required: true, message: '请输入单位', trigger: 'blur' }]
    };

    // ========== 方法 ==========

    // 加载所有策略字段
    const loadFields = async () => {
        fieldsLoading.value = true;
        try {
            const res = await financeApi.getStrategyFields();
            fieldsList.value = res.data;
        } catch {
            ElMessage.error('加载策略字段失败');
        } finally {
            fieldsLoading.value = false;
        }
    };

    // 加载可用策略字段(已启用的)
    const loadAvailableFields = async () => {
        try {
            const res = await financeApi.getStrategyFields({ isActive: 1 });
            availableFields.value = res.data;
        } catch (error) {
            console.error('加载可用策略字段失败:', error);
        }
    };

    // 重置表单
    const resetForm = () => {
        Object.assign(form, {
            id: null,
            fieldName: '',
            fieldLabel: '',
            fieldType: 'amount',
            unit: '元',
            sortOrder: 999,
            description: '',
            isAdditive: 1
        });
    };

    // 打开新增对话框
    const handleAdd = () => {
        if (submitting.value) return;
        resetForm();
        dialogVisible.value = true;
    };

    // 打开编辑对话框
    const handleEdit = (row) => {
        if (submitting.value) return;
        resetForm();
        Object.assign(form, row);
        dialogVisible.value = true;
    };

    // 删除策略字段
    const handleDelete = async (row) => {
        if (!row?.id || submitting.value) return;
        submitting.value = true;
        try {
            await ElMessageBox.confirm(
                `确定要删除策略字段"${row.fieldLabel}"吗?`,
                '确认删除',
                { type: 'warning' }
            );
            await financeApi.deleteStrategyField(row.id);
            ElMessage.success('删除成功');
            await Promise.all([loadFields(), loadAvailableFields()]);
        } catch (error) {
            if (error !== 'cancel' && error !== 'close') {
                ElMessage.error(getApiErrorMessage(error, '删除失败'));
            }
        } finally {
            submitting.value = false;
        }
    };

    // 切换启用状态
    const handleToggle = async (row, nextStatus = row.isActive === 1 ? 0 : 1) => {
        if (!row?.id || submitting.value || Number(row.isActive) === Number(nextStatus)) return;
        const previousStatus = row.isActive;
        submitting.value = true;
        try {
            await financeApi.toggleStrategyField(row.id);
            row.isActive = nextStatus;
            await loadAvailableFields();
        } catch {
            row.isActive = previousStatus;
            ElMessage.error('操作失败');
            await loadFields();
        } finally {
            submitting.value = false;
        }
    };

    // 保存策略字段
    const save = async () => {
        if (!formRef.value || submitting.value || !dialogVisible.value) return;
        submitting.value = true;
        const session = formSession;
        try {
            if (!(await formRef.value.validate().catch(() => false))) return;
            if (session !== formSession || !dialogVisible.value) return;
            if (form.sortOrder == null || form.sortOrder === '' || !Number.isInteger(Number(form.sortOrder)) || Number(form.sortOrder) < 0 || Number(form.sortOrder) > 999) {
                ElMessage.warning('排序必须为 0 到 999 的整数');
                return;
            }
            const payload = Object.fromEntries(['fieldName', 'fieldLabel', 'fieldType', 'unit', 'sortOrder', 'description', 'isAdditive'].map(key => [key, form[key]]));
            if (form.id) {
                await financeApi.updateStrategyField(form.id, payload);
                ElMessage.success('策略字段更新成功');
            } else {
                await financeApi.createStrategyField(payload);
                ElMessage.success('策略字段创建成功');
            }
            if (session === formSession) dialogVisible.value = false;
            await Promise.all([loadFields(), loadAvailableFields()]);
        } catch (error) {
            ElMessage.error(getApiErrorMessage(error, '保存失败'));
        } finally {
            submitting.value = false;
        }
    };

    // 通过ID获取字段
    const getFieldById = (fieldId) => {
        return availableFields.value.find(f => f.id === fieldId) || {};
    };

    // 获取字段标签
    const getFieldLabel = (fieldId) => {
        const field = getFieldById(fieldId);
        return field.fieldLabel ? `${field.fieldLabel} (${field.unit})` : '';
    };

    // 处理字段选择变更
    const handleFieldsChange = (selectedIds) => {
        selectedIds.forEach(fieldId => {
            const field = availableFields.value.find(f => f.id === fieldId);
            if (field && (field.value === undefined || field.value === null)) {
                field.value = 0;
            }
        });
    };

    // 计算调整后成本
    const calculateAdjustedCost = (baseCost) => {
        let adjustedCost = Number(baseCost) || 0;

        selectedFieldIds.value.forEach(fieldId => {
            const field = getFieldById(fieldId);
            const value = Number(field.value) || 0;

            if (value > 0) {
                // 判断该字段是否参与成本计算
                if (field.isAdditive === 1 || field.isAdditive === undefined) {
                    if (field.fieldType === 'percentage') {
                        adjustedCost += baseCost * (value / 100);
                    } else if (field.fieldType === 'amount') {
                        adjustedCost += value;
                    }
                }
            }
        });

        return Number(adjustedCost.toFixed(2));
    };

    // 获取选中策略的提交数据
    const getSelectedStrategies = () => {
        return selectedFieldIds.value
            .map(fieldId => {
                const field = getFieldById(fieldId);
                const value = field.value == null || field.value === '' ? field.value : Number(field.value);
                // Keep invalid selected values so submit validation can explain them.
                return value === 0 ? null : { fieldId: fieldId, fieldValue: value };
            })
            .filter(item => item !== null);
    };

    // 重置选中状态
    const resetSelection = () => {
        availableFields.value.forEach(field => {
            field.selected = false;
            field.value = 0;
        });
        selectedFieldIds.value = [];
    };

    // 回显已保存的策略
    const echoStrategies = (strategies) => {
        if (!strategies || strategies.length === 0) return;

        const ids = [];
        strategies.forEach(strategyData => {
            const field = availableFields.value.find(f => f.id === strategyData.fieldId);
            if (field) {
                field.selected = true;
                field.value = Number(strategyData.fieldValue);
                ids.push(field.id);
            }
        });
        selectedFieldIds.value = ids;
    };

    return {
        // 状态
        fieldsList,
        fieldsLoading,
        availableFields,
        selectedFieldIds,
        dialogVisible,
        submitting,
        formRef,
        form,
        rules,
        // 方法
        loadFields,
        loadAvailableFields,
        resetForm,
        handleAdd,
        handleEdit,
        handleDelete,
        handleToggle,
        save,
        getFieldById,
        getFieldLabel,
        handleFieldsChange,
        calculateAdjustedCost,
        getSelectedStrategies,
        resetSelection,
        echoStrategies
    };
}
