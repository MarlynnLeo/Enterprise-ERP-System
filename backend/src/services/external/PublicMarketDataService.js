/**
 * PublicMarketDataService
 * 基于 public-apis 生态中的免费公开接口，多源故障转移：
 * - 天气: Open-Meteo（public-apis / Weather）
 * - 汇率: open.er-api · Frankfurter · VATComply · fawazahmed0 currency-api
 * - 金属: 金/银现货（gold-api）→ Yahoo 期货；铝/铜 Yahoo 期货；再按 USD/CNY 折算
 *
 * 设计：任一源失败自动试下一源；全部失败抛错由上层回退缓存/配置价。
 */

const { httpGet, httpPost } = require('../../utils/httpClient');
const querystring = require('querystring');
const { logger } = require('../../utils/logger');

const DEFAULT_TIMEOUT = 8000;
const UA = { 'User-Agent': 'KACON-ERP/1.0 (public market data client)' };

async function getJson(url, params, timeout = DEFAULT_TIMEOUT) {
  const response = await httpGet(url, {
    params,
    timeout,
    retries: 1,
    headers: UA,
  });
  if (response.status && (response.status < 200 || response.status >= 300)) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  if (typeof response.data === 'string' && response.data.trim().startsWith('<')) {
    throw new Error(`Non-JSON HTML response from ${url}`);
  }
  return response.data;
}

// ==================== 汇率（USD → CNY 等） ====================

const FX_SOURCES = [
  {
    name: 'open.er-api.com',
    // public-apis 相关 Free ExchangeRate-API open endpoint（按日更新，比 ECB T-1 更贴近当天）
    async fetch(base, quote) {
      const data = await getJson(`https://open.er-api.com/v6/latest/${base.toUpperCase()}`);
      if (data?.result !== 'success') throw new Error(data?.['error-type'] || 'er-api fail');
      const rate = data?.rates?.[quote.toUpperCase()];
      if (!Number.isFinite(Number(rate))) throw new Error('no rate');
      return { rate: Number(rate), date: data.time_last_update_utc, source: 'open.er-api.com' };
    },
  },
  {
    name: 'frankfurter.dev',
    // public-apis: Frankfurter
    async fetch(base, quote) {
      const data = await getJson('https://api.frankfurter.dev/v1/latest', {
        base: base.toUpperCase(),
        symbols: quote.toUpperCase(),
      });
      const rate = data?.rates?.[quote.toUpperCase()];
      if (!Number.isFinite(Number(rate))) throw new Error('no rate');
      return { rate: Number(rate), date: data.date, source: 'frankfurter.dev' };
    },
  },
  {
    name: 'vatcomply.com',
    // public-apis: VATComply.com
    async fetch(base, quote) {
      const data = await getJson('https://api.vatcomply.com/rates', { base: base.toUpperCase() });
      const rate = data?.rates?.[quote.toUpperCase()];
      if (!Number.isFinite(Number(rate))) throw new Error('no rate');
      return { rate: Number(rate), date: data.date, source: 'vatcomply.com' };
    },
  },
  {
    name: 'fawazahmed0/currency-api',
    // public-apis: Currency-api (fawazahmed0)
    async fetch(base, quote) {
      const b = base.toLowerCase();
      const q = quote.toLowerCase();
      const data = await getJson(
        `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${b}.json`
      );
      const rate = data?.[b]?.[q];
      if (!Number.isFinite(Number(rate))) throw new Error('no rate');
      return { rate: Number(rate), date: data.date, source: 'fawazahmed0/currency-api' };
    },
  },
];

/**
 * @param {string} [base='USD']
 * @param {string} [quote='CNY']
 * @returns {Promise<{rate:number,date?:string,source:string}>}
 */
