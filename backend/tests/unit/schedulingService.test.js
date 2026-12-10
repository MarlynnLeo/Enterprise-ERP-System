const SchedulingService = require('../../src/services/business/SchedulingService');

function formatLocalMinute(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

describe('SchedulingService calendar handling', () => {
  const calendar = {
    work_start: '08:00:00',
    work_end: '17:00:00',
    break_start: '12:00:00',
    break_end: '13:00:00',
    dinner_start: null,
    dinner_end: null,
    exclude_weekends: 1,
  };

  test('skips an override rest day when advancing work minutes', () => {
    const overrides = new Map([
      ['2026-06-09', { is_workday: 0 }],
    ]);

    const end = SchedulingService._advanceWorkMinutes(
      new Date(2026, 5, 9, 8, 0, 0),
      60,
      calendar,
      overrides
    );

    expect(formatLocalMinute(end)).toBe('2026-06-10 09:00');
  });

  test('uses custom work hours from a workday override', () => {
    const overrides = new Map([
      ['2026-06-09', {
        is_workday: 1,
        work_start: '10:00:00',
        work_end: '12:00:00',
        break_start: null,
        break_end: null,
        dinner_start: null,
        dinner_end: null,
      }],
    ]);

    const end = SchedulingService._advanceWorkMinutes(
      new Date(2026, 5, 9, 8, 0, 0),
      90,
      calendar,
      overrides
    );

    expect(formatLocalMinute(end)).toBe('2026-06-09 11:30');
  });

  test('parses SQL date-only and datetime values as local calendar time', () => {
    expect(formatLocalMinute(SchedulingService._parseScheduleDateTime('2026-06-09'))).toBe('2026-06-09 00:00');
    expect(formatLocalMinute(SchedulingService._parseScheduleDateTime('2026-06-09 08:30:00'))).toBe('2026-06-09 08:30');
    expect(SchedulingService._parseScheduleDateTime('2026-02-30')).toBeNull();
  });

  test('resolves date-only task starts from the default calendar work start', async () => {
    const connection = {
      query: jest.fn().mockResolvedValue([[
        {
          work_start: '06:30:00',
          work_end: '15:30:00',
          break_start: null,
          break_end: null,
          dinner_start: null,
          dinner_end: null,
          exclude_weekends: 1,
        },
      ]]),
    };

    await expect(SchedulingService.resolveStartTime('2026-06-09', connection))
      .resolves.toBe('2026-06-09 06:30:00');
    await expect(SchedulingService.resolveStartTime('2026-06-09 10:15:00', connection))
      .resolves.toBe('2026-06-09 10:15:00');
  });

  test('normalizes calendar impact criteria and blockers', () => {
    const criteria = SchedulingService._normalizeCalendarImpactCriteria({
      dates: ['2026-06-10', '2026-06-09', '2026-06-09'],
    });

    expect(criteria).toEqual({
      explicitDates: ['2026-06-09', '2026-06-10'],
      startDate: '2026-06-09',
      endDate: '2026-06-10',
    });
    expect(SchedulingService._getScheduleBlockers({
      status: 'in_progress',
      outbound_count: 1,
      report_count: 0,
      inspection_count: 2,
    })).toEqual(['状态为 in_progress', '已有检验单']);
    expect(SchedulingService._getScheduleBlockers({
      status: 'material_issued',
      outbound_count: 1,
      report_count: 0,
      inspection_count: 0,
    })).toEqual([]);
  });

  test('allows scheduling after material issue until work starts, reports, or inspections exist', async () => {
    const cleanConn = {
      query: jest.fn()
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[]]),
    };
    await expect(
      SchedulingService._assertTaskSchedulable(cleanConn, {
        id: 135,
        code: 'PT261207001',
        status: 'material_issued',
      })
    ).resolves.toBeUndefined();

    await expect(
      SchedulingService._assertTaskSchedulable(cleanConn, {
        id: 135,
        code: 'PT261207001',
        status: 'in_progress',
      })
    ).rejects.toThrow('只能对未开工、未报工、未检验的任务排程');

    const reportedConn = {
      query: jest.fn()
        .mockResolvedValueOnce([[{ id: 1 }]])
        .mockResolvedValueOnce([[]]),
    };
    await expect(
      SchedulingService._assertTaskSchedulable(reportedConn, {
        id: 135,
        code: 'PT261207001',
        status: 'material_issued',
      })
    ).rejects.toThrow('已有关联报工或检验单据，不能重新排程');
  });

  test('a long task consumes all 500 working days without truncating its duration', () => {
    const start = new Date(2026, 5, 9, 8);
    const expected = new Date(start);
    expected.setDate(expected.getDate() + 499);
    expected.setHours(17, 0, 0, 0);
    const end = SchedulingService._advanceWorkMinutes(start, 500 * 480, { ...calendar, exclude_weekends: 0 });
    expect(end).toEqual(expected);
  });

  test('a task exceeding the loaded calendar horizon is rejected instead of given a partial end time', () => {
    expect(() => SchedulingService._advanceWorkMinutes(new Date(2026, 5, 9, 8), 1000 * 480, { ...calendar, exclude_weekends: 0 }))
      .toThrow(expect.objectContaining({ errorCode: 'SCHEDULE_HORIZON_EXCEEDED', httpStatus: 400 }));
  });

  test('a shift without a lunch break remains continuously available', () => {
    const end = SchedulingService._advanceWorkMinutes(new Date(2026, 5, 9, 11, 30), 120, { ...calendar, break_start: null, break_end: null });
    expect(formatLocalMinute(end)).toBe('2026-06-09 13:30');
  });

  test('work seconds at the lunch boundary do not consume the break', () => {
    const end = SchedulingService._advanceWorkMinutes(new Date(2026, 5, 9, 11, 59, 30), 1, calendar);
    expect(end).toEqual(new Date(2026, 5, 9, 13, 0, 30));
  });

  test.each(['2026-06-09 08:90:00', '2026-06-09 08:00:60', '2026-06-09 24:00:00'])(
    'invalid SQL schedule time cannot roll over silently: %s', (value) => {
      expect(SchedulingService._parseScheduleDateTime(value)).toBeNull();
    }
  );

  test.each([{ dates: ['invalid'] }, { dates: '2026-06-09' }, { startDate: '2026-02-30' }, { endDate: 'invalid' }])(
    'invalid calendar filters cannot broaden a recalculation: %j', (criteria) => {
      expect(() => SchedulingService._normalizeCalendarImpactCriteria(criteria))
        .toThrow(expect.objectContaining({ errorCode: 'VALIDATION_ERROR', httpStatus: 400 }));
    }
  );

  test('preview and stored process windows share fractional-hour rounding and workday alignment', async () => {
    jest.spyOn(SchedulingService, 'getProductStandardHours').mockResolvedValue({
      totalMinutesPerUnit: 0.96,
      processes: [{ name: 'A', standardHours: 0.48, sequence: 1 }, { name: 'B', standardHours: 0.48, sequence: 2 }],
      templateId: 1,
    });
    jest.spyOn(SchedulingService, 'getDefaultCalendar').mockResolvedValue(calendar);
    const overrides = new Map([['2026-06-09', { is_workday: 1, work_start: '10:00:00' }]]);
    jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(overrides);
    const preview = await SchedulingService.calculateSchedule({ productId: 1, quantity: 1, startTime: '2026-06-09 08:00:00' });
    const stored = SchedulingService._buildProcessSchedule([{ id: 1, standard_hours: 0.008 }, { id: 2, standard_hours: 0.008 }], new Date(2026, 5, 9, 8), 1, calendar, overrides);
    expect(preview.totalMinutes).toBe(2);
    expect(preview.estimatedEndTime).toBe(stored.estimatedEnd);
    expect(preview.processSchedule.map(({ plannedStartTime, plannedEndTime }) => [plannedStartTime, plannedEndTime]))
      .toEqual(stored.schedule.map(({ plannedStartTime, plannedEndTime }) => [plannedStartTime, plannedEndTime]));
    expect(preview.processSchedule[0].plannedStartTime).toBe('2026-06-09 10:00:00');
  });

  test('syncs active product process route when scheduling an unbound 0-hour placeholder task', async () => {
    const ProductProcessTaskService = require('../../src/services/business/ProductProcessTaskService');
    const resolveSpy = jest.spyOn(ProductProcessTaskService, 'resolveDefinition').mockResolvedValue({
      id: 656,
      version: 'V1.0',
      details: [{ id: 735, name: '生产加工', order_num: 1, standard_hours: 0.039083 }],
    });
    const insertSpy = jest.spyOn(ProductProcessTaskService, 'insertProcesses').mockResolvedValue([201]);

    const connection = {
      query: jest.fn()
        .mockResolvedValueOnce([[{ process_template_id: null }]])
        .mockResolvedValueOnce([[{ id: 132, template_detail_id: null, status: 'pending', actual_start_time: null, standard_hours: '0.000000' }]])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([[{ id: 201, standard_hours: '0.039083', sequence: 1 }]]),
    };

    const refreshed = await SchedulingService._syncMissingProcessStandardHours(
      connection,
      { id: 136, code: 'PT261210001', product_id: 8067 },
      [{ id: 132, standard_hours: '0.000000', sequence: 1 }],
      100
    );

    expect(resolveSpy).toHaveBeenCalledWith(connection, 8067, null);
    expect(insertSpy).toHaveBeenCalledWith(connection, 136, 100, [
      { id: 735, name: '生产加工', order_num: 1, standard_hours: 0.039083 },
    ]);
    expect(refreshed).toEqual([{ id: 201, standard_hours: '0.039083', sequence: 1 }]);

    resolveSpy.mockRestore();
    insertSpy.mockRestore();
  });

  test('provides actionable error message with task and product info when standard hours are missing', () => {
    expect(() =>
      SchedulingService._buildProcessSchedule(
        [{ id: 132, standard_hours: 0, sequence: 1 }],
        new Date(2026, 11, 10, 8, 0, 0),
        100,
        calendar,
        new Map(),
        { taskCode: 'PT261210001', productCode: '105224289', productName: '脚踏开关' }
      )
    ).toThrow(
      expect.objectContaining({
        errorCode: 'INVALID_SCHEDULE_STANDARD_HOURS',
        httpStatus: 400,
        message: expect.stringContaining('产品 105224289 脚踏开关'),
      })
    );
  });
});
