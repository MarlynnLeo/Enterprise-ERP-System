import { ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { financeApi } from '@/api/finance'
import { parseResponseData } from '@/utils/responseParser'
import { loadExcelJS } from '@/utils/lazyVendors'
import { getApiErrorMessage } from '@/utils/errorHandler'
import printService from '@/services/printService'

export function useCashTransactionImportPrint({ searchForm, loadTransactions }) {
  const uploadRef = ref(null);
  // 导入相关
  const importLoading = ref(false);
  const importFileList = ref([]);
  const importResult = ref(null);

  const importDialogVisible = ref(false);

  // 显示导入对话框
  const showImportDialog = () => {
    importDialogVisible.value = true;
    importFileList.value = [];
    importResult.value = null;
  };
  // 处理文件选择
  const handleFileChange = (file, fileList) => {
    importFileList.value = fileList;
    importResult.value = null;
  };
  // 处理文件移除
  const handleFileRemove = (file, fileList) => {
    importFileList.value = fileList;
    importResult.value = null;
  };
  // 执行导入
  const handleImport = async () => {
    if (importLoading.value) return;
    if (importFileList.value.length === 0) {
      ElMessage.warning('请先选择要导入的文件');
      return;
    }
    importLoading.value = true;
    importResult.value = null;
    try {
      const formData = new FormData();
      formData.append('file', importFileList.value[0].raw);
      const response = await financeApi.bankTransactions.import(formData);
      // 拦截器已解包，response.data 就是业务数据
      // 如果业务失败，拦截器会抛出错误
      importResult.value = response.data;
      ElMessage.success(response._message || '导入成功');
      // 刷新交易列表
      loadTransactions();
    } catch (error) {
      console.error('导入失败:', error);
      importResult.value = {
        success: false,
        message: getApiErrorMessage(error, '导入失败'),
        data: null,
      };
      ElMessage.error(getApiErrorMessage(error, '导入失败'));
    } finally {
      importLoading.value = false;
    }
  };
  // 下载模板
  const downloadTemplate = async () => {
    // 创建模板数据
    const templateData = [
      {
        交易日期: '2025-01-01',
        账户名称: '工商银行基本户',
        交易类型: '存款',
        交易金额: 10000.0,
        交易对方: '客户A',
        交易描述: '销售收入',
        参考号: 'REF001',
      },
      {
        交易日期: '2025-01-02',
        账户名称: '工商银行基本户',
        交易类型: '取款',
        交易金额: 5000.0,
        交易对方: '供应商B',
        交易描述: '采购付款',
        参考号: 'REF002',
      },
    ];
    // 使用动态导入 ExcelJS 库
    try {
      const ExcelJS = await loadExcelJS();
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('银行交易模板');
      // 设置列
      worksheet.columns = [
        { header: '交易日期', key: 'date', width: 12 },
        { header: '账户名称', key: 'account', width: 20 },
        { header: '交易类型', key: 'type', width: 10 },
        { header: '交易金额', key: 'amount', width: 15 },
        { header: '交易对方', key: 'counterparty', width: 20 },
        { header: '交易描述', key: 'description', width: 30 },
        { header: '参考号', key: 'reference', width: 15 },
      ];
      // 添加模板数据
      templateData.forEach((row) => {
        worksheet.addRow(row);
      });
      // 生成并下载文件
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = '银行交易导入模板.xlsx';
      link.click();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error('下载模板失败:', error);
      ElMessage.error('下载模板失败');
    }
  };
  // 打印银行存款日记账
  const printBankStatement = async () => {
    try {
      // 获取当前筛选条件下的所有交易数据
      const params = {
        accountId: searchForm.accountId,
        transactionType: searchForm.type,
      };
      if (searchForm.dateRange && searchForm.dateRange.length === 2) {
        params.startDate = searchForm.dateRange[0];
        params.endDate = searchForm.dateRange[1];
      }
      const response = await financeApi.bankTransactions.getPrintData(params);
      const printReport = parseResponseData(response, {});
      if (!Array.isArray(printReport.list) || !['account_balance', 'selected_net'].includes(printReport.balanceMode) || !printReport.summary) {
        throw new Error('银行打印数据未提供有效汇总，请稍后重试');
      }
      const printData = printReport.list;
      const summary = printReport.summary;
      const hasAccountBalance = printReport.balanceMode === 'account_balance';
      const currencyTotals = Array.isArray(summary.totalsByCurrency) ? summary.totalsByCurrency : [];
      const isMultiCurrency = currencyTotals.length > 1;
      const formatAmount = (value) => {
        if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return '—';
        return Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      };
      const formatTotals = (field) => currencyTotals.length
        ? currencyTotals.map((entry) => `${entry.currencyCode || '未知币种'} ${formatAmount(entry[field])}`).join('；')
        : formatAmount(summary[field]);
      const unknownDirectionCount = currencyTotals.reduce((total, entry) => total + (Number(entry.unknownDirectionCount) || 0), 0);
      const account = printReport.account;
      const currencyLabel = summary.currencyCode || account?.currencyCode || (isMultiCurrency ? '多币种，分别汇总' : '币种未提供');
      const scopeLabel = hasAccountBalance
        ? `账户日记账；期初余额：${formatAmount(summary.openingBalance)}`
        : '当前筛选流水；账户余额暂不可用';
      const unknownLabel = unknownDirectionCount ? `；含${unknownDirectionCount}笔未识别收支，仅汇总已识别流水` : '';
      const accountName = `${account?.accountName || '全部账户'}（${currencyLabel}；${scopeLabel}${unknownLabel}）`;
      const accountNumber = account?.accountNumber || '';

      const items = printData.map((item, index) => {
        const formatRowAmount = (amount) => isMultiCurrency
          ? `${item.currencyCode || '未知币种'} ${formatAmount(amount)}`
          : formatAmount(amount);
        const unknownDescription = item.direction === 'unknown'
          ? `（未识别收支：${item.transactionType || '空值'}；原金额：${item.currencyCode || '未知币种'} ${formatAmount(item.amount)}）`
          : '';
        return {
          index: index + 1,
          transactionDate: item.transactionDate,
          counterparty: item.relatedParty || '',
          referenceNumber: item.referenceNumber || '',
          description: `${item.description || ''}${unknownDescription}`,
          incomeAmount: item.direction === 'income' ? formatRowAmount(item.incomeAmount) : '-',
          expenseAmount: item.direction === 'expense' ? formatRowAmount(item.expenseAmount) : '-',
          balance: hasAccountBalance ? formatRowAmount(item.balance) : '—',
        };
      });

      const html = await printService.generateByDefaultTemplate('finance', 'bank_statement', {
        accountName,
        accountNumber,
        printDate: new Date().toLocaleDateString('zh-CN'),
        totalIncome: formatTotals('totalIncome'),
        totalExpense: formatTotals('totalExpense'),
        finalBalance: hasAccountBalance
          ? formatAmount(summary.closingBalance)
          : `—（筛选净额：${formatTotals('selectedNetAmount')}）`,
        openingBalance: hasAccountBalance ? formatAmount(summary.openingBalance) : '—',
        selectedNetAmount: formatTotals('selectedNetAmount'),
        startDate: summary.startDate || '',
        endDate: summary.endDate || '',
        balanceMode: printReport.balanceMode,
        items,
      });

      printService.previewDocument(html);
      ElMessage.success(`准备打印 ${printData.length} 条交易记录`);
    } catch (error) {
      console.error('打印失败:', error);
      ElMessage.error('打印失败: ' + getApiErrorMessage(error, '未知错误'));
    }
  };

  return {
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
  }
}
