/**
 * PublicMarketDataService 多源故障转移单测
 */

jest.mock('../../src/utils/httpClient', () => ({
  httpGet: jest.fn(),
  httpPost: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { httpGet, httpPost } = require('../../src/utils/httpClient');
const PublicMarketDataService = require('../../src/services/external/PublicMarketDataService');

describe('PublicMarketDataService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('fetchExchangeRate 首源成功', async () => {
    httpGet.mockResolvedValueOnce({
      status: 200,
      data: {
        result: 'success',
        rates: { CNY: 6.76 },
        time_last_update_utc: 'Fri, 14 Aug 2026',
      },
    });
    const r = await PublicMarketDataService.fetchExchangeRate('USD', 'CNY');
    expect(r.rate).toBe(6.76);
    expect(r.source).toContain('er-api');
  });

  test('fetchExchangeRate 首源失败切换下一源', async () => {
    httpGet
      .mockRejectedValueOnce(new Error('er-api down'))
      .mockResolvedValueOnce({
        status: 200,
        data: { amount: 1, base: 'USD', date: '2026-08-13', rates: { CNY: 6.74 } },
      });
    const r = await PublicMarketDataService.fetchExchangeRate('USD', 'CNY');
    expect(r.rate).toBe(6.74);
    expect(r.source).toContain('frankfurter');
  });

  test('fetchOpenMeteoCurrent 返回 current', async () => {
    httpGet.mockResolvedValueOnce({
      status: 200,
      data: { current: { temperature_2m: 20, weather_code: 1 } },
    });
    const r = await PublicMarketDataService.fetchOpenMeteoCurrent({
      latitude: 30,
      longitude: 120,
    });
    expect(r.data.current.temperature_2m).toBe(20);
  });

  test('fetchDomesticMetalPrices 聚合长江现货(铜/银)、上金所(金)与保太(铝)', async () => {
    httpPost.mockResolvedValueOnce({
      status: 200,
      data: {
        success: true,
        body: {
          priceList: [
            { productSortName: '1#铜', avgPrice: 110500, highsLowsAmount: -670 },
            { productSortName: '1#白银', avgPrice: 12215, highsLowsAmount: -785 },
          ],
        },
      },
    });

    httpGet
      .mockResolvedValueOnce({
        status: 200,
        data: '<table><tr><td>Au99.99</td><td><span class="colorGreen">833.0</span></td></tr></table>',
      })
      .mockResolvedValueOnce({
        status: 200,
        data: '<p class="table_mid_item1 font_text">ADC12</p><p class="table_mid_item2"><b>23800</b></p><p class="table_mid_item3"><b>23800</b></p>',
      });

    const metals = await PublicMarketDataService.fetchDomesticMetalPrices();
    expect(metals.COPPER.price).toBe(110500);
    expect(metals.COPPER.unit).toBe('¥/吨');
    expect(metals.COPPER.source).toContain('长江现货');

    expect(metals.SILVER.price).toBe(12.215);
    expect(metals.SILVER.unit).toBe('¥/克');

    expect(metals.GOLD.price).toBe(833.0);
    expect(metals.GOLD.unit).toBe('¥/克');
    expect(metals.GOLD.source).toContain('Au99.99');

    expect(metals.ALUMINUM.price).toBe(23800);
    expect(metals.ALUMINUM.unit).toBe('¥/吨');
    expect(metals.ALUMINUM.source).toContain('楷鑫专用');
  });
});
