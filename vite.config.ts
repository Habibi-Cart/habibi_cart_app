import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'node:fs';
import {defineConfig} from 'vite';
import release from './src/data/releaseNotes.json' with { type: 'json' };

export default defineConfig(() => {
  const { version } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8'));
  return {
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __APP_DISPLAY_VERSION__: JSON.stringify(release.version === version ? release.label : `v${version}`),
    },
    build: { sourcemap: false },
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // Allow environments to opt out of hot reload and file watching.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
