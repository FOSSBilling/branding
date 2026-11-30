import type { TestContext } from 'node:test';
import type { AssetManifest, Background } from '../scripts/types.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, access, readdir, copyFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import sharp from 'sharp';
import { outlineWordmark } from '../scripts/outline-wordmark.ts';

const exec = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/generate-assets.ts', import.meta.url));
const wordmarkSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="64" height="24" viewBox="0 0 64 24">
  <g style="font-family:Manrope;font-size:20px;direction:ltr;word-spacing:0px;text-align:start;text-decoration:none;text-transform:none">
    <text x="39" y="20" style="font-kerning : auto; font-variation-settings : 'wght' 700; font-style:normal"><tspan>H</tspan></text>
  </g>
</svg>`;

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'branding-export-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'wallet.svg'), `
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24" viewBox="0 0 32 24">
  <path fill="#0785bc" d="M0 0h32v24H0z"/>
  <path id="wallet-outline" fill="#83909e" d="M0 0h2v24H0z"/>
</svg>`);
  await writeFile(path.join(root, 'wordmark.svg'), wordmarkSvg);
  const variants: Record<string, Background> = {
    'light-background': 'light',
    'dark-background': 'dark',
  };
  const config = {
    iconSizes: [128, 256], logoWidths: [600],
    artwork: { icon: 'wallet.svg', wordmark: 'wordmark.svg' },
    variants,
  };
  return {
    root, config,
    async generate(exportConfig: Partial<typeof config> = config) {
      const configPath = path.join(root, 'export.config.json');
      await writeFile(configPath, JSON.stringify(exportConfig));
      return exec(process.execPath, [script, '--config', configPath]);
    },
  };
}

test('catalogs all published assets with a UTC timestamp and accurate raster dimensions', async t => {
  const { root, generate } = await fixture(t);
  const started = Date.now();
  await generate();
  const manifest: AssetManifest = JSON.parse(await readFile(path.join(root, 'dist/manifest.json'), 'utf8'));
  assert.match(manifest.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(Date.parse(manifest.exportedAt) >= started && Date.parse(manifest.exportedAt) <= Date.now());
  const dist = path.join(root, 'dist');
  const entries = await readdir(dist, { recursive: true, withFileTypes: true });
  const paths = entries.filter(entry => entry.isFile() && entry.name !== 'manifest.json')
    .map(entry => path.relative(dist, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  assert.deepEqual(manifest.files.map(asset => asset.path).sort(), paths.sort());
  let mirrorCount = 0;
  for (const asset of manifest.files) {
    if (asset.type === 'preview') {
      assert.equal(asset.variant, null);
      assert.deepEqual(asset.variants, ['light-background', 'dark-background']);
    } else {
      assert.ok(asset.variant !== null && ['light-background', 'dark-background'].includes(asset.variant));
    }
    assert.ok(['icon', 'logo', 'favicon', 'apple-touch-icon', 'preview'].includes(asset.type));
    assert.equal(asset.format, path.extname(asset.path).slice(1));
    const data = await readFile(path.join(dist, asset.path));
    if (asset.format === 'png') {
      assert.equal(asset.width, data.readUInt32BE(16));
      assert.equal(asset.height, data.readUInt32BE(20));
    } else if (asset.type === 'icon' || asset.type === 'logo') {
      assert.deepEqual(await readFile(path.join(root, 'assets', asset.path)), data);
      mirrorCount++;
    }
  }
  assert.equal(mirrorCount, 4);
});

test('applies both background treatments to the shared wallet and wordmark', async t => {
  const { root, config, generate } = await fixture(t);
  config.iconSizes = [];
  config.logoWidths = [64];
  await generate();
  for (const [variant, wordmarkColour] of [['light-background', 0], ['dark-background', 255]] as const) {
    const directory = path.join(root, 'dist', variant);
    const icon = await readFile(path.join(directory, 'fossbilling-icon.svg'), 'utf8');
    const logo = await readFile(path.join(directory, 'fossbilling-logo.svg'), 'utf8');
    assert.doesNotMatch(logo, /<text\b/);
    for (const svg of [icon, logo]) {
      const outline = svg.match(/<path\b[^>]*\sid="wallet-outline"[^>]*>/)?.[0];
      if (variant === 'dark-background') {
        assert.ok(outline);
        assert.match(outline, /\sfill="#83909e"/);
      } else {
        assert.equal(outline, undefined);
      }
    }
    const { data, info } = await sharp(path.join(directory, 'png/logo/fossbilling-logo-64w.png'))
      .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const start = (y * info.width + x) * 4;
      return [...data.subarray(start, start + 4)];
    };
    assert.deepEqual(pixel(12, 12), [7, 133, 188, 255]);
    assert.deepEqual(pixel(44, 12), [wordmarkColour, wordmarkColour, wordmarkColour, 255]);
  }
});

test('removes obsolete sizes and variants and refreshes the manifest while retaining unrelated files', async t => {
  const { root, config, generate } = await fixture(t);
  await generate();
  await writeFile(path.join(root, 'dist', 'manifest.json'), '{}');
  await writeFile(path.join(root, 'dist', 'notes.txt'), 'keep');
  // Stale ICO favicons from previous exports are legacy outputs and must be removed.
  await writeFile(path.join(root, 'dist/light-background/favicon/favicon.ico'), 'stale');
  await writeFile(path.join(root, 'dist/dark-background/favicon/favicon.ico'), 'stale');
  config.iconSizes = [128];
  delete config.variants['dark-background'];
  await generate();
  for (const relative of [
    'dist/light-background/png/icon/fossbilling-icon-256.png',
    'dist/dark-background/png/icon/fossbilling-icon-128.png',
    'dist/dark-background/png/logo/fossbilling-logo-600w.png',
    'dist/dark-background/favicon/favicon.svg', 'dist/dark-background/favicon/favicon.ico',
    'dist/light-background/favicon/favicon.ico',
    'dist/dark-background/favicon/apple-touch-icon.png',
    'dist/dark-background/fossbilling-icon.svg', 'dist/dark-background/fossbilling-logo.svg',
    'assets/dark-background/fossbilling-icon.svg', 'assets/dark-background/fossbilling-logo.svg',
  ]) await assert.rejects(access(path.join(root, relative)), { code: 'ENOENT' });
  await access(path.join(root, 'dist/light-background/png/icon/fossbilling-icon-128.png'));
  assert.equal(await readFile(path.join(root, 'dist/notes.txt'), 'utf8'), 'keep');
  const manifest: AssetManifest = JSON.parse(await readFile(path.join(root, 'dist/manifest.json'), 'utf8'));
  assert.ok(manifest.exportedAt);
  assert.ok(manifest.files.every(asset => asset.type === 'preview' || asset.variant === 'light-background'));
  assert.ok(!manifest.files.some(asset => asset.path.endsWith('fossbilling-icon-256.png')));
});

test('requires both PNG size lists in the export config', async t => {
  const { config, generate } = await fixture(t);
  const { iconSizes, logoWidths, ...artworkConfig } = config;
  await assert.rejects(generate({ ...artworkConfig, logoWidths }), /iconSizes must be an array/);
  await assert.rejects(generate({ ...artworkConfig, iconSizes }), /logoWidths must be an array/);
});

test('invalid inputs leave existing exports intact', async t => {
  const { root, config, generate } = await fixture(t);
  await generate();
  const exported = path.join(root, 'assets/light-background/fossbilling-logo.svg');
  const before = await readFile(exported);
  config.iconSizes = [];
  config.artwork.wordmark = 'missing.svg';
  await assert.rejects(generate(), /ENOENT/);
  await copyFile(path.join(root, config.artwork.icon), path.join(root, config.artwork.wordmark));
  await assert.rejects(generate(), /wordmark needs editable text/);
  await writeFile(path.join(root, config.artwork.wordmark), wordmarkSvg.replace('font-style:normal', 'font-style:italic'));
  await assert.rejects(generate(), /unsupported wordmark typography setting font-style: italic/);
  assert.deepEqual(await readFile(exported), before);
  await access(path.join(root, 'dist/light-background/png/icon/fossbilling-icon-128.png'));
});

test('rejects typography the wordmark outliner cannot preserve', async () => {
  const font = await readFile(new URL('../source/fonts/Manrope/Manrope-VariableFont_wght.ttf', import.meta.url));
  for (const setting of [
    "font-feature-settings:'liga' 0",
    'text-align:center',
    'text-transform:uppercase',
    'word-spacing:3px',
    'direction:rtl',
    'text-decoration:underline',
  ]) {
    const svg = wordmarkSvg.replace('font-style:normal', setting);
    assert.throws(() => outlineWordmark(svg, font, 'wordmark.svg'), new RegExp(`unsupported wordmark typography setting ${setting.split(':')[0]}:`));
  }
});

test('previews configured background treatments and refreshes when variants are removed', async t => {
  const { root, config, generate } = await fixture(t);
  delete config.variants['dark-background'];
  config.variants.night = 'dark';
  await generate();
  const file = path.join(root, 'dist/preview.png');
  const original = await readFile(file);
  const image = await sharp(original).raw().toBuffer({ resolveWithObject: true });
  assert.equal(image.info.width, 1200);
  assert.equal(image.info.height, 880);
  assert.equal(image.info.channels, 3);
  const pixel = (x: number, y: number) => [...image.data.subarray((y * image.info.width + x) * 3, (y * image.info.width + x) * 3 + 3)];
  assert.deepEqual(pixel(25, 115), [255, 255, 255]);
  assert.deepEqual(pixel(25, 365), [23, 28, 36]);
  assert.deepEqual(pixel(25, 615), [0, 0, 0]);
  // Blue fixture artwork appears in the full-logo, standalone and favicon positions.
  for (const [x, y] of [[50, 175], [1000, 210], [725, 285], [810, 280]]) {
    assert.deepEqual(pixel(x, y), [7, 133, 188]);
  }
  delete config.variants.night;
  await generate();
  const updated = await readFile(file);
  assert.notDeepEqual(updated, original);
  assert.equal((await sharp(updated).metadata()).height, 380);
  const manifest: AssetManifest = JSON.parse(await readFile(path.join(root, 'dist/manifest.json'), 'utf8'));
  const entry = manifest.files.find(asset => asset.type === 'preview');
  assert.ok(entry);
  assert.equal(entry.path, 'preview.png');
  assert.equal(entry.variant, null);
  assert.deepEqual(entry.variants, ['light-background']);
  assert.equal(entry.width, 1200);
  assert.equal(entry.height, 380);
});
