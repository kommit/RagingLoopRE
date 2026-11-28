import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { createRagingLoopAssetPlugin } from './server/assetMiddleware.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTED_DIR = path.resolve(__dirname, '../../assets_extracted');

export default defineConfig({
  plugins: [react(), createRagingLoopAssetPlugin(EXTRACTED_DIR)],
  server: {
    port: 5173,
    strictPort: false,
  },
  optimizeDeps: {
    exclude: ['@wasm-audio-decoders/ogg-vorbis'],
  },
});
