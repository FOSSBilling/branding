#!/usr/bin/env node
import { readFile, writeFile, mkdir, readdir, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import type { OutputInfo } from 'sharp';
import type { Asset, AssetManifest, Svg, Variant } from './types.ts';
import { composeArtwork, squareSvg } from './compose-artwork.ts';
import { createPreview } from './create-preview.ts';
import { outlineWordmark } from './outline-wordmark.ts';
import { renderPng } from './render-png.ts';

// Remove obsolete generated files after all inputs and destinations are checked.

const help = `Optimise FOSSBilling SVG masters, then generate PNGs, favicons, a preview, and an asset manifest.

Usage: node scripts/generate-assets.ts [options]
  --config PATH   Configuration file (default: export.config.json)
  --help          Show this help

Paths in the configuration file are relative to the configuration file.
The complete bundle is written to dist/ and the main SVGs are mirrored in assets/.
Existing exports are overwritten and obsolete generated files are removed.
`;

const FAVICON_PNG_SIZE = 180;
const manropeFont = fileURLToPath(new URL('../source/fonts/Manrope/Manrope-VariableFont_wght.ttf', import.meta.url));

const VARIANT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAIN_SVG = /^fossbilling-(?:icon|logo)\.svg$/;
const LEGACY_ICO = /^favicon\/favicon\.ico$/;
const OTHER_EXPORT = /^(?:png\/icon\/fossbilling-icon-\d+\.png|png\/logo\/fossbilling-logo-\d+w\.png|favicon\/(?:favicon\.svg|apple-touch-icon\.png))$/;

function sizes(value: unknown, name: string): number[] {
  if (!Array.isArray(value) || value.some(n => !Number.isInteger(n) || n < 1 || n > 4096)) {
    throw new Error(`${name} must be an array of integer sizes from 1 to 4096.`);
  }
  return [...new Set(value)].sort((a, b) => a - b);
}

async function measureSvg(svg: string, label: string): Promise<Svg> {
  const { format, width, height } = await sharp(Buffer.from(svg)).metadata();
  if (format !== 'svg' || !width || !height) throw new Error(`Invalid SVG: ${label}`);
  return { svg, width, height };
}

interface ExportConfig {
  iconSizes?: unknown;
  logoWidths?: unknown;
  artwork?: { icon?: unknown; wordmark?: unknown };
  variants?: Record<string, unknown>;
}

async function loadVariants(config: ExportConfig, configDir: string) {
  if (!config.variants || typeof config.variants !== 'object' || Array.isArray(config.variants)
      || !Object.keys(config.variants).length) throw new Error('Configure at least one variant.');
  const artwork = config.artwork;
  if (typeof artwork?.icon !== 'string' || typeof artwork.wordmark !== 'string') {
    throw new Error('Configure SVG paths for artwork.icon and artwork.wordmark.');
  }
  const iconPath = path.resolve(configDir, artwork.icon);
  const wordmarkPath = path.resolve(configDir, artwork.wordmark);
  const wallet = await readFile(iconPath, 'utf8');
  if (/<(?:[\w-]+:)?text\b/i.test(wallet)) throw new Error(`${iconPath}: use paths for the wallet lettering.`);
  const wordmark = outlineWordmark(await readFile(wordmarkPath, 'utf8'), await readFile(manropeFont), wordmarkPath);

  const variants: Variant[] = [];
  for (const [name, background] of Object.entries(config.variants)) {
    if (!VARIANT_NAME.test(name)) throw new Error(`Invalid variant name: ${name}`);
    if (background !== 'light' && background !== 'dark') {
      throw new Error(`${name} must use the light or dark treatment.`);
    }
    const composed = composeArtwork(wallet, wordmark, background);
    const icon = await measureSvg(composed.icon, `${name} icon`);
    const logo = await measureSvg(composed.logo, `${name} logo`);
    const square = await measureSvg(squareSvg(icon.svg, `${name} icon`), `${name} favicon`);
    variants.push({ name, background, icon, logo, square });
  }
  return { variants, sources: [iconPath, wordmarkPath, manropeFont] };
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: 'export.config.json' },
    help: { type: 'boolean', default: false },
  }});
  if (values.help) { console.log(help); return; }
  const configPath = path.resolve(values.config);
  const configDir = path.dirname(configPath);
  const config: ExportConfig = JSON.parse(await readFile(configPath, 'utf8'));
  const iconSizes = sizes(config.iconSizes ?? [128, 256, 512], 'iconSizes');
  const logoWidths = sizes(config.logoWidths ?? [600, 1200], 'logoWidths');
  const output = path.resolve(configDir, 'dist');
  const assetsOutput = path.resolve(configDir, 'assets');
  const { variants, sources } = await loadVariants(config, configDir);
  // Dereference symlinks so a destination linked to a source cannot bypass the guards below.
  async function canonical(file: string): Promise<string> {
    try {
      return await realpath(file);
    } catch {
      const dir = await realpath(path.dirname(file)).catch(() => path.resolve(path.dirname(file)));
      return path.join(dir, path.basename(file));
    }
  }
  const sourcePaths = new Set(await Promise.all(sources.map(canonical)));
  const exports: { asset: Asset; data: string | Buffer }[] = [];
  function add(relative: string, content: string | { data: Buffer; info: OutputInfo }, type: Asset['type'], variant: string | null) {
    const isSvg = typeof content === 'string';
    const asset: Asset = { path: relative, variant, type, format: isSvg ? 'svg' : 'png' };
    if (!isSvg) {
      asset.width = content.info.width;
      asset.height = content.info.height;
    }
    exports.push({ asset, data: isSvg ? content : content.data });
    return asset;
  }
  for (const variant of variants) {
    const prefix = variant.name;
    for (const type of ['icon', 'logo'] as const) {
      add(`${prefix}/fossbilling-${type}.svg`, variant[type].svg, type, prefix);
    }
    for (const size of iconSizes) {
      add(`${prefix}/png/icon/fossbilling-icon-${size}.png`, await renderPng(variant.square, size), 'icon', prefix);
    }
    for (const width of logoWidths) {
      add(`${prefix}/png/logo/fossbilling-logo-${width}w.png`, await renderPng(variant.logo, width), 'logo', prefix);
    }
    add(`${prefix}/favicon/favicon.svg`, variant.square.svg, 'favicon', prefix);
    add(`${prefix}/favicon/apple-touch-icon.png`, await renderPng(variant.square, FAVICON_PNG_SIZE), 'apple-touch-icon', prefix);
  }
  const preview = add('preview.png', await createPreview(variants, manropeFont), 'preview', null);
  preview.variants = variants.map(({ name }) => name);
  const manifest: AssetManifest = { exportedAt: new Date().toISOString(), files: exports.map(({ asset }) => asset) };
  const files = new Map<string, string | Buffer>();
  for (const { asset, data } of exports) {
    files.set(path.join(output, asset.path), data);
    if (MAIN_SVG.test(path.posix.basename(asset.path))) files.set(path.join(assetsOutput, asset.path), data);
  }
  files.set(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const targets = new Set<string>();
  for (const file of files.keys()) {
    const target = await canonical(file);
    if (sourcePaths.has(target)) throw new Error(`Output would overwrite a source: ${target}`);
    if (targets.has(target)) throw new Error(`Output paths overlap: ${target}`);
    targets.add(target);
  }
  const obsolete = new Set<string>();
  for (const directory of [assetsOutput, output]) {
    const directories = [directory];
    for (const current of directories) {
      const entries = await readdir(current, { withFileTypes: true })
        .catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
      for (const entry of entries) {
        const file = path.join(current, entry.name);
        if (entry.isDirectory()) { directories.push(file); continue; }
        if (files.has(file)) continue;
        const [variant, ...segments] = path.relative(directory, file).split(path.sep);
        if (!VARIANT_NAME.test(variant)) continue;
        const relative = segments.join('/');
        const recognised = MAIN_SVG.test(relative) || LEGACY_ICO.test(relative)
          || (directory === output && OTHER_EXPORT.test(relative));
        if (!recognised) continue;
        if (sourcePaths.has(await canonical(file))) throw new Error(`Output would remove a source: ${file}`);
        obsolete.add(file);
      }
    }
  }
  for (const [file, data] of files) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  for (const file of obsolete) await rm(file);
  console.log(`Generated ${exports.length} assets and manifest in ${output}`);
  console.log(`Mirrored ${variants.length * 2} optimised SVGs in ${assetsOutput}`);
  if (obsolete.size) console.log(`Removed ${obsolete.size} obsolete generated files`);
}

main().catch(error => { console.error(`Asset generation failed: ${error.message}`); process.exitCode = 1; });
