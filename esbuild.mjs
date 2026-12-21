// Build de cl-job-radar (Electron): main, preload, renderer y CLI headless.
// Uso: node esbuild.mjs [--watch]
import { build, context } from 'esbuild';
import { cp, mkdir, rm, readdir, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  absWorkingDir: root,
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
};

const targets = [
  {
    ...common,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist/main/main.js',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    // electron y los módulos nativos/JS pesados se resuelven en tiempo de ejecución desde node_modules.
    external: ['electron', 'docx', 'mammoth'],
  },
  {
    ...common,
    entryPoints: ['src/preload/preload.ts'],
    outfile: 'dist/preload/preload.js',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  },
  {
    ...common,
    entryPoints: ['src/renderer/main.ts'],
    outfile: 'dist/renderer/main.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
  },
  {
    ...common,
    entryPoints: ['src/cli/index.ts'],
    outfile: 'dist/cli/index.js',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    banner: { js: '#!/usr/bin/env node' },
  },
];

const FONT_COPIES = [
  ['@fontsource-variable/bricolage-grotesque/files', [/^bricolage-grotesque-latin-wght-normal\.woff2$/]],
  ['@fontsource/ibm-plex-sans/files', [/^ibm-plex-sans-latin-(400|500|600)-normal\.woff2$/, /^ibm-plex-sans-latin-400-italic\.woff2$/]],
  ['@fontsource/ibm-plex-mono/files', [/^ibm-plex-mono-latin-(400|500)-normal\.woff2$/]],
];

async function copyFonts() {
  const fontsOut = path.join(dist, 'renderer', 'fonts');
  await mkdir(fontsOut, { recursive: true });
  for (const [pkgDir, patterns] of FONT_COPIES) {
    const dir = path.join(root, 'node_modules', pkgDir);
    let files = [];
    try {
      files = await readdir(dir);
    } catch {
      console.warn(`[fonts] no se encontró ${pkgDir} (¿falta npm install?)`);
      continue;
    }
    for (const f of files) {
      if (patterns.some((re) => re.test(f))) {
        await cp(path.join(dir, f), path.join(fontsOut, f));
      }
    }
  }
}

async function copyStatic() {
  await mkdir(path.join(dist, 'renderer'), { recursive: true });
  await cp(path.join(root, 'src/renderer/index.html'), path.join(dist, 'renderer/index.html'));
  // El CSS lo procesa esbuild (resuelve url() y minifica); las fuentes se copian aparte.
  await build({
    ...common,
    entryPoints: ['src/renderer/styles.css'],
    outfile: 'dist/renderer/styles.css',
    // Las fuentes se copian a dist/renderer/fonts y se referencian con ruta relativa desde el CSS.
    external: ['*.woff2'],
  });
}

async function run() {
  if (!watch) await rm(dist, { recursive: true, force: true });
  if (watch) {
    for (const t of targets) {
      const ctx = await context(t);
      await ctx.watch();
    }
    await copyStatic();
    await copyFonts();
    console.log('[watch] esperando cambios…');
  } else {
    await Promise.all(targets.map((t) => build(t)));
    await copyStatic();
    await copyFonts();
    await access(path.join(dist, 'main/main.js'), constants.R_OK);
    console.log('[build] listo → dist/');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
