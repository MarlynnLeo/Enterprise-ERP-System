jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: {
    generateAdjustmentCode: jest.fn(),
  },
}));

const { CodeGenerators } = require('../../src/utils/codeGenerator');
const InventoryService = require('../../src/services/InventoryService');

describe('InventoryService.reconcileBatchToQuantity coding rule', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('uses unified inventory_adjustment coding rule instead of hardcoded ADJ-RECON string', async () => {
    CodeGenerators.generateAdjustmentCode.mockResolvedValue('TZ261202001');
    const connection = {
      query: jest.fn().mockResolvedValueOnce([[{ q: 10, v: 50 }]]),
    };

    const updateSpy = jest.spyOn(InventoryService, 'updateStock').mockResolvedValue({ success: true });
    const rebuildSpy = jest
      .spyOn(InventoryService, 'rebuildStockBalancesForMaterial')
      .mockResolvedValue(undefined);

    const result = await InventoryService.reconcileBatchToQuantity(
      {
        materialId: 16563,
        locationId: 1,
        batchNumber: 'NG-OPEN-202608',
        targetQuantity: 0,
        operator: 1,
      },
      connection
    );

    expect(CodeGenerators.generateAdjustmentCode).toHaveBeenCalledTimes(1);
    expect(CodeGenerators.generateAdjustmentCode).toHaveBeenCalledWith(connection);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: 16563,
        locationId: 1,
        quantity: -10,
        transactionType: 'adjustment',
        referenceNo: 'TZ261202001',
        referenceType: 'inventory_adjustment',
        idempotencyKey: 'TZ261202001',
      }),
      connection
    );
    expect(rebuildSpy).toHaveBeenCalledWith(16563, connection);
    expect(result).toEqual({
      adjusted: true,
      delta: -10,
      ledgerQty: 10,
      targetQuantity: 0,
      referenceNo: 'TZ261202001',
    });
  });

  it('does not allocate adjustment code when batch quantity already matches target', async () => {
    const connection = {
      query: jest.fn().mockResolvedValueOnce([[{ q: 5, v: 25 }]]),
    };
    const updateSpy = jest.spyOn(InventoryService, 'updateStock');

    const result = await InventoryService.reconcileBatchToQuantity(
      {
        materialId: 16563,
        locationId: 1,
        batchNumber: 'NG-OPEN-202608',
        targetQuantity: 5,
      },
      connection
    );

    expect(CodeGenerators.generateAdjustmentCode).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(result).toEqual({
      adjusted: false,
      delta: 0,
      ledgerQty: 5,
      targetQuantity: 5,
    });
  });
});
