import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {defineConfig} from 'vite';

const NATIVE_RUNTIME_VERSION = 1;

function computeDeterministicBuildId(rootDir: string, appVersion: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(`version:${appVersion}\n`);
  hash.update(`runtime:${NATIVE_RUNTIME_VERSION}\n`);

  const addFileDigest = (absPath: string, relLabel: string) => {
    try {
      const data = fs.readFileSync(absPath);
      hash.update(`file:${relLabel}\n`);
      hash.update(data);
      hash.update('\n');
    } catch {
      // Ignore missing optional files
    }
  };

  addFileDigest(path.join(rootDir, 'index.html'), 'index.html');

  const srcDir = path.join(rootDir, 'src');
  if (fs.existsSync(srcDir)) {
    const entries: Array<{ abs: string; rel: string }> = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          if (/\.test\.[tj]sx?$/.test(entry.name)) continue;
          const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
          entries.push({ abs, rel });
        }
      }
    };
    walk(srcDir);
    entries.sort((a, b) => a.rel.localeCompare(b.rel));
    for (const item of entries) {
      if (/\.(ts|tsx|js|jsx|css|json|html|svg)$/.test(item.rel)) {
        addFileDigest(item.abs, item.rel);
      } else {
        try {
          const stat = fs.statSync(item.abs);
          hash.update(`asset:${item.rel}:${stat.size}\n`);
        } catch {
          // ignore
        }
      }
    }
  }

  return `b-${hash.digest('hex').slice(0, 12)}`;
}

export default defineConfig(() => {
  const rootDir = __dirname;
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8')
  ) as { version?: string };
  const appVersion = pkg.version || '1.1.0';
  const otaChannel = (process.env.VITE_OTA_CHANNEL || 'production').trim() || 'production';
  const buildId =
    (process.env.VITE_BUILD_ID || '').trim() || computeDeterministicBuildId(rootDir, appVersion);
  const buildTime = new Date().toISOString();

  return {
    define: {
      __ATOMIZE_APP_VERSION__: JSON.stringify(appVersion),
      __ATOMIZE_BUILD_ID__: JSON.stringify(buildId),
      __ATOMIZE_OTA_CHANNEL__: JSON.stringify(otaChannel),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          // Stamp OTA build metadata directly into dist/ so the server automatically
          // detects every new publish without requiring manual zip/manifest steps.
          if (fs.existsSync(distDir)) {
            const meta = {
              version: appVersion,
              buildId,
              buildTime,
              channel: otaChannel,
              minNativeVersion: NATIVE_RUNTIME_VERSION,
            };
            fs.writeFileSync(
              path.join(distDir, 'ota-meta.json'),
              `${JSON.stringify(meta, null, 2)}\n`,
              'utf8'
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
