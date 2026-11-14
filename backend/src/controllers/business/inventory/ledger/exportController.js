const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const db = require('../../../../config/db');
const BusinessTypeService = require('../../../../services/BusinessTypeService');
const { getInventoryTransactionTypeText } = require('../../../../constants/systemConstants');
const {
  STOCK_SUBQUERY,
  appendLedgerLocationScope,
  buildEmptyPeriodInventory,
  calculatePeriodInventoryBatch,
} = require('./shared');

// 使用统一的常量文件中的函数

// 导出库存报表

const exportInventoryReport = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      reportType = 'summary',
      materialName = '',
      categoryId = '',
      locationId = '',
      startDate = '',
      endDate = '',
    } = req.query;

    // 构建查询条件
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (materialName) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ?)';
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (categoryId) {
      whereClause += ' AND m.category_id = ?';
      params.push(categoryId);
    }

    if (locationId) {
      whereClause += ' AND s.location_id = ?';
      params.push(locationId);
    }

    let query = '';
    let reportData = [];

    if (reportType === 'summary') {
      // 库存汇总报表（字段名使用驼峰命名）
      query = `
        SELECT
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          COALESCE(SUM(s.quantity), 0) as quantity,
          u.name as unitName,
          m.cost_price as unitPrice,
          COALESCE(SUM(s.quantity * m.cost_price), 0) as totalValue,
          COUNT(DISTINCT s.location_id) as locationCount,
          m.min_stock as safetyStock
        FROM materials m
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        GROUP BY m.id, m.code, m.name, m.specs, c.name, m.cost_price, u.name, m.min_stock
        ORDER BY m.code
      `;
    } else if (reportType === 'location') {
      // 库存分布报表（字段名使用驼峰命名）
      query = `
        SELECT
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          l.name as locationName,
          COALESCE(s.quantity, 0) as quantity,
          u.name as unitName,
          m.cost_price as unitPrice,
          COALESCE(s.quantity * m.cost_price, 0) as totalValue,
          DATE_FORMAT(s.updated_at, '%Y-%m-%d %H:%i:%s') as lastMoveDate
        FROM materials m
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN locations l ON s.location_id = l.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code, l.name
      `;
    } else if (reportType === 'value') {
      // 库存价值报表（字段名使用驼峰命名）
      query = `
        SELECT
          c.name as categoryName,
          COUNT(DISTINCT m.id) as materialCount,
          COALESCE(SUM(s.quantity), 0) as totalQuantity,
          COALESCE(SUM(s.quantity * m.cost_price), 0) as totalValue,
          COALESCE(AVG(m.cost_price), 0) as averagePrice
        FROM categories c
        LEFT JOIN materials m ON c.id = m.category_id
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        ${whereClause}
        GROUP BY c.id, c.name
        ORDER BY totalValue DESC
      `;
    } else if (reportType === 'period') {
      // 期间库存报表（字段名使用驼峰命名）
      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          u.name as unitName,
          m.cost_price as unitPrice,
          0 as beginningQuantity,
          0 as beginningValue,
          0 as inboundQuantity,
          0 as inboundValue,
          0 as outboundQuantity,
          0 as outboundValue,
          0 as endingQuantity,
          0 as endingValue,
          0 as turnoverRate,
          0 as turnoverDays
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code
      `;
    } else if (reportType === 'warning') {
      // 低库存预警报表
      query = `
        SELECT
          m.code as '物料编码',
          m.name as '物料名称',
          m.specs as '规格',
          c.name as '类别',
          COALESCE(stock_summary.total_quantity, 0) as '当前库存',
          u.name as '单位',
          m.min_stock as '安全库存',
          CASE
            WHEN COALESCE(stock_summary.total_quantity, 0) = 0 THEN '零库存'
            WHEN COALESCE(stock_summary.total_quantity, 0) < m.min_stock THEN '低库存'
            ELSE '正常'
          END as '库存状态'
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          GROUP BY material_id
        ) stock_summary ON m.id = stock_summary.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        HAVING COALESCE(stock_summary.total_quantity, 0) <= m.min_stock
        ORDER BY 当前库存 ASC, m.code
      `;
    }

    const [rows] = await connection.execute(query, params);
    reportData = rows;

    if (reportData.length === 0) {
      return ResponseHandler.error(res, '没有找到符合条件的数据', 'BAD_REQUEST', 400);
    }

    // 如果是期间库存报表，需要计算实际的期间数据
    if (reportType === 'period') {
      const periodMap = await calculatePeriodInventoryBatch(
        connection,
        reportData.map((row) => row.id),
        startDate,
        endDate,
        locationId
      );
      reportData = reportData.map((row) => {
        const { id, ...rest } = row;
        const periodData = periodMap.get(String(id)) || buildEmptyPeriodInventory();

        return {
          ...rest,
          期初数量: periodData.beginningQuantity,
          期初金额: periodData.beginningValue,
          本期收入数量: periodData.inboundQuantity,
          本期收入金额: periodData.inboundValue,
          本期发出数量: periodData.outboundQuantity,
          本期发出金额: periodData.outboundValue,
          期末数量: periodData.endingQuantity,
          期末金额: periodData.endingValue,
          库存周转率: periodData.turnoverRate,
          库存周转天数: periodData.turnoverDays,
        };
      });
    }

    // 创建工作簿和工作表
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();

    // 根据报表类型设置工作表名称
    let sheetName = '库存报表';
    switch (reportType) {
      case 'summary':
        sheetName = '库存汇总报表';
        break;
      case 'location':
        sheetName = '库存分布报表';
        break;
      case 'value':
        sheetName = '库存价值报表';
        break;
      case 'warning':
        sheetName = '低库存预警报表';
        break;
    }

    const worksheet = workbook.addWorksheet(sheetName);

    // 根据报表类型设置列
    const headers = Object.keys(reportData[0] || {});
    const colWidths =
      reportType === 'summary'
        ? [15, 30, 20, 15, 12, 8, 12, 15, 10, 12]
        : reportType === 'location'
          ? [15, 30, 20, 15, 15, 12, 8, 12, 15, 20]
          : reportType === 'value'
            ? [20, 12, 15, 18, 12]
            : [15, 30, 20, 15, 12, 8, 12, 10];

    worksheet.columns = headers.map((header, index) => ({
      header,
      key: header,
      width: colWidths[index] || 15,
    }));

    // 添加数据
    reportData.forEach((row) => {
      worksheet.addRow(row);
    });

    // 将工作簿写入缓冲区
    const buf = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    // 使用英文文件名避免编码问题
    let fileName = 'inventory_report.xlsx';
    switch (reportType) {
      case 'summary':
        fileName = 'inventory_summary_report.xlsx';
        break;
      case 'location':
        fileName = 'inventory_location_report.xlsx';
        break;
      case 'value':
        fileName = 'inventory_value_report.xlsx';
        break;
      case 'warning':
        fileName = 'inventory_warning_report.xlsx';
        break;
    }

    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    // 发送响应
    res.send(buf);
  } catch (error) {
    logger.error('导出库存报表失败:', error);
    ResponseHandler.error(res, '导出库存报表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 导出库存流水报表

const exportTransactionReport = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      startDate,
      endDate,
      materialName = '',
      transactionType = '',
      locationId = '',
    } = req.query;

    // 构建查询条件
    const conditions = [];
    const params = [];

    if (startDate && endDate) {
      conditions.push(
        'COALESCE(inventory_ledger.transaction_date, DATE(inventory_ledger.created_at)) BETWEEN ? AND ?'
      );
      params.push(startDate, endDate);
    }

    if (materialName) {
      conditions.push('(materials.name LIKE ? OR materials.code LIKE ?)');
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (transactionType) {
      conditions.push('inventory_ledger.transaction_type = ?');
      params.push(transactionType);
    }

    if (locationId) {
      conditions.push('inventory_ledger.location_id = ?');
      params.push(locationId);
    }

    await appendLedgerLocationScope(
      req,
      'inventory_ledger.location_id',
      locationId,
      conditions,
      params
    );

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    // 查询流水数据，无分页限制
    const [rawTransactions] = await connection.query(
      `SELECT
         inventory_ledger.reference_no,
         inventory_ledger.created_at,
         inventory_ledger.transaction_date,
         inventory_ledger.material_id,
         inventory_ledger.location_id,
         materials.code as material_code,
         materials.name as material_name,
         materials.specs,
         inventory_ledger.transaction_type,
         inventory_ledger.quantity,
         units.name as unit_name,
         locations.name as location_name,
         inventory_ledger.reference_type,
         CASE
          WHEN inventory_ledger.operator = 'system' THEN '系统'
          ELSE COALESCE(users.real_name, users.username, inventory_ledger.operator)
        END as operator,
         inventory_ledger.remark,
         inventory_ledger.before_quantity,
         inventory_ledger.after_quantity
       FROM inventory_ledger
       LEFT JOIN materials ON inventory_ledger.material_id = materials.id
       LEFT JOIN locations ON inventory_ledger.location_id = locations.id
       LEFT JOIN units ON inventory_ledger.unit_id = units.id
       LEFT JOIN users ON inventory_ledger.operator = users.username
       ${whereClause}
       ORDER BY COALESCE(inventory_ledger.transaction_date, DATE(inventory_ledger.created_at)) ASC, inventory_ledger.id ASC`,
      params
    );

    if (!rawTransactions || rawTransactions.length === 0) {
      return ResponseHandler.error(res, '未找到符合条件的流水记录', 'NOT_FOUND', 404);
    }

    // 按物料和位置分组，计算变动前后数量
    const materialLocationMap = {};
    for (const trans of rawTransactions) {
      const key = `${trans.material_id}_${trans.location_id}`;
      if (!materialLocationMap[key]) {
        materialLocationMap[key] = [];
      }
      materialLocationMap[key].push(trans);
    }

    // 计算每条记录的变动前后数量
    Object.values(materialLocationMap).forEach((records) => {
      let runningTotal = 0;
      for (const record of records) {
        // 设置变动前数量
        record.before_quantity = runningTotal;

        // 根据交易类型调整runningTotal
        if (record.transaction_type === 'inbound') {
          runningTotal += parseFloat(record.quantity);
        } else if (record.transaction_type === 'outbound') {
          runningTotal -= parseFloat(record.quantity);
        }

        // 设置变动后数量
        record.after_quantity = runningTotal;

        // 设置金额为0
        record.amount = 0;
      }
    });

    // 按原始顺序重新排序
    rawTransactions.sort(
      (a, b) =>
        new Date(a.transaction_date || a.created_at) - new Date(b.transaction_date || b.created_at)
    );

    // 格式化数据，添加中文标题
    const inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');
    const transactions = rawTransactions.map((t) => ({
      流水编号: t.reference_no,
      交易时间: new Date(t.created_at).toLocaleString(),
      物料编码: t.material_code,
      物料名称: t.material_name,
      规格: t.specs,
      流水类型:
        inventoryTypeMap[t.transaction_type] || getInventoryTransactionTypeText(t.transaction_type),
      数量: t.quantity,
      变动前数量: t.before_quantity,
      变动后数量: t.after_quantity,
      金额: t.amount,
      单位: t.unit_name,
      仓库位置: t.location_name,
      关联单据类型: t.reference_type,
      操作人: t.operator,
      备注: t.remark,
    }));

    // 创建工作簿和工作表
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('库存流水');

    // 设置列
    worksheet.columns = [
      { header: '流水编号', key: '流水编号', width: 15 },
      { header: '交易时间', key: '交易时间', width: 20 },
      { header: '物料编码', key: '物料编码', width: 15 },
      { header: '物料名称', key: '物料名称', width: 30 },
      { header: '规格', key: '规格', width: 20 },
      { header: '流水类型', key: '流水类型', width: 10 },
      { header: '数量', key: '数量', width: 10 },
      { header: '单位', key: '单位', width: 8 },
      { header: '仓库位置', key: '仓库位置', width: 15 },
      { header: '关联单据类型', key: '关联单据类型', width: 15 },
      { header: '操作人', key: '操作人', width: 10 },
      { header: '备注', key: '备注', width: 30 },
    ];

    // 添加数据
    transactions.forEach((row) => {
      worksheet.addRow(row);
    });

    // 将工作簿写入缓冲区
    const buf = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    // 使用最简单的固定文件名避免任何编码问题
    res.setHeader('Content-Disposition', 'attachment; filename="inventory_ledger.xlsx"');

    // 发送响应
    res.send(buf);
  } catch (error) {
    logger.error('导出库存流水报表失败:', error);
    ResponseHandler.error(res, '导出库存流水报表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  exportInventoryReport,
  exportTransactionReport,
};
