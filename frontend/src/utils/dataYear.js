import { computed, ref } from 'vue';
import { clearAllRequestCaches } from '@/utils/requestOptimizer';

export const DATA_YEAR_STORAGE_KEY = 'erp_data_year';
export const ALL_DATA_YEARS = 'all';
export const MIN_DATA_YEAR = 2000;
export const MAX_DATA_YEAR = 2100;
const EARLIEST_DEFAULT_HISTORY_YEAR = 2021;

export function getCurrentCalendarYear() {
  return new Date().getFullYear();
}

export function normalizeDataYear(value, fallback = String(getCurrentCalendarYear())) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim().toLowerCase();
  if (text === ALL_DATA_YEARS) return ALL_DATA_YEARS;
  if (/^\d{4}$/.test(text)) {
    const num = Number.parseInt(text, 10);
    if (num >= MIN_DATA_YEAR && num <= MAX_DATA_YEAR) {
      return String(num);
    }
  }
  return fallback;
}

function readStoredDataYear() {
  const defaultYear = String(getCurrentCalendarYear());
  if (typeof window === 'undefined') return defaultYear;
  try {
    const raw = window.sessionStorage?.getItem(DATA_YEAR_STORAGE_KEY);
    return normalizeDataYear(raw, defaultYear);
  } catch {
    return defaultYear;
  }
}

function writeStoredDataYear(value) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage?.setItem(DATA_YEAR_STORAGE_KEY, value);
  } catch {
    // 隐私模式或存储受限时静默退化为内存态
  }
}

export const selectedDataYear = ref(readStoredDataYear());

export const isAllDataYears = computed(() => selectedDataYear.value === ALL_DATA_YEARS);

export const isCurrentDataYear = computed(
  () => selectedDataYear.value === String(getCurrentCalendarYear())
);

export const dataYearLabel = computed(() =>
  selectedDataYear.value === ALL_DATA_YEARS ? '全部年度' : `${selectedDataYear.value}年`
);

export function getAvailableDataYears() {
  const current = getCurrentCalendarYear();
  const minYear = Math.min(EARLIEST_DEFAULT_HISTORY_YEAR, current - 5);
  const years = [];
  for (let y = current; y >= minYear; y -= 1) {
    years.push(String(y));
  }
  return years;
}

export function getActiveDataYearHeader() {
  return normalizeDataYear(selectedDataYear.value, String(getCurrentCalendarYear()));
}

export function setDataYear(nextValue) {
  const normalized = normalizeDataYear(nextValue, String(getCurrentCalendarYear()));
  if (normalized === selectedDataYear.value) {
    return normalized;
  }
  selectedDataYear.value = normalized;
  writeStoredDataYear(normalized);
  clearAllRequestCaches();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('erp:data-year-changed', { detail: { year: normalized } })
    );
  }
  return normalized;
}

export function resetDataYearToCurrent() {
  return setDataYear(String(getCurrentCalendarYear()));
}
