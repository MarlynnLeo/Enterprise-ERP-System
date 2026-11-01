const { pool } = require('../../../config/db');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { parsePagination } = require('../../../utils/safePagination');
const { logger } = require('../../../utils/logger');

async function getPartyOptions(req, res) {
  const { invoiceType, keyword = '' } = req.query;
  if (!['进项', '销项'].includes(invoiceType) || typeof keyword !== 'string') {
    return ResponseHandler.validationError(res, '请选择进项或销项发票及有效搜索条件');
  }
  const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
    maxPageSize: 100,
  });
  if (!Number.isSafeInteger(pagination.offset))
    return ResponseHandler.validationError(res, '页码无效');
  // Table names are selected from this fixed business mapping; user text is bound below.
  const table = invoiceType === '进项' ? 'suppliers' : 'customers';
  const search = keyword.trim().slice(0, 100);
  const where =
    'deleted_at IS NULL AND status = 1' + (search ? ' AND (code LIKE ? OR name LIKE ?)' : '');
  const params = search ? [`%${search}%`, `%${search}%`] : [];
  try {
    const [[count]] = await pool.query(
      `SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`,
      params
    );
    const [rows] = await pool.query(
      `SELECT id, code, name FROM ${table} WHERE ${where} ORDER BY name, id LIMIT ${pagination.pageSize} OFFSET ${pagination.offset}`,
      params
    );
    // Master data has no tax-number column. The invoice form records that separately.
    const options = rows.map(({ id, code, name }) => ({ id, code, name, taxNumber: null }));
    return ResponseHandler.paginated(
      res,
      options,
      Number(count.total),
      pagination.page,
      pagination.pageSize
    );
  } catch (error) {
    logger.error('获取税票往来单位选项失败:', error);
    return ResponseHandler.error(res, '获取税票往来单位选项失败', 'SERVER_ERROR', 500, error);
  }
}

module.exports = { getPartyOptions };
