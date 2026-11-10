import { getCurrentInstance, watch } from 'vue';

const keys = ['keyword', 'search', 'status', 'operator', 'taskId', 'startDate', 'endDate', 'page', 'pageSize',
  'orderNo', 'receiptNo', 'requisitionNo', 'locationId', 'supplierId', 'customerId', 'stockStatus', 'materialCode'];
const scalar = value => Array.isArray(value) ? value[0] : value;
const text = value => ['string', 'number'].includes(typeof scalar(value)) ? String(scalar(value)).trim().slice(0, 200) : '';
const integer = (value, maximum) => {
  const parsed = Number(text(value));
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : undefined;
};

export function readAiBusinessHandoff(query = {}) {
  query = query || {};
  return {
    active: keys.some(key => Object.hasOwn(query, key)),
    keyword: text(query.keyword || query.search || query.orderNo || query.receiptNo || query.requisitionNo),
    status: text(query.status), operator: text(query.operator), taskId: text(query.taskId),
    startDate: text(query.startDate), endDate: text(query.endDate),
    dateRange: query.startDate || query.endDate ? [text(query.startDate), text(query.endDate)] : [],
    page: integer(query.page, 1000000) || 1, pageSize: integer(query.pageSize, 100),
    locationId: text(query.locationId), supplierId: text(query.supplierId), customerId: text(query.customerId),
    stockStatus: text(query.stockStatus),
    materialCode: text(query.materialCode),
  };
}

/** Initialize once, then apply same-page route changes; manual filters remain owned by the page. */
export function useAiBusinessHandoff(apply, providedRoute) {
  const router = getCurrentInstance()?.appContext.config.globalProperties.$router;
  const currentRoute = () => providedRoute || router?.currentRoute?.value;
  const path = currentRoute()?.path;
  if (!path) return;
  let previous = readAiBusinessHandoff(currentRoute()?.query);
  if (previous.active) apply(previous, false);
  watch(() => [currentRoute()?.path, currentRoute()?.query], () => {
    if (currentRoute()?.path !== path) return;
    const next = readAiBusinessHandoff(currentRoute()?.query);
    if ((!next.active && !previous.active) || JSON.stringify(next) === JSON.stringify(previous)) return;
    previous = next;
    apply(next, true);
  }, { deep: true, flush: 'post' });
}
