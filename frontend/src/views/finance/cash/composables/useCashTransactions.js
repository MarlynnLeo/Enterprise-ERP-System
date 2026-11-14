import { ref, reactive, onMounted, nextTick, computed } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { financeApi } from '@/api/finance'
import { useAuthStore } from '@/stores/auth'
import { useFinanceStore } from '@/stores/finance'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { parsePaginatedData, parseListData, parseDataObject } from '@/utils/responseParser'
import { formatLocalDate, formatDisplayDate as formatDate } from '@/utils/format'
import { buildApiUrl } from '@/config/app'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import {
  formatCurrency,
  getTransactionTypeText as _getTransactionTypeText,
  getCategoryDisplayText as _getCategoryDisplayText,
  getPaymentMethodDisplayText as _getPaymentMethodDisplayText,
  mapTransactionType,
  mapTransactionTypeToFrontend,
  getPaymentMethodFromDescription,
  getAuditStatusType,
  getAuditStatusText,
  canVoidTransaction,
} from './transactionHelpers'
import { useCashTransactionImportPrint } from './useCashTransactionImportPrint'

export function useCashTransactions() {
  const getTransactionTypeText = (type) => _getTransactionTypeText(type, bankConfig.value)
  const getCategoryDisplayText = (category) => _getCategoryDisplayText(category, bankConfig.value)
  const getPaymentMethodDisplayText = (method) => _getPaymentMethodDisplayText(method, bankConfig.value)

  const authStore = useAuthStore();

  const route = useRoute();

  const router = useRouter();

  const financeStore = useFinanceStore();

  const { bankConfig } = storeToRefs(financeStore);

  // 数据加载状态
  const loading = ref(false);
  const saveLoading = ref(false);
  const actionPending = ref(false);
  // 分页相关
  const total = ref(0);
  const pageSize = ref(getThemeDefaultPageSize(10));
  const currentPage = ref(1);
  // 对话框状态
  const dialogVisible = ref(false);
  const dialogTitle = ref('新增交易');
  const viewDialogVisible = ref(false);
  const currentTransaction = ref({});
  const transactionTableRef = ref(null);
  const selectedTransaction = ref(null);
  // 表单相关
  const transactionFormRef = ref(null);

  // 数据列表
  const transactionList = ref([]);
  const transferRequests = ref([]);
  const transferRequestsLoading = ref(false);
  const transferActionLoading = ref(null);
  const transferTableRef = ref(null);
  const {
    previousItem: previousViewTransaction,
    nextItem: nextViewTransaction,
    hasPrevious: hasPreviousViewTransaction,
    hasNext: hasNextViewTransaction,
    setCurrentItem: setCurrentViewTransaction,
  } = useListDetailNavigation(transactionList);
  const accountOptions = ref([]);

  const currentTransactionIndex = computed(() => {
    if (!currentTransaction.value?.id) return -1;
    return transactionList.value.findIndex((item) => item.id === currentTransaction.value.id);
  });

  const pageTotals = computed(() => {
    let income = 0;
    let expense = 0;
    for (const tx of transactionList.value) {
      const amount = Number(tx.amount || 0);
      if (tx.type === 'income') {
        income += amount;
      } else if (tx.type === 'expense') {
        expense += amount;
      }
    }
    return {
      income,
      expense,
      net: income - expense,
    };
  });

  const handleRowSelect = (row) => {
    selectedTransaction.value = row;
  };
  const handleRowClick = (row) => {
    selectedTransaction.value = row;
  };
  const handleRowDblClick = (row) => {
    selectedTransaction.value = row;
    handleView(row);
  };
  // 交易统计
  const transactionStats = reactive({
    totalCount: 0,
    totalIncome: 0,
    totalExpense: 0,
    netAmount: 0,
    avgAmount: 0,
  });
  // 搜索表单
  const searchForm = reactive({
    dateRange: null,
    type: '',
    accountId: '',
  });
  // 交易表单
  const transactionForm = reactive({
    id: null,
    type: 'income',
    originalTransactionType: '',
    transactionDate: formatLocalDate(new Date()),
    accountId: null,
    targetAccountId: null,
    amount: 0,
    category: '',
    paymentMethod: 'bank_transfer',
    counterparty: '',
    description: '',
    referenceNumber: '',
    transactionNumber: '',
  });
  const transactionCategoryGroup = computed(() => mapTransactionTypeToFrontend(transactionForm.type));
  // 表单验证规则
  const transactionRules = {
    type: [{ required: true, message: '请选择交易类型', trigger: 'change' }],
    transactionDate: [{ required: true, message: '请选择交易日期', trigger: 'change' }],
    accountId: [{ required: true, message: '请选择账户', trigger: 'change' }],
    targetAccountId: [{ required: true, message: '请选择目标账户', trigger: 'change' }],
    amount: [
      { required: true, message: '请输入交易金额', trigger: 'blur' },
      { type: 'number', min: 0.01, message: '金额必须大于0', trigger: 'blur' },
    ],
    category: [{ required: true, message: '请选择交易分类', trigger: 'change' }],
    paymentMethod: [{ required: true, message: '请选择支付方式', trigger: 'change' }],
    counterparty: [{ required: true, message: '请输入交易对方', trigger: 'blur' }],
  };

  // 加载交易列表
  const loadTransactions = async () => {
    loading.value = true;
    try {
      const params = {
        page: currentPage.value,
        limit: pageSize.value,
        accountId: searchForm.accountId,
        transactionType: searchForm.type,
      };
      if (searchForm.dateRange && searchForm.dateRange.length === 2) {
        params.startDate = searchForm.dateRange[0];
        params.endDate = searchForm.dateRange[1];
      }
      const response = await financeApi.bankTransactions.getList(params);
      // 使用统一的响应解析工具
      const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
      // API 已 camel（toBankTransactionApi）
      transactionList.value = list.map((item) => {
        let formattedDate = item.transactionDate;
        if (formattedDate && typeof formattedDate === 'string' && formattedDate.includes('T')) {
          formattedDate = formattedDate.split('T')[0];
        }
        const result = {
          id: item.id,
          transactionNumber: item.transactionNumber,
          transactionDate: formattedDate,
          accountName: item.accountName,
          accountId: item.bankAccountId,
          type: mapTransactionTypeToFrontend(item.transactionType),
          amount: parseFloat(item.amount),
          counterparty: item.relatedParty || '',
          relatedParty: item.relatedParty || '',
          description: item.description || '',
          category: item.transactionCategory || '',
          transactionType: item.transactionType,
          paymentMethod:
            item.paymentMethod || getPaymentMethodFromDescription(item.description || ''),
          referenceNumber: item.referenceNumber || '',
          isReconciled: item.isReconciled || false,
          relatedInvoiceId: item.relatedInvoiceId,
          relatedInvoiceType: item.relatedInvoiceType,
          relatedInvoiceNumber: item.relatedInvoiceNumber || null,
          status: item.status || 'draft',
        };
        return result;
      });
      total.value = totalCount;
      if (selectedTransaction.value?.id) {
        selectedTransaction.value =
          transactionList.value.find((item) => item.id === selectedTransaction.value.id) ||
          transactionList.value[0] ||
          null;
      } else if (transactionList.value.length > 0) {
        selectedTransaction.value = transactionList.value[0];
      } else {
        selectedTransaction.value = null;
      }
      if (viewDialogVisible.value && currentTransaction.value?.id) {
        const refreshedCurrent = transactionList.value.find(
          (item) => item.id === currentTransaction.value.id
        );
        if (refreshedCurrent) {
          currentTransaction.value = refreshedCurrent;
        }
      }
      // 加载交易统计
      await loadTransactionsStats();
    } catch (error) {
      console.error('加载交易列表失败:', error);
      ElMessage.error('加载交易列表失败');
      transactionList.value = [];
      total.value = 0;
      // 如果加载交易失败，仍然尝试加载统计数据
      try {
        await loadTransactionsStats();
      } catch (statsError) {
        console.error('加载统计数据失败:', statsError);
        resetTransactionStats();
      }
    } finally {
      loading.value = false;
    }
  };
  // 加载账户选项
  const loadAccountOptions = async () => {
    try {
      const response = await financeApi.getBankAccounts();
      // 使用统一的响应解析工具
      accountOptions.value = parseListData(response, { enableLog: false });
    } catch (error) {
      console.error('加载账户列表失败:', error);
      ElMessage.error('加载账户列表失败');
      accountOptions.value = [];
    }
  };
  // 加载交易统计
  const loadTransactionsStats = async () => {
    try {
      const params = {};
      if (searchForm.dateRange && searchForm.dateRange.length === 2) {
        params.startDate = searchForm.dateRange[0];
        params.endDate = searchForm.dateRange[1];
      }
      if (searchForm.accountId) {
        params.accountId = searchForm.accountId;
      }
      if (searchForm.type) {
        params.transactionType = searchForm.type;
      }
      const response = await financeApi.getCashFlowStatistics(params);
      // 使用统一的响应解析工具
      const stats = parseDataObject(response, { enableLog: false });
      if (stats && stats.summary) {
        // 更新统计数据，确保所有值都是有效数字
        transactionStats.totalCount = stats.summary.totalCount || 0;
        transactionStats.totalIncome =
          typeof stats.summary.totalIncome === 'number' ? stats.summary.totalIncome : 0;
        transactionStats.totalExpense =
          typeof stats.summary.totalExpense === 'number' ? stats.summary.totalExpense : 0;
        transactionStats.netAmount =
          typeof stats.summary.netAmount === 'number' ? stats.summary.netAmount : 0;
        transactionStats.avgAmount =
          transactionStats.totalCount > 0
            ? (Math.abs(transactionStats.totalIncome) + Math.abs(transactionStats.totalExpense)) /
              transactionStats.totalCount
            : 0;
      } else {
        // 后端未返回摘要数据，重置为0
        resetTransactionStats();
      }
    } catch (error) {
      console.error('加载交易统计失败:', error);
      // 请求失败，重置统计
      resetTransactionStats();
    }
  };
  // 重置统计数据
  const resetTransactionStats = () => {
    transactionStats.totalCount = 0;
    transactionStats.totalIncome = 0;
    transactionStats.totalExpense = 0;
    transactionStats.netAmount = 0;
    transactionStats.avgAmount = 0;
  };
  onMounted(() => {
    if (route.query.accountId) {
      const parsedId = Number(route.query.accountId);
      searchForm.accountId =
        Number.isFinite(parsedId) && parsedId > 0 ? parsedId : String(route.query.accountId);
    }
    loadTransactions();
    loadAccountOptions();
    loadTransferRequests();
    financeStore.loadSettings();
  });

  const loadTransferRequests = async () => {
    if (!authStore.hasPermission('finance:cash:approve')) return;
    transferRequestsLoading.value = true;
    try {
      const response = await financeApi.bankTransactions.getTransferRequests({
        status: 'pending',
        page: 1,
        limit: 50,
      });
      transferRequests.value = parsePaginatedData(response, { enableLog: false }).list;
    } catch (error) {
      console.error('加载资金调拨申请失败:', error);
      transferRequests.value = [];
      ElMessage.error('加载资金调拨申请失败');
    } finally {
      transferRequestsLoading.value = false;
    }
  };

  const approveTransferRequest = async (row) => {
    if (!row?.id || transferActionLoading.value || transferBatchBusy.value || batchBusy.value) return;
    transferActionLoading.value = row.id;
    try {
      await ElMessageBox.confirm(
        `确认通过资金调拨 ${row.transactionNumber} 吗？通过后将立即更新两个账户余额并生成总账凭证。`,
        '审核资金调拨',
        { type: 'warning' }
      );
      await financeApi.bankTransactions.approveTransfer(row.id);
      ElMessage.success('资金调拨已审核并过账');
      await Promise.all([loadTransferRequests(), loadTransactions()]);
    } catch (error) {
      if (error === 'cancel' || error === 'close') return;
      ElMessage.error(getApiErrorMessage(error, '审核资金调拨失败'));
    } finally {
      transferActionLoading.value = null;
    }
  };

  const rejectTransferRequest = async (row) => {
    if (!row?.id || transferActionLoading.value || transferBatchBusy.value || batchBusy.value) return;
    transferActionLoading.value = row.id;
    try {
      const { value: reason } = await ElMessageBox.prompt(
        `请输入驳回 ${row.transactionNumber} 的原因。`,
        '驳回资金调拨',
        {
          confirmButtonText: '确认驳回',
          cancelButtonText: '取消',
          inputPlaceholder: '驳回原因（必填）',
          inputValidator: (value) => (String(value || '').trim() ? true : '请填写驳回原因'),
          inputErrorMessage: '请填写驳回原因',
        }
      );
      await financeApi.bankTransactions.rejectTransfer(row.id, { reason: reason.trim() });
      ElMessage.success('资金调拨申请已驳回');
      await loadTransferRequests();
    } catch (error) {
      if (error === 'cancel' || error === 'close') return;
      ElMessage.error(getApiErrorMessage(error, '驳回资金调拨失败'));
    } finally {
      transferActionLoading.value = null;
    }
  };
  // 搜索交易
  const searchTransactions = () => {
    currentPage.value = 1;
    loadTransactions();
  };
  // 重置搜索条件
  const resetSearch = () => {
    searchForm.dateRange = null;
    searchForm.type = '';
    searchForm.accountId = '';
    searchTransactions();
  };
  // 新增交易
  const showAddDialog = async () => {
    dialogTitle.value = '新增交易';
    resetTransactionForm();
    dialogVisible.value = true;
    await nextTick();
    transactionFormRef.value?.clearValidate();
  };
  // 查看交易详情
  const handleView = (row) => {
    currentTransaction.value = row;
    setCurrentViewTransaction(row);
    viewDialogVisible.value = true;
  };

  const handleViewPrevious = () => {
    if (!actionPending.value && !saveLoading.value && previousViewTransaction.value)
      handleView(previousViewTransaction.value);
  };

  const handleViewNext = () => {
    if (!actionPending.value && !saveLoading.value && nextViewTransaction.value)
      handleView(nextViewTransaction.value);
  };

  const transactionViewNavigation = computed(() => ({
    hasPrevious: hasPreviousViewTransaction.value,
    hasNext: hasNextViewTransaction.value,
    loading: actionPending.value || saveLoading.value,
    previous: handleViewPrevious,
    next: handleViewNext,
  }));
  // 编辑交易
  const handleEdit = async (row) => {
    dialogTitle.value = '编辑交易';
    resetTransactionForm();
    try {
      const response = await financeApi.bankTransactions.getDetail(row.id);
      const transaction = parseDataObject(response, { enableLog: false });
      if (!transaction?.id) throw new Error('交易记录不存在或已删除');
      Object.assign(transactionForm, {
        id: transaction.id,
        type: mapTransactionTypeToFrontend(transaction.transactionType),
        originalTransactionType: transaction.transactionType,
        transactionDate: transaction.transactionDate,
        accountId: transaction.bankAccountId,
        amount: Number(transaction.amount),
        category: transaction.transactionCategory || '',
        paymentMethod:
          transaction.paymentMethod || getPaymentMethodFromDescription(transaction.description || ''),
        counterparty: transaction.relatedParty || '',
        description: transaction.description || '',
        referenceNumber: transaction.referenceNumber || '',
        transactionNumber: transaction.transactionNumber,
      });
      dialogVisible.value = true;
      await nextTick();
      transactionFormRef.value?.clearValidate();
    } catch (error) {
      ElMessage.error(getApiErrorMessage(error, '获取交易详情失败'));
    }
  };
  // 重置交易表单
  const resetTransactionForm = () => {
    transactionForm.id = null;
    transactionForm.type = 'income';
    transactionForm.originalTransactionType = '';
    transactionForm.transactionDate = formatLocalDate(new Date());
    transactionForm.accountId = null;
    transactionForm.targetAccountId = null;
    transactionForm.amount = 0;
    transactionForm.category = '';
    transactionForm.paymentMethod = 'bank_transfer';
    transactionForm.counterparty = '';
    transactionForm.description = '';
    transactionForm.referenceNumber = '';
    transactionForm.transactionNumber = '';

    transactionFormRef.value?.clearValidate();
  };
  // 处理类型变化
  const handleTypeChange = () => {
    // 重置与交易类型相关的字段
    transactionForm.category = '';
    transactionForm.targetAccountId = null;
  };
  // 删除交易
  const handleDelete = async (row) => {
    if (
      !row?.id ||
      actionPending.value ||
      batchBusy.value ||
      transferBatchBusy.value ||
      !['draft', 'rejected'].includes(row.status || 'draft')
    )
      return;
    actionPending.value = true;
    try {
      await ElMessageBox.confirm('确认要删除该交易记录吗？此操作不可恢复！', '警告', {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning',
      });
      await financeApi.bankTransactions.delete(row.id);
      ElMessage.success('删除成功');
      if (viewDialogVisible.value && currentTransaction.value?.id === row.id) {
        viewDialogVisible.value = false;
      }
      await loadTransactions();
    } catch (error) {
      if (error !== 'cancel' && error !== 'close')
        ElMessage.error(getApiErrorMessage(error, '删除交易失败'));
    } finally {
      actionPending.value = false;
    }
  };
  // 保存交易
  const saveTransaction = async () => {
    if (!transactionFormRef.value || saveLoading.value) return;
    saveLoading.value = true;
    try {
      const valid = await transactionFormRef.value.validate().catch(() => false);
      if (!valid) return;
      const transactionType = mapTransactionType(transactionForm.type, transactionForm.originalTransactionType);
      const isNewTransfer = transactionForm.type === 'transfer' && !transactionForm.id;
      if (!isNewTransfer && !['存款', '取款', '转入', '转出', '利息', '费用'].includes(transactionType)) {
        ElMessage.warning('请选择明确的银行收支类型');
        return;
      }
      if (!transactionForm.transactionNumber) {
        transactionForm.transactionNumber = `TX${Date.now()}${crypto.randomUUID().slice(0, 8)}`;
      }
      const data = {
        bankAccountId: transactionForm.accountId,
        transactionDate: formatDate(transactionForm.transactionDate),
        transactionType,
        transactionNumber: transactionForm.transactionNumber,
        amount: Number(transactionForm.amount),
        description: transactionForm.description.trim(),
        referenceNumber: transactionForm.referenceNumber || '',
        relatedParty: transactionForm.counterparty || '',
        category: transactionForm.category,
        paymentMethod: transactionForm.paymentMethod,
      };
      if (transactionForm.id) {
        await financeApi.bankTransactions.update(transactionForm.id, data);
      } else if (transactionForm.type === 'transfer') {
        await financeApi.bankTransactions.createTransfer({
          transactionNumber: data.transactionNumber,
          fromAccountId: transactionForm.accountId,
          toAccountId: transactionForm.targetAccountId,
          transactionDate: data.transactionDate,
          amount: data.amount,
          description: data.description,
          referenceNumber: data.referenceNumber,
        });
      } else {
        await financeApi.bankTransactions.create(data);
      }
      ElMessage.success(
        transactionForm.type === 'transfer'
          ? '资金调拨已提交，待独立审核'
          : '保存成功，待审核通过后入账'
      );
      dialogVisible.value = false;
      await Promise.all([loadTransactions(), loadTransferRequests()]);
    } catch (error) {
      ElMessage.error(getApiErrorMessage(error, '保存交易失败'));
    } finally {
      saveLoading.value = false;
    }
  };

  // 提交审核
  const submitForAudit = async (row) => {
    if (
      !row?.id ||
      actionPending.value ||
      batchBusy.value ||
      transferBatchBusy.value ||
      !['draft', 'rejected'].includes(row.status || 'draft')
    )
      return;
    actionPending.value = true;
    try {
      await ElMessageBox.confirm('确定要提交该交易进行审核吗?', '提交审核', {
        type: 'info',
      });
      await financeApi.bankTransactions.submit(row.id, {
        userId: authStore.user?.id || 0,
      });
      row.status = 'pending';

      ElMessage.success('提交审核成功');
      loadTransactions();
    } catch (error) {
      if (error !== 'cancel' && error !== 'close') {
        console.error('提交审核失败:', error);
        ElMessage.error(getApiErrorMessage(error, '提交审核失败'));
      }
    } finally {
      actionPending.value = false;
    }
  };
  // 审核操作
  const handleAudit = (row) => {
    if (
      !row?.id ||
      actionPending.value ||
      batchBusy.value ||
      transferBatchBusy.value ||
      !['pending', 'reviewed'].includes(row.status)
    )
      return;
    actionPending.value = true;
    ElMessageBox.prompt('请输入审核意见(选填)', '审核', {
      confirmButtonText: '通过',
      cancelButtonText: '驳回',
      distinguishCancelAndClose: true,
      inputPlaceholder: '审核意见',
      beforeClose: async (action, instance, done) => {
        if (instance.confirmButtonLoading || instance.cancelButtonLoading) return;
        if (action === 'close') {
          done();
          return;
        }

        const remark = instance.inputValue;
        const status = action === 'confirm' ? 'approved' : 'rejected';

        try {
          instance.confirmButtonLoading = true;
          instance.cancelButtonLoading = true;

          const response = await financeApi.bankTransactions.audit(row.id, {
            status,
            remark,
            auditorId: authStore.user?.id || 0,
          });
          row.status = status;

          const responseData = parseDataObject(response, { enableLog: false });
          if (status === 'approved' && responseData?.newBalance !== undefined) {
            ElMessage.success(`审核通过，账户余额: ${formatCurrency(responseData.newBalance)}`);
          } else {
            ElMessage.success(status === 'rejected' ? '已驳回' : '审核通过');
          }
          loadTransactions();
          done();
        } catch (error) {
          console.error('审核失败:', error);
          ElMessage.error(getApiErrorMessage(error, '审核操作失败'));
        } finally {
          instance.confirmButtonLoading = false;
          instance.cancelButtonLoading = false;
        }
      },
    })
      .catch((action) => {
        // 驳回逻辑在beforeClose中处理了，这里只需捕获取消
        if (action === 'cancel') {
          // 驳回按钮点击也会触发cancel，但已经在beforeClose处理
        }
      })
      .finally(() => {
        actionPending.value = false;
      });
  };

  const voidTransaction = async (row) => {
    if (actionPending.value || batchBusy.value || transferBatchBusy.value || !canVoidTransaction(row))
      return;
    actionPending.value = true;
    try {
      const { value } = await ElMessageBox.prompt(
        `作废手工银行流水 ${row.transactionNumber} 将冲销关联凭证，请填写原因。业务生成流水须通过原业务单据撤销。`,
        '作废银行交易',
        {
          confirmButtonText: '确认作废',
          cancelButtonText: '取消',
          type: 'warning',
          inputValidator: (reason) => Boolean(String(reason || '').trim()) || '请填写作废原因',
        }
      );
      await financeApi.bankTransactions.audit(row.id, { status: 'void', remark: value.trim() });
      row.status = 'void';
      if (currentTransaction.value?.id === row.id) currentTransaction.value.status = 'void';
      ElMessage.success('银行交易已作废并冲销凭证');
      await loadTransactions();
    } catch (error) {
      if (error !== 'cancel' && error !== 'close')
        ElMessage.error(getApiErrorMessage(error, '作废失败'));
    } finally {
      actionPending.value = false;
    }
  };
  // 导出交易数据
  const exportTransactions = () => {
    // 使用环境变量配置的API基础URL，默认为相对路径
    const params = new URLSearchParams();
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.set('startDate', searchForm.dateRange[0]);
      params.set('endDate', searchForm.dateRange[1]);
    }

    if (searchForm.accountId) {
      params.set('accountId', searchForm.accountId);
    }

    if (searchForm.type) {
      params.set('transactionType', searchForm.type);
    }

    const query = params.toString();
    window.open(buildApiUrl(`/finance/bank-transactions/export${query ? `?${query}` : ''}`));
  };

  // 跳转到关联发票
  const jumpToInvoice = (row) => {
    if (!row.relatedInvoiceType || !row.relatedInvoiceId) {
      ElMessage.warning('未找到关联发票信息');
      return;
    }

    if (row.relatedInvoiceType === 'AR') {
      // 跳转到应收发票页面
      router.push({
        path: '/finance/ar/invoices',
        query: { invoiceId: row.relatedInvoiceId },
      });
    } else if (row.relatedInvoiceType === 'AP') {
      // 跳转到应付发票页面
      router.push({
        path: '/finance/ap/invoices',
        query: { invoiceId: row.relatedInvoiceId },
      });
    }
  };
  // 分页相关方法
  const handleSizeChange = (size) => {
    pageSize.value = size;
    loadTransactions();
  };
  const handleCurrentChange = (page) => {
    currentPage.value = page;
    loadTransactions();
  };

  const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } =
    useFinanceBatchSelection(transactionList, transactionTableRef);
  const batchActions = createFinanceBatchActions('bankTransactions', financeApi, {
    canVoidTransaction,
  });
  const {
    checkedRows: transferCheckedRows,
    batchBusy: transferBatchBusy,
    onBatchSelectionChange: onTransferBatchSelectionChange,
    onBatchBusyChange: onTransferBatchBusyChange,
    handleBatchComplete: handleTransferBatchComplete,
  } = useFinanceBatchSelection(transferRequests, transferTableRef);
  const transferBatchActions = createFinanceBatchActions('bankTransfers', financeApi);
  const refreshTransferBatch = () => Promise.all([loadTransferRequests(), loadTransactions()]);

  const {
    uploadRef,
    importDialogVisible,
    importLoading,
    importFileList,
    importResult,
    showImportDialog,
    handleFileChange,
    handleFileRemove,
    handleImport,
    downloadTemplate,
    printBankStatement,
  } = useCashTransactionImportPrint({ searchForm, loadTransactions })

  return {
    bankConfig,
    loading,
    saveLoading,
    actionPending,
    total,
    pageSize,
    currentPage,
    dialogVisible,
    dialogTitle,
    importDialogVisible,
    viewDialogVisible,
    currentTransaction,
    transactionTableRef,
    selectedTransaction,
    transactionFormRef,
    uploadRef,
    importLoading,
    importFileList,
    importResult,
    transactionList,
    transferRequests,
    transferRequestsLoading,
    transferActionLoading,
    transferTableRef,
    accountOptions,
    currentTransactionIndex,
    pageTotals,
    handleRowSelect,
    handleRowClick,
    handleRowDblClick,
    transactionStats,
    searchForm,
    transactionForm,
    transactionCategoryGroup,
    transactionRules,
    formatCurrency,
    getTransactionTypeText,
    getCategoryDisplayText,
    getPaymentMethodDisplayText,
    getAuditStatusType,
    getAuditStatusText,
    canVoidTransaction,
    loadTransactions,
    loadAccountOptions,
    approveTransferRequest,
    rejectTransferRequest,
    searchTransactions,
    resetSearch,
    showAddDialog,
    handleView,
    transactionViewNavigation,
    handleEdit,
    handleTypeChange,
    handleDelete,
    saveTransaction,
    submitForAudit,
    handleAudit,
    voidTransaction,
    exportTransactions,
    showImportDialog,
    handleFileChange,
    handleFileRemove,
    handleImport,
    downloadTemplate,
    printBankStatement,
    jumpToInvoice,
    handleSizeChange,
    handleCurrentChange,
    checkedRows,
    batchBusy,
    onBatchSelectionChange,
    onBatchBusyChange,
    handleBatchComplete,
    batchActions,
    transferCheckedRows,
    transferBatchBusy,
    onTransferBatchSelectionChange,
    onTransferBatchBusyChange,
    handleTransferBatchComplete,
    transferBatchActions,
    refreshTransferBatch,
  }
}
