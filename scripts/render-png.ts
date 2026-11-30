import sharp from 'sharp';
import type { Svg } from './types.ts';

const BASE_DENSITY = 72;
const RENDER_DENSITY_FACTOR = 2;

export function renderPng(source: Svg, width: number) {
  // Render at a higher density, then downsample for crisper PNGs.
  const density = Math.max(BASE_DENSITY, Math.ceil(BASE_DENSITY * RENDER_DENSITY_FACTOR * width / source.width));
  return sharp(Buffer.from(source.svg), { density })
    .resize({ width }).ensureAlpha().png().toBuffer({ resolveWithObject: true });
}