async function fetchExchangeRate(base = 'USD', quote = 'CNY') {
  const normalizedBase = typeof base === 'string' ? base.trim().toUpperCase() : '';
  const normalizedQuote = typeof quote === 'string' ? quote.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(normalizedBase) || !/^[A-Z]{3}$/.test(normalizedQuote)) {
    throw Object.assign(new Error('Invalid currency code: from/to must match /^[A-Z]{3}$/'), {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  }
  const errors = [];
  for (const src of FX_SOURCES) {
    try {
      const result = await src.fetch(normalizedBase, normalizedQuote);
      logger.info(
        `[PublicMarket] FX ${normalizedBase}/${normalizedQuote}=${result.rate} via ${result.source}`
      );
      return result;
    } catch (error) {
      errors.push(`${src.name}: ${error.message}`);
      logger.warn(`[PublicMarket] FX source failed ${src.name}: ${error.message}`);
    }
  }
  throw new Error(`All FX sources failed: ${errors.join(' | ')}`);
}

// ==================== 国内官方与权威现货行情源 ====================

/**
 * 1. 长江有色金属网现货行情：铜、银
 * 来源: https://www.ccmn.cn/cjxh.shtml
 */
async function fetchCcmnPrices() {
  const postData = querystring.stringify({
    marketVmid: '40288092327140f601327141c0560001', // 长江现货
  });

  const response = await httpPost(
    'https://www.ccmn.cn/shop/historyData/getCorpStmarketPriceList',
    postData,
    {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': UA['User-Agent'],
        'X-Requested-With': 'XMLHttpRequest',
        Referer: 'https://www.ccmn.cn/cjxh.shtml',
      },
      timeout: 10000,
      retries: 1,
    }
  );

  const json = typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
  if (!json?.success || !Array.isArray(json?.body?.priceList)) {
    throw new Error('长江有色网返回数据结构异常');
  }

  const list = json.body.priceList;
  const copperItem = list.find(
    (item) => item.productSortName === '1#铜' || item.productSortName?.includes('铜')
  );
  const silverItem = list.find(
    (item) => item.productSortName === '1#白银' || item.productSortName?.includes('白银')
  );

  const result = {};

  if (copperItem && Number.isFinite(Number(copperItem.avgPrice))) {
    const avgPrice = Number(copperItem.avgPrice);
    const change = Number(copperItem.highsLowsAmount || 0);
    const prevPrice = avgPrice - change;
    const changePercent = prevPrice > 0 ? (change / prevPrice) * 100 : 0;
    result.COPPER = {
      name: '铜',
      symbol: 'COPPER',
      price: avgPrice,
      change,
      changePercent: parseFloat(changePercent.toFixed(2)),
      unit: '¥/吨',
      source: 'ccmn:长江现货',
    };
  }

  if (silverItem && Number.isFinite(Number(silverItem.avgPrice))) {
    const rawAvgPrice = Number(silverItem.avgPrice);
    // 长江白银现货单位为 元/千克，换算为 元/克 (除以 1000)
    const price = rawAvgPrice / 1000;
    const change = Number(silverItem.highsLowsAmount || 0) / 1000;
    const prevPrice = price - change;
    const changePercent = prevPrice > 0 ? (change / prevPrice) * 100 : 0;
    result.SILVER = {
      name: '白银',
      symbol: 'SILVER',
      price: parseFloat(price.toFixed(3)),
      change: parseFloat(change.toFixed(3)),
      changePercent: parseFloat(changePercent.toFixed(2)),
      unit: '¥/克',
      source: 'ccmn:长江现货',
    };
  }

  return result;
}

/**
 * 2. 上海黄金交易所：黄金延时行情
 * 来源: https://www.sge.com.cn/sjzx/yshqbg
 */
async function fetchSgeGoldPrice() {
  const response = await httpGet('https://www.sge.com.cn/sjzx/yshqbg', {
    headers: UA,
    timeout: 10000,
    retries: 1,
  });

  const html = String(response.data || '');
  // 正则提取 Au99.99 所在的行数据：<td align="center" height="40">Au99.99</td>s*<td align="center"><span[^>]*>([0-9.]+)</span></td>
  const regex =
    /<td[^>]*>\s*Au99\.99\s*<\/td>\s*<td[^>]*>\s*(?:<span[^>]*>)?\s*([0-9.]+)\s*(?:<\/span>)?\s*<\/td>/i;
  const match = html.match(regex);
  if (!match) {
    throw new Error('未在上海黄金交易所行情页匹配到 Au99.99 价格');
  }

  const price = parseFloat(match[1]);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('Au99.99 价格数据无效: ' + match[1]);
  }

  return {
    GOLD: {
      name: '黄金',
      symbol: 'GOLD',
      price: parseFloat(price.toFixed(2)),
      unit: '¥/克',
      source: 'sge:Au99.99',
    },
  };
}

/**
 * 3. 江西保太集团官网：铝价（楷鑫专用 ADC12 销售价格）
 * 来源: https://baotaigroup.com.cn/#
 */
