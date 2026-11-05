const { ensureCoreMenus } = require('../src/bootstrap/menus');

exports.up = async function up(knex) {
  // The route is the navigation identity. Different voucher editors share an
  // authority but must each exist, including upgrades from incomplete catalogs.
  await ensureCoreMenus(knex);
};

exports.down = async function down() {
  // Navigation may now carry user configuration and role bindings. Keep its
  // identities and assignments rather than deleting user-owned data on rollback.
};
