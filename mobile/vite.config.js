import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { resolve } from 'path';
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

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const devPort = Number.parseInt(env.VITE_DEV_PORT || '3001', 10);
  const apiTarget = env.VITE_API_TARGET || 'http://localhost:8080';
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
        '@': resolve(__dirname, 'src'),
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
          secure: false,
          rewrite: (path) => path
        },
        '/uploads': {
          target: apiTarget,
          changeOrigin: true,
          secure: false,
        },
        '/socket.io': {
          target: apiTarget,
          changeOrigin: true,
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
    esbuild: {
      // 生产构建时移除 console 和 debugger
      drop: mode === 'production' ? ['console', 'debugger'] : [],
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      minify: true,
      rollupOptions: {
        output: {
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
