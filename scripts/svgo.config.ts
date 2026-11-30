import type { Config } from 'svgo';

// Keep IDs and viewBox data intact. Compare raster renders when changing optimisations.
export default {
  multipass: false,
  plugins: [
    'removeDoctype',
    'removeXMLProcInst',
    'removeComments',
    'removeMetadata',
    'removeEditorsNSData',
    'cleanupAttrs',
    'convertStyleToAttrs',
    'convertColors',
    'removeUnusedNS',
    'sortAttrs',
    { name: 'convertPathData', params: { floatPrecision: 5 } },
  ],
  js2svg: { pretty: false, finalNewline: true },
} satisfies Config;
