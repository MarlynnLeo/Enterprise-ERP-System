/**
 * Excel导入导出工具类
 * @description 提供统一的Excel导入导出功能
 * @date 2025-11-24
 */

const ExcelJS = require('exceljs');
const { logger } = require('./logger');

const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/;
const PURE_SIGNED_NUMBER_PATTERN = /^[+-]?\d+(?:\.\d+)?$/;
const DEFAULT_MAX_IMPORT_ROWS = 20000;
const parsedMaxExportRows = Number.parseInt(process.env.EXCEL_MAX_EXPORT_ROWS || '', 10);
const DEFAULT_MAX_EXPORT_ROWS =
  Number.isInteger(parsedMaxExportRows) && parsedMaxExportRows > 0 ? parsedMaxExportRows : 50000;

function sanitizeSpreadsheetValue(value) {
  if (typeof value !== 'string') {
    return value;
  }
  if (FORMULA_PREFIX_PATTERN.test(value) && !PURE_SIGNED_NUMBER_PATTERN.test(value.trim())) {
    return `'${value}`;
  }
  return value;
}

function sanitizeRowForExport(row) {
  if (Array.isArray(row)) {
    return row.map((cell) => sanitizeSpreadsheetValue(cell));
  }
  if (row && typeof row === 'object' && !(row instanceof Date)) {
    const safeRow = {};
    for (const key of Object.keys(row)) {
      safeRow[key] = sanitizeSpreadsheetValue(row[key]);
    }
    return safeRow;
  }
  return sanitizeSpreadsheetValue(row);
}

function extractExcelCellValue(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return rawValue;
  }
  if (typeof rawValue !== 'object' || rawValue instanceof Date) {
    return rawValue;
  }
  if (Array.isArray(rawValue.richText)) {
    return rawValue.richText.map((segment) => segment?.text || '').join('');
  }
  if ('formula' in rawValue || 'sharedFormula' in rawValue) {
    if (rawValue.result && typeof rawValue.result === 'object' && 'error' in rawValue.result) {
      return null;
    }
    return rawValue.result !== undefined ? extractExcelCellValue(rawValue.result) : '';
  }
  if ('hyperlink' in rawValue && 'text' in rawValue) {
    return extractExcelCellValue(rawValue.text) ?? rawValue.hyperlink;
  }
  if ('error' in rawValue) {
    return null;
  }
  return rawValue;
}

class ExcelHelper {
  static sanitizeSpreadsheetValue(value) {
    return sanitizeSpreadsheetValue(value);
  }

  static sanitizeRowForExport(row) {
    return sanitizeRowForExport(row);
  }

  static getMaxExportRows(override) {
    return Number.isInteger(override) && override > 0 ? override : DEFAULT_MAX_EXPORT_ROWS;
  }

  /**
   * 生成Excel模板
   * @param {Array} columns - 列定义 [{header: '列名', key: 'key', width: 15}]
   * @param {Array} templateRows - 模板行（可选）
   * @param {String} sheetName - 工作表名称
   * @returns {ExcelJS.Workbook}
   */
  static createTemplate(columns, templateRows = [], sheetName = 'Sheet1') {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(sheetName);

    // 设置列
    worksheet.columns = columns;

    // 设置表头样式
    worksheet.getRow(1).font = { bold: true, size: 12 };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' },
    };
    worksheet.getRow(1).font.color = { argb: 'FFFFFFFF' };
    worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(1).height = 25;