async function fetchBaotaiAluminumPrice() {
  const response = await httpGet('https://baotaigroup.com.cn/', {
    headers: UA,
    timeout: 10000,
    retries: 1,
  });

  const html = String(response.data || '');
  // 匹配 ADC12 铝合金锭销售价格（今日价格与昨日价格）
  const regex =
    /class="table_mid_item1[^"]*"[^>]*>\s*ADC12\s*<\/p>\s*<p class="table_mid_item2[^"]*"[^>]*><b>\s*([0-9.]+)\s*<\/b><\/p>\s*<p class="table_mid_item3[^"]*"[^>]*><b>\s*([0-9.]+)\s*<\/b><\/p>/i;
  const match = html.match(regex);
  if (!match) {
    throw new Error('未在保太集团官网匹配到 ADC12 铝合金价格');
  }

  const todayPrice = parseFloat(match[1]);
  const yesterdayPrice = parseFloat(match[2]);
  if (!Number.isFinite(todayPrice) || todayPrice <= 0) {
    throw new Error('保太 ADC12 铝价无效: ' + match[1]);
  }

  const change = todayPrice - yesterdayPrice;
  const changePercent = yesterdayPrice > 0 ? (change / yesterdayPrice) * 100 : 0;

  return {
    ALUMINUM: {
      name: '铝',
      symbol: 'ALUMINUM',
      price: parseFloat(todayPrice.toFixed(2)),
      change: parseFloat(change.toFixed(2)),
      changePercent: parseFloat(changePercent.toFixed(2)),
      unit: '¥/吨',
      source: 'baotai:ADC12(楷鑫专用)',
    },
  };
}

/**
 * 聚合拉取国内指定官方/权威渠道的金属价格
 * - 铜、白银: 长江有色金属现货网 (ccmn)
 * - 黄金: 上海黄金交易所延时行情 (sge)
 * - 铝: 保太集团官网 ADC12 (baotai 楷鑫专用)
 */
async function fetchDomesticMetalPrices() {
  const result = {};
  const errors = [];

  // 并行获取
  const [ccmnRes, sgeRes, baotaiRes] = await Promise.allSettled([
    fetchCcmnPrices(),
    fetchSgeGoldPrice(),
    fetchBaotaiAluminumPrice(),
  ]);

  if (ccmnRes.status === 'fulfilled') {
    if (ccmnRes.value.COPPER) result.COPPER = ccmnRes.value.COPPER;
    if (ccmnRes.value.SILVER) result.SILVER = ccmnRes.value.SILVER;
  } else {
    errors.push(`CCMN: ${ccmnRes.reason?.message}`);
    logger.warn(`[PublicMarket] 长江现货抓取失败: ${ccmnRes.reason?.message}`);
  }

  if (sgeRes.status === 'fulfilled') {
    if (sgeRes.value.GOLD) result.GOLD = sgeRes.value.GOLD;
  } else {
    errors.push(`SGE: ${sgeRes.reason?.message}`);
    logger.warn(`[PublicMarket] 上金所黄金抓取失败: ${sgeRes.reason?.message}`);
  }

  if (baotaiRes.status === 'fulfilled') {
    if (baotaiRes.value.ALUMINUM) result.ALUMINUM = baotaiRes.value.ALUMINUM;
  } else {
    errors.push(`Baotai: ${baotaiRes.reason?.message}`);
    logger.warn(`[PublicMarket] 保太集团铝价抓取失败: ${baotaiRes.reason?.message}`);
  }

  if (Object.keys(result).length === 0) {
    throw new Error(`国内金属行情全部获取失败: ${errors.join(' | ')}`);
  }

  return result;
}

// ==================== 天气 ====================

const WEATHER_ENDPOINTS = ['https://api.open-meteo.com/v1/forecast'];

/**
 * Open-Meteo 当前天气
 */
async function fetchOpenMeteoCurrent({ latitude, longitude, timezone = 'Asia/Shanghai' }) {
  const params = {
    latitude,
    longitude,
    current: [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'weather_code',
      'wind_speed_10m',
      'wind_direction_10m',
      'surface_pressure',
      'visibility',
    ].join(','),
    timezone,
    wind_speed_unit: 'kmh',
  };

  let lastError;
  for (const baseUrl of WEATHER_ENDPOINTS) {
    try {
      const data = await getJson(baseUrl, params, 8000);
      if (!data?.current) throw new Error('missing current');
      return { data, source: baseUrl };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('weather fetch failed');
}

/**
 * wttr.in 备用（public 免费文本/json 天气）
 */
async function fetchWttrIn(city) {
  const data = await getJson(`https://wttr.in/${encodeURIComponent(city)}?format=j1`, null, 10000);
  const current = data?.current_condition?.[0];
  if (!current) throw new Error('wttr.in missing current_condition');
  return {
    temperature: Number(current.temp_C),
    feelsLike: Number(current.FeelsLikeC),
    description: current.lang_zh?.[0]?.value || current.weatherDesc?.[0]?.value || '未知',
    humidity: Number(current.humidity),
    windSpeed: Number(current.windspeedKmph),
    windDir: current.winddir16Point,
    pressure: Number(current.pressure),
    visibility: Number(current.visibility),
    source: 'wttr.in',
  };
}

module.exports = {
  fetchDomesticMetalPrices,
  fetchExchangeRate,
  fetchOpenMeteoCurrent,
  fetchWttrIn,
  FX_SOURCES,
};
