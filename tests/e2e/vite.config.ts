import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  envDir: false,
  plugins: [react()],
  resolve: {
    alias: [{
      find: /^(?:\.\/auth|(?:\.\/|\.\.\/)lib\/auth)$/,
      replacement: fileURLToPath(new URL('./fixture-auth.ts', import.meta.url)),
    }],
  },
});
