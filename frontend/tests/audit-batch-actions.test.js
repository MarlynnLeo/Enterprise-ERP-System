// @vitest-environment node
import { describe, expect, test } from 'vitest'
import { inspectBatchWiring } from '../scripts/audit-batch-actions.mjs'

describe('static batch-action wiring inventory', () => {
  test('parses quoted arrows, nested components and void elements without treating bindings as semantic validation', () => {
    const inventory = inspectBatchWiring(`<template>
      <BusinessTable @row-open="row => open(row)" :batch-actions="visible ? actions : []">
        <template #actions><input><button>删除</button></template>
        <BusinessTable title="子表" />
      </BusinessTable>
      <batch-action-bar :actions="computedActions" :rows="selected" @complete="done" @busy-change="busy = $event" />
    </template>`, 'src/views/Example.vue')
    expect(inventory.errors).toEqual([])
    expect(inventory.businessTables).toHaveLength(2)
    expect(inventory.businessTables[0]).toMatchObject({ line: 2, declaration: 'actions-binding', actions: { value: 'visible ? actions : []' } })
    expect(inventory.businessTables[1]).toMatchObject({ line: 4, declaration: 'none' })
    expect(inventory.batchActionBars[0]).toMatchObject({ actions: { value: 'computedActions' }, completeListener: true, busyChangeListener: true })
    expect(inventory).not.toHaveProperty('score')
    expect(inventory).not.toHaveProperty('passed')
  })

  test('distinguishes custom slots, dynamic spreads and explicit empty bindings', () => {
    const inventory = inspectBatchWiring(`<template>
      <BusinessTable><template #batch-actions="scope"><BatchActionBar :rows="scope.rows" :actions="actions" /></template></BusinessTable>
      <business-table v-bind="tableProps" />
      <BusinessTable :batch-actions="[]" />
      <BusinessTable><OtherComponent><template #batch-actions>其他组件插槽</template></OtherComponent></BusinessTable>
    </template>`)
    expect(inventory.errors).toEqual([])
    expect(inventory.businessTables.map(table => table.declaration)).toEqual(['custom-slot', 'dynamic-spread-unresolved', 'actions-binding', 'none'])
    expect(inventory.businessTables[2].emptyActionsExpression).toBe(true)
    expect(inventory.batchActionSlots).toHaveLength(2)
    expect(inventory.batchActionBars).toHaveLength(1)
  })

  test('reports parse errors and unsupported templates instead of silently claiming coverage', () => {
    expect(inspectBatchWiring('<template><BusinessTable></template>').errors.length).toBeGreaterThan(0)
    expect(inspectBatchWiring('<template lang="pug">BusinessTable</template>').errors[0].message).toContain('cannot be inventoried')
    expect(inspectBatchWiring('<template src="./template.html" />').errors[0].message).toContain('cannot be inventoried')
  })
})
