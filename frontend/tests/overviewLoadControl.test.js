import { ref } from 'vue'
import { describe, expect, test, vi } from 'vitest'
import { createLoadTracker } from '@/composables/useOverviewLoadControl'
import { createChartController } from '@/utils/chartConfig'

describe('createLoadTracker', () => {
  test('never locks loading when silent and foreground loads overlap out of order', () => {
    const loading = ref(false)
    const tracker = createLoadTracker({ loading })

    const fg = tracker.begin({ silent: false })
    expect(loading.value).toBe(true)

    const silent = tracker.begin({ silent: true })
    expect(fg.isCurrent()).toBe(false)
    expect(silent.isCurrent()).toBe(true)

    // Foreground settles after silent began: loading must clear cleanly.
    fg.finish()
    expect(loading.value).toBe(false)

    // Idempotent second finish cannot go negative or re-lock.
    fg.finish()
    silent.finish()
    expect(loading.value).toBe(false)
  })

  test('isolates loading state across KeepAlive invalidate boundaries', () => {
    const loading = ref(false)
    const tracker = createLoadTracker({ loading })

    const oldVisit = tracker.begin({ silent: false })
    expect(loading.value).toBe(true)

    tracker.invalidate()
    expect(loading.value).toBe(false)
    expect(oldVisit.isCurrent()).toBe(false)

    const newVisit = tracker.begin({ silent: false })
    expect(loading.value).toBe(true)

    // Late finish from deactivated visit must not turn off the active spinner.
    oldVisit.finish()
    expect(loading.value).toBe(true)

    newVisit.finish()
    expect(loading.value).toBe(false)
  })
})

describe('createChartController', () => {
  test('updates existing chart silently when variant matches and rebuilds when variant changes', () => {
    const instances = []
    const ChartMock = vi.fn(function (_ctx, config) {
      this.data = config.data
      this.update = vi.fn()
      this.destroy = vi.fn()
      instances.push(this)
    })
    const canvas = document.createElement('canvas')
    canvas.getContext = vi.fn(() => ({}))
    const controller = createChartController(ChartMock, ref(canvas))

    controller.render({
      silent: false,
      variant: 'amount',
      labels: ['1月'],
      datasets: [{ label: '销售额', data: [100] }],
      buildConfig: () => ({ type: 'line', data: { labels: ['1月'], datasets: [{ label: '销售额', data: [100] }] } }),
    })
    expect(ChartMock).toHaveBeenCalledTimes(1)

    controller.render({
      silent: true,
      variant: 'amount',
      labels: ['1月', '2月'],
      datasets: [{ label: '销售额', data: [100, 200] }],
      buildConfig: () => ({ type: 'line', data: { labels: ['1月', '2月'], datasets: [{ label: '销售额', data: [100, 200] }] } }),
    })
    expect(ChartMock).toHaveBeenCalledTimes(1)
    expect(instances[0].update).toHaveBeenCalledWith('none')
    expect(instances[0].data.labels).toEqual(['1月', '2月'])

    controller.render({
      silent: true,
      variant: 'count',
      labels: ['1月', '2月'],
      datasets: [{ label: '订单数', data: [1, 2] }],
      buildConfig: () => ({ type: 'line', data: { labels: ['1月', '2月'], datasets: [{ label: '订单数', data: [1, 2] }] } }),
    })
    expect(instances[0].destroy).toHaveBeenCalledTimes(1)
    expect(ChartMock).toHaveBeenCalledTimes(2)

    controller.destroy()
    expect(instances[1].destroy).toHaveBeenCalledTimes(1)
  })
})
