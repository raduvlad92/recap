import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://therecap-fixture.invalid'),
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('fixture-only'),
  },
  plugins: [react()],
  resolve: {
    alias: [{
      find: /^(?:\.\/auth|(?:\.\/|\.\.\/)lib\/auth)$/,
      replacement: fileURLToPath(new URL('./fixture-auth.ts', import.meta.url)),
    }],
  },
});
