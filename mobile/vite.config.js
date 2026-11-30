import { fileURLToPath, URL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import basicSsl from '@vitejs/plugin-basic-ssl';
import postcss from 'postcss';

export function bundledVantIconFont() {
  return {
    name: 'bundled-vant-icon-font',
    enforce: 'pre',
    transform(source, id) {
      if (!/\/node_modules\/vant\/.*\.css(?:\?|$)/.test(id.replace(/\\/g, '/'))) return null;
      const css = postcss.parse(source, { from: id });
      let changed = false;
      css.walkAtRules('font-face', (face) => {
        const family = face.nodes.find((node) => node.type === 'decl' && node.prop === 'font-family');
        if (family?.value.replace(/["']/g, '').trim() !== 'vant-icon') return;
        face.walkDecls('src', (declaration) => {
          // Vant already ships this font inline. Keep its matching glyphs while
          // removing the CDN fallback, which violates the app's local-only CSP.
          const bundled = postcss.list.comma(declaration.value).filter((value) =>
            /^url\(\s*["']?data:font\/woff2[;,]/i.test(value));
          if (!bundled.length) throw new Error('Vant icon CSS is missing its bundled WOFF2 font');
          declaration.value = bundled.join(', ');
          changed = true;
        });
      });
      return changed ? { code: css.toString(), map: null } : null;
    },
  };
}

const isLoopbackDevOrigin = (value) =>
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(value || ''));

export function createDevProxyOriginRewrite(apiTarget) {
  let targetOrigin = '';
  try {
    targetOrigin = new URL(apiTarget).origin;
  } catch {
    return undefined;
  }
  return (proxy) => {
    proxy.on('proxyReq', (proxyReq, req) => {
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (fetchSite === 'cross-site') return;
      if (isLoopbackDevOrigin(req.headers.origin)) {
        proxyReq.setHeader('origin', targetOrigin);
      }
      if (isLoopbackDevOrigin(req.headers.referer)) {
        try {
          const parsed = new URL(req.headers.referer);
          proxyReq.setHeader('referer', `${targetOrigin}${parsed.pathname}${parsed.search}`);
        } catch {
          proxyReq.setHeader('referer', `${targetOrigin}/`);
        }
      }
    });
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const devPort = Number.parseInt(env.VITE_DEV_PORT || '3001', 10);
  const apiTarget = env.VITE_API_TARGET || 'http://localhost:8080';
  const configureProxy = createDevProxyOriginRewrite(apiTarget);
  const buildTime = env.VITE_BUILD_TIME || '';
  const buildId = mode === 'development' ? 'development' : process.env.APP_BUILD_ID || env.APP_BUILD_ID || new Date().toISOString();

  return {
    plugins: [
      bundledVantIconFont(),
      vue(),
      {
        name: 'release-version',
        generateBundle() {
          this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ buildId }) });
        },
      },
      mode === 'development' ? basicSsl() : null
    ].filter(Boolean),
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    define: {
      // 注入构建时间供 About.vue 使用
      'import.meta.env.VITE_BUILD_TIME': JSON.stringify(buildTime)
    },
    server: {
      port: Number.isNaN(devPort) ? 3001 : devPort,
      host: env.VITE_DEV_HOST || '127.0.0.1',
      // hmr config removed to let vite auto-detect
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0'
      },
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          secure: false,
          rewrite: (path) => path
        },
        '/uploads': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          secure: false,
        },
        '/socket.io': {
          target: apiTarget,
          changeOrigin: true,
          configure: configureProxy,
          ws: true,
        },
      },
    },
    css: {
      preprocessorOptions: {
        scss: {
          additionalData: `@use "@/assets/styles/variables.scss" as *;`,
          silenceDeprecations: ['legacy-js-api', 'import']
        },
      },
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      minify: true,
      rolldownOptions: {
        output: {
          // Vite 8 使用 Rolldown/Oxc 压缩器，需通过 output.minify.compress 剥离生产 console/debugger
          minify: mode === 'production'
            ? { compress: { dropConsole: true, dropDebugger: true } }
            : false,
          manualChunks(id) {
            if (!id.includes('node_modules')) {
              return undefined;
            }

            const normalizedId = id.replace(/\\/g, '/');
            if (/\/node_modules\/(vue|vue-router|pinia)\//.test(normalizedId)) {
              return 'vendor-vue';
            }
            if (normalizedId.includes('/node_modules/vant/')) {
              return 'vendor-vant';
            }
            if (normalizedId.includes('/node_modules/html5-qrcode/')) {
              return 'vendor-scan';
            }
            if (/\/node_modules\/(socket\.io-client|@socket\.io|engine\.io-client)\//.test(normalizedId)) {
              return 'vendor-realtime';
            }
            return undefined;
          },
        },
      },
    },
  };
});
