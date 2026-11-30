import { optimize, querySelectorAll } from 'svgo';
import type { XastElement, XastRoot } from 'svgo';
import svgoConfig from './svgo.config.ts';
import type { Background } from './types.ts';

function svgRoot(root: XastRoot) {
  const svg = root.children.find(node => node.type === 'element');
  if (svg?.type !== 'element' || svg.name !== 'svg') throw new Error('Artwork needs an SVG root.');
  return svg;
}

function viewBox(svg: XastElement, label: string) {
  const numbers = svg.attributes.viewBox?.trim().split(/[\s,]+/).map(Number) ?? [];
  const [x, y, width, height] = numbers;
  if (numbers.length !== 4 || !numbers.every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error(`${label} needs a valid viewBox on its root SVG.`);
  }
  return { x, y, width, height };
}

export function squareSvg(svg: string, label: string) {
  return optimize(svg, {
    js2svg: svgoConfig.js2svg,
    plugins: [{
      name: 'square-viewport',
      fn(root) {
        const artwork = svgRoot(root);
        const { x, y, width, height } = viewBox(artwork, label);
        const side = Math.max(width, height);
        artwork.attributes.width = artwork.attributes.height = String(side);
        artwork.attributes.viewBox = `${x - (side - width) / 2} ${y - (side - height) / 2} ${side} ${side}`;
      },
    }],
  }).data;
}

export function composeArtwork(icon: string, wordmark: string, background: Background) {
  let wallet: XastElement | undefined;
  const iconSvg = optimize(icon, {
    ...svgoConfig,
    plugins: [
      ...svgoConfig.plugins,
      ...(background === 'light' ? [{ name: 'removeElementsByAttr' as const, params: { id: 'wallet-outline' } }] : []),
      { name: 'read-wallet', fn: root => { wallet = svgRoot(root); } },
    ],
  }).data;
  if (!wallet) throw new Error('The wallet artwork needs an SVG root.');
  const walletElement: XastElement = wallet;

  const logo = optimize(wordmark, {
    ...svgoConfig,
    plugins: [...svgoConfig.plugins, {
      name: 'combine-wallet-and-wordmark',
      fn(root) {
        const svg = svgRoot(root);
        const { x, y, height } = viewBox(svg, 'The wordmark');
        const walletBox = viewBox(walletElement, 'The wallet');

        if (background === 'dark') {
          for (const node of querySelectorAll(svg, '[fill]')) {
            if (node.type === 'element' && node.attributes.fill !== 'none') node.attributes.fill = '#fff';
          }
          svg.attributes.fill = '#fff';
        }
        svg.children.unshift({
          ...walletElement,
          attributes: {
            ...walletElement.attributes,
            id: 'wallet',
            x: String(x),
            y: String(y),
            width: String(height * walletBox.width / walletBox.height),
            height: String(height),
            fill: '#000',
          },
        });
      },
    }],
  }).data;
  return { icon: iconSvg, logo };
}
