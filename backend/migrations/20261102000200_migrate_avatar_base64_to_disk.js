/**
 * Convert legacy inline avatars before narrowing the database column.
 * Each row is committed independently so an interrupted migration can resume.
 */
const { saveBase64ImageToDisk, cleanupDiskImage } = require('../src/utils/imageStorage');

exports.config = { transaction: false };

exports.up = async function up(knex) {
  let afterId = 0;
  while (true) {
    const rows = await knex('users')
      .select('id')
      .where('id', '>', afterId)
      .where('avatar', 'like', 'data:image/%')
      .orderBy('id')
      .limit(100);
    if (!rows.length) break;

    for (const { id } of rows) {
      let savedAvatar;
      let rowWriteCompleted = false;
      try {
        await knex.transaction(async (trx) => {
          const row = await trx('users').select('avatar').where('id', id).forUpdate().first();
          if (!row?.avatar?.startsWith('data:image/')) return;
          // Validation or disk errors stop the migration. Never swallow an error
          // and then truncate an unconverted Base64 value with ALTER TABLE.
          savedAvatar = await saveBase64ImageToDisk(row.avatar);
          await trx('users').where('id', id).update({ avatar: savedAvatar });
          rowWriteCompleted = true;
          // Keep the file if commit acknowledgement is lost: its path may already
          // be committed. A later retry only processes remaining inline values.
        });
      } catch (error) {
        if (savedAvatar && !rowWriteCompleted) await cleanupDiskImage(savedAvatar);
        throw error;
      }
      afterId = id;
    }
  }

  const oversized = await knex('users')
    .select('id')
    .whereRaw('CHAR_LENGTH(avatar) > ?', [255])
    .first();
  if (oversized) {
    throw new Error(`用户 ${oversized.id} 的头像路径超过 255 字符，迁移已停止以保留原始数据`);
  }
  await knex.raw(`
    ALTER TABLE users
    MODIFY COLUMN avatar VARCHAR(255) NULL COMMENT '用户头像文件路径'
  `);
};

exports.down = async function down(knex) {
  // Existing disk references remain valid when returning to the wider column.
  await knex.raw(`
    ALTER TABLE users
    MODIFY COLUMN avatar LONGTEXT NULL COMMENT '用户头像'
  `);
};
