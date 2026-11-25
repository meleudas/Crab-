import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const REQUIRED_ENV = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'] as const;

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
  };
});