    // 添加示例数据
    if (templateRows.length > 0) {
      worksheet.addRows(templateRows.map((row) => sanitizeRowForExport(row)));

      // 设置示例数据样式
      for (let i = 2; i <= templateRows.length + 1; i++) {
        worksheet.getRow(i).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF2F2F2' },
        };
      }
    }

    // 冻结首行
    worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];

    return workbook;
  }

  /**
   * 导出数据到Excel
   * @param {Array} data - 要导出的数据
   * @param {Array} columns - 列定义
   * @param {String} sheetName - 工作表名称
   * @returns {ExcelJS.Workbook}
   */
  static exportData(data, columns, sheetName = 'Data') {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(sheetName);

    // 设置列
    worksheet.columns = columns;

    // 设置表头样式
    worksheet.getRow(1).font = { bold: true, size: 12 };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' },
    };
    worksheet.getRow(1).font.color = { argb: 'FFFFFFFF' };
    worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(1).height = 25;

    // 添加数据（对首字符公式注入进行转义保护，保留纯正负数）
    const safeRows = (Array.isArray(data) ? data : []).map((row) => sanitizeRowForExport(row));
    worksheet.addRows(safeRows);

    // 设置数据行样式（斑马纹）
    for (let i = 2; i <= safeRows.length + 1; i++) {
      if (i % 2 === 0) {
        worksheet.getRow(i).fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF9F9F9' },
        };
      }
    }

    // 冻结首行
    worksheet.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }];

    return workbook;
  }

  /**
   * 流式导出数据到 Excel（使用 ExcelJS.stream.xlsx.WorkbookWriter 直接写入响应/可写流，降低内存占用）
   * @param {import('stream').Writable} stream
   * @param {Array} data
   * @param {Array} columns
   * @param {String} sheetName
   * @param {Object} options - { maxRows, zebraStripes }
   */
  static async streamExport(stream, data, columns, sheetName = 'Data', options = {}) {
    const rows = Array.isArray(data) ? data : [];
    const maxRows = ExcelHelper.getMaxExportRows(options?.maxRows);
    if (rows.length > maxRows) {
      const error = new Error(`导出数据行数超过最大限制 (${maxRows} 行)，请缩小筛选范围后重试`);
      error.statusCode = 400;
      throw error;
    }

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream,
      useStyles: true,
      useSharedStrings: true,
    });
    const worksheet = workbook.addWorksheet(sheetName, {
      views: [{ state: 'frozen', xSplit: 0, ySplit: 1 }],
    });
    worksheet.columns = columns;

    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 25;
    headerRow.commit();

    const zebraStripes = options?.zebraStripes !== false;
    for (let i = 0; i < rows.length; i += 1) {
      const safeRow = sanitizeRowForExport(rows[i]);
      const row = worksheet.addRow(safeRow);
      if (zebraStripes && i % 2 === 0) {
        row.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF9F9F9' },
        };
      }
      row.commit();
    }

    worksheet.commit();
    await workbook.commit();
    return workbook;
  }

  /**
   * 从Excel文件读取数据
   * @param {Buffer} fileBuffer - 文件Buffer
   * @param {Number} sheetIndex - 工作表索引（默认第一个）
   * @param {Object} options - 可选参数 { maxRows }
   * @returns {Promise<Array>} 返回数据数组
   */
  static async readExcel(fileBuffer, sheetIndex = 0, options = {}) {
    try {
      const maxRows =
        Number.isInteger(options?.maxRows) && options.maxRows > 0
          ? options.maxRows
          : DEFAULT_MAX_IMPORT_ROWS;

      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(fileBuffer);

      const worksheet = workbook.worksheets[sheetIndex];
      if (!worksheet) {
        throw new Error('工作表不存在');
      }

      const data = [];
      const headers = [];

      // 读取表头（第一行）
      worksheet.getRow(1).eachCell((cell, colNumber) => {
        const extractedHeader = extractExcelCellValue(cell.value);
        headers[colNumber - 1] =
          extractedHeader !== null && extractedHeader !== undefined
            ? String(extractedHeader).trim()
            : '';
      });

      // 读取数据行（从第二行开始）
      worksheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return; // 跳过表头

        const rowData = {};
        row.eachCell((cell, colNumber) => {
          const header = headers[colNumber - 1];
          if (header) {
            rowData[header] = extractExcelCellValue(cell.value);
          }
        });

        // 只添加非空行
        if (Object.keys(rowData).length > 0) {
          if (data.length >= maxRows) {
            throw new Error(`导入数据行数超过最大限制 (${maxRows} 行)`);
          }
          data.push(rowData);
        }
      });

      return data;
    } catch (error) {
      logger.error('读取Excel文件失败:', error);
      throw new Error(`读取Excel文件失败: ${error.message}`, { cause: error });
    }
  }
}

module.exports = ExcelHelper;
