import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';
const pdfResources = { name: 'local-pdf-resources', closeBundle() {
  for (const resource of ['cmaps','standard_fonts','wasm','iccs']) cpSync(resolve('node_modules/pdfjs-dist',resource),resolve('dist/renderer/pdf-assets',resource),{recursive:true});
} };
export default defineConfig({ plugins: [react(),pdfResources], base: './', build: { outDir: 'dist/renderer', emptyOutDir: true, sourcemap: false }, server: { host: '127.0.0.1' } });
