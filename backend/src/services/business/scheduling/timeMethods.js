/**
 * SchedulingService — time methods (mixin)
 */

const runtime = require('./runtime');
const { DEFAULT_WORK_START, SQL_DATE_TIME_PATTERN, MAX_SCHEDULE_LOOKAHEAD_DAYS } = runtime;
const { normalizeId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');

module.exports = {
  _advanceWorkMinutes(start, minutes, calendar, overridesMap = new Map()) {
    const cursor = new Date(start);
    let remaining = Number(minutes);
    if (isNaN(cursor) || !Number.isFinite(remaining) || remaining < 0) {
      throw new BusinessError('排程开始时间及工时必须有效', null, 'INVALID_SCHEDULE_TIME', 400);
    }
    if (remaining === 0) return cursor;

    // Each iteration consumes a calendar day. Long schedules must never return
    // an end time until every required work minute has been allocated.
    for (let day = 0; day <= MAX_SCHEDULE_LOOKAHEAD_DAYS; day++) {
      const midnight = new Date(cursor);
      midnight.setHours(0, 0, 0, 0);
      for (const [startMinute, endMinute] of this._getWorkSegments(
        cursor,
        calendar,
        overridesMap
      )) {
        const segmentStart = midnight.getTime() + startMinute * 60000;
        const segmentEnd = midnight.getTime() + endMinute * 60000;
        if (cursor.getTime() < segmentStart) cursor.setTime(segmentStart);
        if (cursor.getTime() >= segmentEnd) continue;
        const available = (segmentEnd - cursor.getTime()) / 60000;
        if (remaining <= available) {
          cursor.setTime(cursor.getTime() + remaining * 60000);
          return cursor;
        }
        remaining -= available;
        cursor.setTime(segmentEnd);
      }
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
    }
    throw new BusinessError(
      '所需工时超出两年排程范围，请调整生产数量或工时配置',
      null,
      'SCHEDULE_HORIZON_EXCEEDED',
      400
    );
  },

  _getWorkSegments(date, calendar, overridesMap) {
    const override = overridesMap.get(this._formatDateOnly(date));
    if (
      override
        ? Number(override.is_workday) !== 1
        : Number(calendar.exclude_weekends) === 1 && [0, 6].includes(date.getDay())
    ) {
      return [];
    }
    const parseTime = (value) => {
      if (value === null || value === undefined || value === '') return null;
      const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(String(value));
      if (!match)
        throw new BusinessError('班次时间配置无效', null, 'INVALID_SCHEDULE_CALENDAR', 400);
      return Number(match[1]) * 60 + Number(match[2]) + Number(match[3] || 0) / 60;
    };
    const time = (field) => parseTime(override?.[field] || calendar[field]);
    const workStart = time('work_start');
    const workEnd = time('work_end');
    if (workStart === null || workEnd === null || workStart >= workEnd) {
      throw new BusinessError(
        '班次上班时间必须早于下班时间',
        null,
        'INVALID_SCHEDULE_CALENDAR',
        400
      );
    }
    const breaks = [];
    for (const prefix of ['break', 'dinner']) {
      const start = time(`${prefix}_start`);
      const end = time(`${prefix}_end`);
      if (start === null && end === null) continue;
      if (start === null || end === null || start >= end) {
        throw new BusinessError('班次休息时间配置无效', null, 'INVALID_SCHEDULE_CALENDAR', 400);
      }
      breaks.push([start, end]);
    }
    breaks.sort((a, b) => a[0] - b[0]);
    const segments = [];
    let cursor = workStart;
    for (const [start, end] of breaks) {
      if (end <= cursor || start >= workEnd) continue;
      if (start > cursor) segments.push([cursor, Math.min(start, workEnd)]);
      cursor = Math.min(workEnd, Math.max(cursor, end));
    }
    if (cursor < workEnd) segments.push([cursor, workEnd]);
    return segments;
  },

  _nextWorkStart(start, calendar, overridesMap = new Map()) {
    const cursor = new Date(start);
    for (let day = 0; day <= MAX_SCHEDULE_LOOKAHEAD_DAYS; day++) {
      const midnight = new Date(cursor);
      midnight.setHours(0, 0, 0, 0);
      for (const [startMinute, endMinute] of this._getWorkSegments(
        cursor,
        calendar,
        overridesMap
      )) {
        const segmentStart = midnight.getTime() + startMinute * 60000;
        const segmentEnd = midnight.getTime() + endMinute * 60000;
        if (cursor.getTime() < segmentEnd)
          return new Date(Math.max(cursor.getTime(), segmentStart));
      }
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
    }
    throw new BusinessError(
      '两年排程范围内没有可用工作时间',
      null,
      'SCHEDULE_HORIZON_EXCEEDED',
      400
    );
  },

  /**
   * 格式化日期时间为 MySQL 格式
   */
  _formatDateTime(date) {
    if (!(date instanceof Date) || isNaN(date)) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  },

  /**
   * 格式化日期为 YYYY-MM-DD
   */
  _formatDateOnly(date) {
    if (!(date instanceof Date) || isNaN(date)) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  },

  _addDays(date, days) {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
  },

  _normalizeSqlTime(value, fallback = DEFAULT_WORK_START) {
    if (!value) return fallback;
    const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value));
    if (!match) return fallback;
    return `${match[1].padStart(2, '0')}:${match[2]}:${match[3] || '00'}`;
  },

  _isValidDateOnlyString(value) {
    const text = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const parsed = this._parseScheduleDateTime(`${text} 00:00:00`);
    return Boolean(parsed && this._formatDateOnly(parsed) === text);
  },

  _normalizeTaskIds(taskIds) {
    if (taskIds === undefined) return [];
    if (!Array.isArray(taskIds)) {
      throw new BusinessError('taskIds 必须为数组', null, 'VALIDATION_ERROR', 400);
    }
    const ids = taskIds.map(normalizeId);
    if (ids.includes(null) || new Set(ids).size !== ids.length) {
      throw new BusinessError('生产任务 ID 必须有效且不能重复', null, 'VALIDATION_ERROR', 400);
    }
    return ids;
  },

  _parseScheduleDateTime(value) {
    if (value instanceof Date) {
      return isNaN(value) ? null : new Date(value);
    }

    const text = String(value || '').trim();
    const match = SQL_DATE_TIME_PATTERN.exec(text);
    if (match) {
      const [, year, month, day, hour = '0', minute = '0', second = '0'] = match;
      if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
      const date = new Date(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
        0
      );
      if (
        date.getFullYear() === Number(year) &&
        date.getMonth() === Number(month) - 1 &&
        date.getDate() === Number(day)
      ) {
        return date;
      }
      return null;
    }

    const parsed = new Date(value);
    return isNaN(parsed) ? null : parsed;
  },

  _parseDateTimeMs(value) {
    if (!value) return NaN;
    const parsed = this._parseScheduleDateTime(value);
    return parsed ? parsed.getTime() : NaN;
  },

  _toIsoFromSqlDateTime(value) {
    const time = this._parseDateTimeMs(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  },
};
