import { config } from '@vue/test-utils'
import BusinessTable from '@/components/common/BusinessTable.vue'

// Register after the test's module mocks, matching main.js without caching
// Element Plus before suites install their own native table adapters.
config.global.components.BusinessTable = BusinessTable
