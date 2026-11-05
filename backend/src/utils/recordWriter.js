/** Share SQL construction while each caller retains its table and field policies. */
function createRecordWriter({ allowedTables, pickFields, db }) {
  const tables = new Set(allowedTables);
  const fieldsFor = (table, data, allowedFields, action) => {
    if (!tables.has(table)) throw new Error(`不允许的表名: ${table}`);
    const record = pickFields(data, allowedFields);
    const columns = Object.keys(record);
    if (!columns.length) throw new Error(`No fields to ${action}`);
    return { columns, values: columns.map((field) => record[field]) };
  };

  return {
    async insertRecord(table, data, allowedFields, connection = null) {
      const { columns, values } = fieldsFor(table, data, allowedFields, 'insert');
      const placeholders = columns.map(() => '?').join(', ');
      const sql = `INSERT INTO ${table} (${columns.map((field) => `\`${field}\``).join(', ')}) VALUES (${placeholders})`;
      if (connection) {
        const [result] = await connection.query(sql, values);
        return result;
      }
      return db.query(sql, values);
    },
    async updateRecord(table, data, id, allowedFields) {
      const { columns, values } = fieldsFor(table, data, allowedFields, 'update');
      const assignments = columns.map((field) => `\`${field}\` = ?`).join(', ');
      await db.query(`UPDATE ${table} SET ${assignments} WHERE id = ?`, [...values, id]);
    },
  };
}

module.exports = { createRecordWriter };
