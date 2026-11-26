const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const { softDelete } = require('../utils/softDelete');
const { paymentTerm, simpleInput, status: enabledStatus } = require('./masterDataInput');
const masterDataCodeTransaction = require('./masterDataCodeTransaction');
const { getCustomerStatusValues } = require('./customerStatusStorage');
const financeCache = require('../utils/finance/financeCache');

function customerRecord(row) {
  return row?.status === undefined ? row : { ...row, status: enabledStatus(row.status) };
}

async function customerStorageStatus(value) {
  const values = await getCustomerStatusValues();
  return enabledStatus(value) === 1 ? values.active : values.inactive;
}

const customerService = {
  async getAllCustomers(page = 1, pageSize = 10, filters = {}) {
    try {
      const safePage = Math.max(1, parseInt(page, 10) || 1);
      const noPagination = pageSize === null || pageSize === undefined;
      // 下拉选项可能需要较多记录；上限 500，全量时 pageSize=null
      const safePageSize = noPagination
        ? null
        : Math.max(1, Math.min(500, parseInt(pageSize, 10) || 10));
      const offset = noPagination ? 0 : (safePage - 1) * safePageSize;
      let whereClause = 'deleted_at IS NULL';
      const params = [];

      if (filters.code) {
        whereClause += ' AND code LIKE ?';
        params.push(`%${filters.code}%`);
      }
      if (filters.name) {
        whereClause += ' AND name LIKE ?';
        params.push(`%${filters.name}%`);
      }
      if (filters.customer_type) {
        whereClause += ' AND customer_type = ?';
        params.push(filters.customer_type);
      }
      // 通用搜索：编码 / 名称 / 联系人
      if (filters.search) {
        whereClause += ' AND (name LIKE ? OR code LIKE ? OR contact_person LIKE ?)';
        const like = `%${filters.search}%`;
        params.push(like, like, like);
      }
      if (filters.status !== undefined && filters.status !== '') {
        whereClause += ' AND status = ?';
        params.push(await customerStorageStatus(filters.status));
      }

      // 获取总记录数
      const [countResult] = await pool.query(
        `SELECT COUNT(*) as total FROM customers WHERE ${whereClause}`,
        params
      );
      const total = countResult[0].total;

      // 获取分页数据
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
      const listQuery = noPagination
        ? `SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE ${whereClause} ORDER BY id DESC`
        : `SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE ${whereClause} ORDER BY id DESC LIMIT ${safePageSize} OFFSET ${offset}`;
      const [rows] = await pool.query(listQuery, params);

      return {
        items: rows.map(customerRecord),
        total,
        page,
        pageSize: noPagination ? rows.length : safePageSize,
      };
    } catch (error) {
      logger.error('获取客户列表失败:', error);
      throw error;
    }
  },

  async getCustomerById(id) {
    try {
      const [rows] = await pool.query(
        'SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      return customerRecord(rows[0]);
    } catch (error) {
      logger.error(`获取客户详情失败 (ID: ${id}):`, error);
      throw error;
    }
  },

  async createCustomer(data) {
    try {
      data = simpleInput(data, true);
      const {
        code,
        name,
        contact_person,
        contact_phone,
        email,
        address,
        status,
        remark,
        customer_type = 'direct',
        credit_limit = 0,
        payment_term_days,
      } = data;
      const termDays =
        payment_term_days != null && payment_term_days !== '' ? paymentTerm(payment_term_days) : 30;
      // 契约：入参只认 contact_phone；库内 phone 为历史冗余列，写入点唯一镜像
      const phoneCanonical = contact_phone || null;
      const storageStatus = await customerStorageStatus(status);

      const now = new Date();
      const prefix = `KH${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}`;
      const created = await masterDataCodeTransaction(
        { table: 'customers', prefix, width: 4, providedCode: code },
        async (connection, customerCode) => {
          const sql = `
        INSERT INTO customers
        (code, name, contact_person, contact_phone, phone, email, address, status, remark, customer_type, credit_limit, payment_term_days)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
          const [result] = await connection.query(sql, [
            customerCode,
            name,
            contact_person || null,
            phoneCanonical,
            phoneCanonical,
            email || null,
            address || null,
            storageStatus,
            remark || null,
            customer_type || 'direct',
            credit_limit || 0,
            termDays,
          ]);

          // 获取插入的完整记录
          const [newCustomer] = await connection.query(
            'SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE id = ? AND deleted_at IS NULL',
            [result.insertId]
          );
          return customerRecord(newCustomer[0]);
        }
      );
      await financeCache.invalidateEntryOptions();
      return created;
    } catch (error) {
      logger.error('创建客户失败:', error);
      throw error;
    }
  },

  async updateCustomer(id, data) {
    try {
      data = simpleInput(data);
      // 验证客户是否存在
      const [existing] = await pool.query(
        'SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      if (!existing || existing.length === 0) {
        throw new Error('客户不存在');
      }

      // 入参只认 contact_phone；同步镜像到 phone 列
      const phoneCanonical = data.contact_phone !== undefined ? data.contact_phone : undefined;

      // 定义允许更新的字段及其值
      const validFields = {
        code: data.code,
        name: data.name,
        contact_person: data.contact_person,
        contact_phone: phoneCanonical,
        phone: phoneCanonical,
        email: data.email,
        address: data.address,
        status:
          data.status === undefined || data.status === ''
            ? undefined
            : await customerStorageStatus(data.status),
        remark: data.remark,
        customer_type: data.customer_type,
        credit_limit: data.credit_limit === undefined ? undefined : data.credit_limit || 0,
        payment_term_days:
          data.payment_term_days !== undefined &&
          data.payment_term_days !== null &&
          data.payment_term_days !== ''
            ? paymentTerm(data.payment_term_days)
            : data.payment_term_days === null
              ? null
              : undefined,
      };

      // 过滤掉未定义的字段
      const updateFields = Object.entries(validFields)
        .filter(([_, value]) => value !== undefined)
        .reduce((acc, [key, value]) => {
          acc[key] = value;
          return acc;
        }, {});

      if (Object.keys(updateFields).length === 0) {
        return customerRecord(existing[0]);
      }

      // 构建 SQL 更新语句
      const fields = Object.keys(updateFields)
        .map((key) => `${key} = ?`)
        .join(', ');
      const values = [...Object.values(updateFields), id];

      // 执行更新
      await pool.query(
        `UPDATE customers SET ${fields} WHERE id = ? AND deleted_at IS NULL`,
        values
      );

      // 获取并返回更新后的完整数据
      const [updated] = await pool.query(
        'SELECT id, code, name, contact_person, phone, email, address, credit_limit, status, payment_term_days, created_at, updated_at, contact_phone, remark, customer_type, deleted_at FROM customers WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      await financeCache.invalidateEntryOptions();
      return customerRecord(updated[0]);
    } catch (error) {
      logger.error('更新客户失败:', error);
      throw error;
    }
  },

  async deleteCustomer(id) {
    try {
      // 检查是否有关联的销售订单
      const [orders] = await pool.query(
        'SELECT COUNT(*) as count FROM sales_orders WHERE customer_id = ? AND deleted_at IS NULL',
        [id]
      );
      if (orders[0].count > 0) {
        throw new Error('该客户有关联的销售订单，不能删除');
      }

      const [[invoices]] = await pool.query(
        `SELECT
           (SELECT COUNT(*) FROM ar_invoices WHERE customer_id = ?) AS count,
           EXISTS(SELECT 1 FROM sales_quotations WHERE customer_id = ? AND deleted_at IS NULL) AS has_quotation,
           EXISTS(
             SELECT 1
               FROM sales_returns sr
               INNER JOIN sales_orders so ON sr.order_id = so.id
              WHERE sr.deleted_at IS NULL AND so.customer_id = ?
           ) AS has_return,
           EXISTS(
             SELECT 1
               FROM sales_exchanges se
               INNER JOIN sales_orders so ON se.order_id = so.id
              WHERE se.deleted_at IS NULL AND so.customer_id = ?
           ) AS has_exchange,
           EXISTS(SELECT 1 FROM packing_lists WHERE customer_id = ? AND deleted_at IS NULL) AS has_packing`,
        [id, id, id, id, id]
      );
      if (Number(invoices.count) > 0) throw new Error('该客户有关联的应收发票，不能删除');
      if (Number(invoices.has_quotation) > 0) throw new Error('该客户有关联的销售报价单，不能删除');
      if (Number(invoices.has_return) > 0) throw new Error('该客户有关联的销售退货单，不能删除');
      if (Number(invoices.has_exchange) > 0) throw new Error('该客户有关联的销售换货单，不能删除');
      if (Number(invoices.has_packing) > 0) throw new Error('该客户有关联的销售装箱单，不能删除');

      // ✅ 软删除替代硬删除
      await softDelete(pool, 'customers', 'id', id);
      await financeCache.invalidateEntryOptions();
      return true;
    } catch (error) {
      logger.error('删除客户失败:', error);
      throw error;
    }
  },

  // 获取客户统计数据（避免全量加载）
  async getCustomerStats() {
    try {
      const values = await getCustomerStatusValues();
      const [rows] = await pool.query(
        `
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) as inactive,
          COALESCE(SUM(credit_limit), 0) as totalCredit
        FROM customers
        WHERE deleted_at IS NULL
      `,
        [values.active, values.inactive]
      );
      return rows[0];
    } catch (error) {
      logger.error('获取客户统计失败:', error);
      throw error;
    }
  },

  // ========== 统一命名别名 - 保持向后兼容 ==========
  getAll(page = 1, pageSize = 10, filters = {}) {
    return this.getAllCustomers(page, pageSize, filters);
  },
  getById(id) {
    return this.getCustomerById(id);
  },
  create(data) {
    return this.createCustomer(data);
  },
  update(id, data) {
    return this.updateCustomer(id, data);
  },
  delete(id) {
    return this.deleteCustomer(id);
  },
};

module.exports = customerService;
