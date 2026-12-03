import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 4203,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
