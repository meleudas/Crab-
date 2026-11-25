import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const REQUIRED_ENV = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'] as const;

/**
 * Vite 8 / Rolldown: еквівалент rollup `manualChunks`.
 * Окремі вендорні групи, щоб жоден ассет не роздувався понад ~400 КБ.
 * `includeDependenciesRecursively: false`, щоб залежності (напр. d3 у recharts)
 * не зливалися в один чанк.
 */
const vendorGroups = [
  {
    name: 'react-vendor',
    test: /node_modules[\\/](?:react-dom|react|scheduler|react-router)[\\/]/,
    priority: 20,
  },
  {
    name: 'supabase-auth-vendor',
    test: /node_modules[\\/]@supabase[\\/]auth-js[\\/]/,
    priority: 22,
  },
  {
    name: 'supabase-postgrest-vendor',
    test: /node_modules[\\/]@supabase[\\/]postgrest-js[\\/]/,
    priority: 22,
  },
  {
    name: 'supabase-realtime-vendor',
    test: /node_modules[\\/]@supabase[\\/](?:realtime-js|phoenix)[\\/]/,
    priority: 22,
  },
  {
    name: 'supabase-storage-vendor',
    test: /node_modules[\\/]@supabase[\\/]storage-js[\\/]/,
    priority: 22,
  },
  { name: 'supabase-vendor', test: /node_modules[\\/]@supabase[\\/]/, priority: 20 },
  { name: 'query-vendor', test: /node_modules[\\/]@tanstack[\\/]/, priority: 20 },
  {
    name: 'charts-d3-vendor',
    test: /node_modules[\\/](?:victory-vendor|d3-[^\\/]+)[\\/]/,
    priority: 21,
  },
  {
    name: 'redux-vendor',
    test: /node_modules[\\/](?:react-redux|@reduxjs|reselect|immer)[\\/]/,
    priority: 21,
  },
  { name: 'recharts-vendor', test: /node_modules[\\/]recharts[\\/]/, priority: 20 },
  {
    name: 'date-vendor',
    test: /node_modules[\\/](?:react-day-picker|date-fns)[\\/]/,
    priority: 20,
  },
  {
    name: 'radix-vendor',
    test: /node_modules[\\/](?:@radix-ui|@floating-ui|cmdk)[\\/]/,
    priority: 20,
  },
  { name: 'lucide-vendor', test: /node_modules[\\/]lucide-react[\\/]/, priority: 20 },
  { name: 'vendor', test: /node_modules/, priority: 1 },
].map((g) => ({ ...g, includeDependenciesRecursively: false as const }));

export default defineConfig(({ command, mode }) => {
  // Продакшн-збірка без Supabase-змінних дає білу сторінку (клієнт падає при старті),
  // тому зупиняємо таку збірку одразу. Обхід — CRAB_ALLOW_MISSING_ENV=1 (напр. для smoke-збірок у CI).
  if (command === 'build' && mode === 'production' && process.env.CRAB_ALLOW_MISSING_ENV !== '1') {
    const env = loadEnv(mode, process.cwd(), 'VITE_');
    const missing = REQUIRED_ENV.filter((k) => !env[k]?.trim());
    if (missing.length > 0) {
      throw new Error(
        `Missing ${missing.join(', ')} for the production build (see apps/web/.env.example). ` +
          'Put them in apps/web/.env.production.local or the build environment.',
      );
    }
  }

  return {
    plugins: [react()],
    server: { port: 5173, strictPort: true, host: '127.0.0.1' },
    preview: { port: 5173, strictPort: true, host: '127.0.0.1' },
    build: {
      // Попередження з 400 КБ; жорстка стеля 450 КБ — scripts/check-bundle-size.js.
      chunkSizeWarningLimit: 400,
      rolldownOptions: {
        output: {
          codeSplitting: { groups: vendorGroups },
        },
      },
    },
  };
});
