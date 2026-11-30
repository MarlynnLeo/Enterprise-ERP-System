import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import legacy from '@vitejs/plugin-legacy'
import Components from 'unplugin-vue-components/vite'

const toKebabCase = (value) => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()

const ELEMENT_PLUS_COMPONENT_ENTRY_OVERRIDES = {
  'anchor-link': 'anchor',
  aside: 'container',
  'avatar-group': 'avatar',
  'breadcrumb-item': 'breadcrumb',
  'button-group': 'button',
  'carousel-item': 'carousel',
  'checkbox-button': 'checkbox',
  'checkbox-group': 'checkbox',
  'collapse-item': 'collapse',
  'descriptions-item': 'descriptions',
  'dropdown-item': 'dropdown',
  'dropdown-menu': 'dropdown',
  footer: 'container',
  'form-item': 'form',
  header: 'container',
  main: 'container',
  'menu-item': 'menu',
  'menu-item-group': 'menu',
  option: 'select',
  'option-group': 'select',
  'radio-button': 'radio',
  'radio-group': 'radio',
  'skeleton-item': 'skeleton',
  'splitter-panel': 'splitter',
  step: 'steps',
  'sub-menu': 'menu',
  'tab-pane': 'tabs',
  'table-column': 'table',
  'timeline-item': 'timeline',
  'tour-step': 'tour'
}

// 直接指向单组件入口，避免 Element Plus 汇总入口进入动态页面。
export const resolveElementPlusComponent = (name) => {
  if (!/^El[A-Z]/.test(name)) return undefined

  const component = toKebabCase(name.slice(2))
  if (component === 'date-picker') {
    return {
      name: 'ErpDatePicker',
      from: '@/components/ui/ErpDatePicker',
      sideEffects: 'element-plus/es/components/date-picker/style/css'
    }
  }
  return {
    name,
    from: `element-plus/es/components/${ELEMENT_PLUS_COMPONENT_ENTRY_OVERRIDES[component] || component}/index`,
    sideEffects: `element-plus/es/components/${component}/style/css`
  }
}

// Vite/Rolldown 会根据共享依赖自动生成入口 modulepreload。Office/Excel/PDF/ECharts
// 只在用户主动打开预览、导出或图表面板时使用，入口 HTML 不应提前下载这些大包。
const stripHeavyEntryPreloads = () => ({
  name: 'strip-heavy-entry-preloads',
  enforce: 'post',
  transformIndexHtml(html) {
    return html.replace(
      /\s*<link\s+rel="modulepreload"[^>]+href="[^"]*(?:excel|office|pdf|echarts)[^\"]*"[^>]*>\s*/gi,
      '\n'
    )
  }
})

const releaseVersion = (buildId) => ({
  name: 'release-version',
  transformIndexHtml: {
    order: 'pre',
    handler() {
      return [{
        tag: 'meta',
        attrs: { name: 'app-build-id', content: buildId },
        injectTo: 'head'
      }]
    }
  },
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ buildId, performanceContract: 2 })
    })
  }
})

const isHeavyDeferredChunk = (dependency) =>
  /(?:excel|office|pdf|echarts|chartjs-vendor)/i.test(dependency)

const heavyDeferredChunkGroups = [
  {
    name: 'office-vendor',
    test: /node_modules[\\/]@vue-office[\\/]/
  },
  {
    name: 'excel-vendor',
    test: /node_modules[\\/](?:exceljs|xlsx)[\\/]/
  },
  {
    name: 'pdf-vendor',
    test: /node_modules[\\/](?:html2pdf\.js|jspdf|html2canvas)[\\/]/
  },
  {
    name: 'echarts-vendor',
    test: /node_modules[\\/](?:echarts|zrender)[\\/]/
  },
  {
    name: 'chartjs-vendor',
    test: /node_modules[\\/]chart\.js[\\/]/
  }
]

// Consolidate tiny shared runtime modules (Vue core, Element Plus hooks/utils,
// lodash-es, and network libraries) into stable chunks without pulling post-login shell chunks.
const runtimeChunkGroups = [
  {
    name: 'vue-core',
    test: /node_modules[\\/](?:vue|@vue|vue-router|pinia|vue-i18n|@intlify)[\\/]/
  },
  {
    name: 'element-core',
    test: /node_modules[\\/](?:element-plus[\\/]es[\\/](?:hooks|utils|locale|tokens|constants|directives)|@element-plus[\\/]icons-vue|@ctrl|async-validator|@floating-ui|@popperjs|normalize-wheel-es|lodash-es|lodash-unified|@babel[\\/]runtime|memoize-one)[\\/]/
  },
  {
    name: 'axios-vendor',
    test: /node_modules[\\/](?:axios|dayjs)[\\/]/
  },
  {
    name: 'realtime-vendor',
    test: /node_modules[\\/](?:socket\.io-client|engine\.io-client|socket\.io-parser)[\\/]/
  }
]

const isLoopbackDevOrigin = (value) =>
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(value || ''))

