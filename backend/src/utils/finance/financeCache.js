'use strict';

const appCache = require('../appCache');

const KEYS = {
  ACCOUNT_OPTIONS: 'finance:accounts:options:v1',
  ENTRY_OPTIONS: 'finance:entries:options:v1',
  SETTINGS_OPTIONS: 'finance:settings:business_options:v2',
  PERIODS_PREFIX: 'finance:periods:',
  DASHBOARD_PREFIX: 'finance:dashboard:',
  AGING_PREFIX: 'finance:aging:',
};

const TTL = {
  ACCOUNT_OPTIONS: 300,
  ENTRY_OPTIONS: 120,
  SETTINGS_OPTIONS: 300,
  PERIODS: 120,
  DASHBOARD: 45,
  AGING: 30,
};

function stableSerialize(obj = {}) {
  const entries = Object.entries(obj)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function buildPeriodsKey(query = {}, dataYear = 'default') {
  return `${KEYS.PERIODS_PREFIX}${dataYear || 'default'}:${stableSerialize(query)}`;
}

function buildDashboardKey(startDate, endDate, dataYear = 'default') {
  return `${KEYS.DASHBOARD_PREFIX}${dataYear || 'default'}:${startDate || ''}:${endDate || ''}`;
}

function buildAgingKey(kind, params = {}) {
  const year = params.dataYear || 'default';
  const rest = { ...params };
  delete rest.dataYear;
  return `${KEYS.AGING_PREFIX}${kind}:${year}:${stableSerialize(rest)}`;
}

async function safeDelete(fn) {
  try {
    await fn();
  } catch {
    // 缓存清理失败不阻断核心财务写事务
  }
}

async function getOrSet(key, fetchFn, ttlSeconds) {
  return appCache.getOrSet(key, fetchFn, ttlSeconds);
}

function getRequestDataYear(req) {
  return appCache.getRequestDataYear(req);
}

async function invalidateDashboard() {
  await safeDelete(() => appCache.deleteByPrefix(KEYS.DASHBOARD_PREFIX));
}

async function invalidateAccounts() {
  await safeDelete(() =>
    Promise.all([
      appCache.del(KEYS.ACCOUNT_OPTIONS),
      appCache.del(KEYS.ENTRY_OPTIONS),
      appCache.deleteByPrefix(KEYS.DASHBOARD_PREFIX),
    ])
  );
}

async function invalidatePeriods() {
  await safeDelete(() =>
    Promise.all([
      appCache.deleteByPrefix(KEYS.PERIODS_PREFIX),
      appCache.deleteByPrefix(KEYS.DASHBOARD_PREFIX),
    ])
  );
}

async function invalidateEntryOptions() {
  await safeDelete(() => appCache.del(KEYS.ENTRY_OPTIONS));
}

async function invalidateSettings() {
  await safeDelete(() =>
    Promise.all([
      appCache.del(KEYS.SETTINGS_OPTIONS),
      appCache.del(KEYS.ENTRY_OPTIONS),
      appCache.deleteByPrefix(KEYS.DASHBOARD_PREFIX),
    ])
  );
}

async function invalidateAging(kind = null) {
  const agingPrefix = kind ? `${KEYS.AGING_PREFIX}${kind}:` : KEYS.AGING_PREFIX;
  await safeDelete(() =>
    Promise.all([
      appCache.deleteByPrefix(agingPrefix),
      appCache.deleteByPrefix(KEYS.DASHBOARD_PREFIX),
    ])
  );
}

module.exports = {
  KEYS,
  TTL,
  getOrSet,
  getRequestDataYear,
  buildPeriodsKey,
  buildDashboardKey,
  buildAgingKey,
  invalidateAccounts,
  invalidatePeriods,
  invalidateEntryOptions,
  invalidateSettings,
  invalidateDashboard,
  invalidateAging,
};
