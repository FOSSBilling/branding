import { Blob, Buffer as TextBuffer, Face, Font, Variation, shape } from 'harfbuzzjs';
import { mapNodesToParents, optimize, querySelectorAll } from 'svgo';
import type { XastElement, XastNode, XastParent } from 'svgo';

const supportedTypography = new Set(['font-family', 'font-size', 'font-weight', 'font-variation-settings', 'letter-spacing', 'text-anchor']);
const typographyProperty = /^(?:font(?:-[\w-]+)?|text-[\w-]+)$/;
const typographyDefaults = new Map([
  ['font-kerning', ['auto', 'normal']],
  ['font-optical-sizing', ['auto']],
  ['font-size-adjust', ['none']],
  ['text-align', ['start', 'left']],
  ['text-transform', ['none']],
  ['text-decoration', ['none']],
  ['text-decoration-line', ['none']],
  ['text-rendering', ['auto']],
  ['word-spacing', ['normal', '0', '0px']],
  ['direction', ['ltr']],
  ['unicode-bidi', ['normal']],
  ['writing-mode', ['horizontal-tb']],
  ['white-space', ['normal']],
  ['alignment-baseline', ['auto']],
  ['dominant-baseline', ['auto']],
  ['baseline-shift', ['baseline']],
]);

function inheritedTypography(run: XastElement, parents: Map<XastNode, XastParent>) {
  const typography = new Map<string, string>();
  for (let node: XastParent | undefined = run; node?.type === 'element'; node = parents.get(node)) {
    const attributes = new Map(Object.entries(node.attributes));
    // SVGO leaves CSS-only typography properties in the style attribute.
    const declarations = node.attributes.style?.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g) ?? [];
    for (const [, name, value] of declarations) attributes.set(name.toLowerCase(), value);
    for (const [name, rawValue] of attributes) {
      if (typography.has(name)) continue;
      if (!supportedTypography.has(name) && !typographyDefaults.has(name) && !typographyProperty.test(name)) continue;
      const value = rawValue.trim();
      if (value !== 'inherit') typography.set(name, value);
    }
  }
  return typography;
}

function svgNumber(value: string, attribute: string) {
  const number = Number(value.trim().replace(/px$/, ''));
  if (!Number.isFinite(number)) throw new Error(`Expected a number in wordmark ${attribute}: ${value}`);
  return number;
}

export function outlineWordmark(svg: string, fontData: Uint8Array, file: string) {
  const face = new Face(new Blob(fontData));
  const font = new Font(face);
  return optimize(svg, {
    path: file,
    plugins: ['convertStyleToAttrs', {
      name: 'outline-wordmark',
      fn(root) {
        const textElements = querySelectorAll(root, 'text').filter(node => node.type === 'element');
        if (!textElements.length) throw new Error(`${file}: the wordmark needs editable text.`);
        const parents = mapNodesToParents(root);
        for (const text of textElements) {
          // SVG editors may wrap a single line in a tspan when saving it.
          const content = text.children.filter(child => child.type === 'element' || (child.type === 'text' && child.value.trim()));
          const [first] = content;
          const run = content.length === 1 && first.type === 'element' && first.name === 'tspan' ? first : text;
          if (run.children.some(child => child.type === 'element')) {
            throw new Error(`${file}: use one line of text per wordmark text element.`);
          }
          const value = run.children.map(child => child.type === 'text' ? child.value : '').join('').trim().replace(/\s+/g, ' ');
          if (!value) throw new Error(`${file}: wordmark text is empty.`);
          const typography = inheritedTypography(run, parents);
          for (const [name, setting] of typography) {
            if (supportedTypography.has(name)) continue;
            const defaults = typographyDefaults.get(name) ?? ['normal'];
            if (name === 'font' || !defaults.includes(setting)) {
              throw new Error(`${file}: unsupported wordmark typography setting ${name}: ${setting}.`);
            }
          }
          const family = (typography.get('font-family') ?? 'Manrope').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
          if (family !== 'Manrope' || (typography.get('text-anchor') ?? 'start') !== 'start') {
            throw new Error(`${file}: wordmark text must use Manrope and start alignment.`);
          }
          const weight = typography.get('font-weight') ?? '400';
          const settings = typography.get('font-variation-settings') ?? 'normal';
          const variation = settings === 'normal'
            ? new Variation('wght', svgNumber(weight === 'normal' ? '400' : weight === 'bold' ? '700' : weight, 'font-weight'))
            : Variation.fromString(settings);
          if (variation?.tag !== 'wght') throw new Error(`${file}: use the Manrope weight axis for wordmark text.`);

          const spacing = typography.get('letter-spacing') ?? 'normal';
          const letterSpacing = spacing === 'normal' ? 0 : svgNumber(spacing, 'letter-spacing');
          const scale = svgNumber(typography.get('font-size') ?? '16', 'font-size') / face.upem;
          if (scale <= 0) throw new Error(`${file}: wordmark font-size must be positive.`);
          let x = svgNumber(run.attributes.x ?? text.attributes.x ?? '0', 'x');
          let y = svgNumber(run.attributes.y ?? text.attributes.y ?? '0', 'y');

          font.setVariations([variation]);
          const buffer = new TextBuffer();
          buffer.addText(value);
          buffer.guessSegmentProperties();
          shape(font, buffer);
          const glyphs = buffer.getGlyphInfos();
          const positions = buffer.getGlyphPositions();
          const paths: XastElement[] = [];
          for (const [index, glyph] of glyphs.entries()) {
            if (glyph.codepoint === 0) throw new Error(`${file}: Manrope cannot draw all characters in "${value}".`);
            const position = positions[index];
            const d = font.glyphToPath(glyph.codepoint);
            if (d) paths.push({
              type: 'element',
              name: 'path',
              attributes: { d, transform: `translate(${x + position.xOffset * scale} ${y - position.yOffset * scale}) scale(${scale} ${-scale})` },
              children: [],
            });
            x += position.xAdvance * scale;
            y -= position.yAdvance * scale;
            if (glyphs[index + 1]?.cluster !== glyph.cluster) x += letterSpacing;
          }
          for (const node of run === text ? [text] : [text, run]) {
            node.name = 'g';
            delete node.attributes.x;
            delete node.attributes.y;
            delete node.attributes['xml:space'];
          }
          run.children = paths;
        }
      },
    }, {
      name: 'removeAttrs',
      params: { attrs: ['font-.*', 'letter-spacing', 'text-anchor'] },
    }],
  }).data;
}