// Vite 的 changeOrigin 仅改写 Host，不改写 Origin/Referer。
// 当本地 localhost 开发服代理至生产模式试用后端时，仅对同源本地开发请求同步重写 Origin/Referer，保留跨站请求拦截。
export const createDevProxyOriginRewrite = (apiTarget) => {
  let targetOrigin = ''
  try {
    targetOrigin = new URL(apiTarget).origin
  } catch {
    return undefined
  }
  return (proxy) => {
    proxy.on('proxyReq', (proxyReq, req) => {
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase()
      if (fetchSite === 'cross-site') return
      if (isLoopbackDevOrigin(req.headers.origin)) {
        proxyReq.setHeader('origin', targetOrigin)
      }
      if (isLoopbackDevOrigin(req.headers.referer)) {
        try {
          const parsed = new URL(req.headers.referer)
          proxyReq.setHeader('referer', `${targetOrigin}${parsed.pathname}${parsed.search}`)
        } catch {
          proxyReq.setHeader('referer', `${targetOrigin}/`)
        }
      }
    })
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  // 加载环境变量
  const env = loadEnv(mode, process.cwd(), '')
  const apiTarget = env.VITE_API_TARGET || 'http://localhost:8080'
  const configureProxy = createDevProxyOriginRewrite(apiTarget)
  const enableLegacy = mode === 'legacy' || env.VITE_LEGACY_BUILD === 'true'
  const buildId = mode === 'development'
    ? 'development'
    : process.env.APP_BUILD_ID || env.APP_BUILD_ID || new Date().toISOString()

  return {
    plugins: [
      vue(),
      // 编译时按需导入 Element Plus 组件及其样式，避免 app.use(ElementPlus) 将全量组件放入首屏。
      Components({
        resolvers: [resolveElementPlusComponent]
      }),
      releaseVersion(buildId),
      stripHeavyEntryPreloads(),
      enableLegacy && legacy({
        targets: ['defaults', 'Chrome >= 49', 'Edge >= 16', 'Firefox >= 52', 'Safari >= 10'],
        modernPolyfills: true,
        renderLegacyChunks: true
      })
    ].filter(Boolean),
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url))
      }
    },
    optimizeDeps: {
      // Audit captures under output/ are artifacts, not application entries.
      // Scanning them can fail on imports from pages that no longer exist.
      entries: ['index.html'],
      include: [
        'dompurify',
        'dayjs',
        // Element Plus is excluded below, so Vite cannot discover its nested
        // CommonJS plugins. A partial list broke every date-picker route when
        // quarterOfYear was added upstream. Prebundle all plugin entry points;
        // the browser still downloads only the plugins a visited page imports.
        'dayjs/plugin/*.js',
        'echarts/core',
        'echarts/charts',
        'echarts/components',
        'echarts/renderers',
        'echarts/features'
      ],
      // Element Plus is consumed through both auto-imported component
      // subpaths and programmatic APIs. Vite 8's incremental optimizer can
      // otherwise split those entries into a shared runtime that references
      // init_runtime_dom_esm_bundler without importing it, leaving the app on
      // a blank page after the "new dependencies optimized" reload.
      exclude: ['element-plus'],
      // 强制预构建这些 CommonJS 模块
      force: false
    },
    server: {
      host: env.VITE_DEV_HOST || '0.0.0.0',
      port: parseInt(env.VITE_DEV_PORT) || 3000,
      strictPort: true,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          // 不重写路径，保留 /api 前缀
          rewrite: (path) => path,
          secure: false,
          ws: true
        },
        '/uploads': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          // 不重写路径，保留 /uploads 前缀
          rewrite: (path) => path,
          secure: false
        },
        '/socket.io': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          ws: true,
          secure: false
        }
      }
    },
    preview: {
      allowedHosts: [env.VITE_PREVIEW_ALLOWED_HOST || 'localhost']
    },
    define: {
      __DEV__: mode === 'development',
      'import.meta.env.VITE_APP_BUILD_ID': JSON.stringify(buildId),
      __VUE_I18N_FULL_INSTALL__: true,
      __VUE_I18N_LEGACY_API__: false,
      __INTLIFY_PROD_DEVTOOLS__: false
    },
    esbuild: {
      drop: mode === 'production' ? ['console', 'debugger'] : []
    },
    build: {
      // 调整块大小警告限制
      chunkSizeWarningLimit: 2000,
      // 启用压缩
      minify: 'esbuild',
      // 目标浏览器
      ...(enableLegacy ? {} : { target: 'es2015' }),
      // CSS 代码分割
      cssCodeSplit: true,
      // Excel/PDF/Office 仅在导入、预览或导出时使用。Rollup 可能因为
      // 共享 lodash 模块把它们列入入口 modulepreload；过滤入口预加载，
      // 保留动态 import 的运行时依赖解析，避免登录和首页先下载近 4 MB。
      modulePreload: {
        resolveDependencies(filename, dependencies) {
          // Apply to route chunks too. Vite/Rolldown can otherwise discover a
          // shared Excel dependency through the login route's API graph and
          // preload it before the route is evaluated.
          return dependencies.filter((dependency) => !isHeavyDeferredChunk(dependency))
        }
      },
      // 确保 CommonJS 模块正确转换
      commonjsOptions: {
        include: [/node_modules/],
        transformMixedEsModules: true,
        requireReturnsDefault: 'auto'
      },
      rollupOptions: {
        output: {
          // Rolldown otherwise recursively pulls a captured module's dependencies
          // into the same vendor chunk. That can make the login entry depend on
          // deferred Excel/Office code through shared helpers.
          strictExecutionOrder: true,
          codeSplitting: {
            includeDependenciesRecursively: false,
            // Isolate deferred heavyweight libraries first, then coalesce the core
            // runtime/helper subpaths into stable vendor chunks without merging route pages.
            groups: [...heavyDeferredChunkGroups, ...runtimeChunkGroups]
          }
        }
      }
    }
  }
})
