type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [17, 22, 32];
/** Darkest neutral surface the primary is used on as text: the sidebar wash. */
const WASH: Rgb = [246, 246, 248];
const AA = 4.5;

function parse(hex: string): Rgb | undefined {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) return undefined;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function channel(value: number) {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb) {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function css(rgb: Rgb) {
  return `rgb(${rgb.map((c) => Math.round(c)).join(" ")})`;
}

/**
 * CSS variables for a white-label primary color, or undefined for an invalid value so the product
 * defaults stay in place. Text on a filled primary uses white or ink, whichever contrasts more.
 * The color used as text or icon (`--primary-text`, also the focus ring) is darkened until it
 * reaches 4.5:1 on white, on the sidebar wash and on the 9% tint, which are the surfaces it sits on.
 */
export function brandTokens(hex: string | undefined | null): Record<string, string> | undefined {
  const primary = hex ? parse(hex) : undefined;
  if (!primary) return undefined;
  const foreground = contrastRatio(primary, WHITE) >= contrastRatio(primary, INK) ? WHITE : INK;
  const tint = primary.map((c) => c * 0.09 + 255 * 0.91) as Rgb;
  const worst = (rgb: Rgb) =>
    Math.min(contrastRatio(rgb, WHITE), contrastRatio(rgb, WASH), contrastRatio(rgb, tint));
  let text = primary;
  for (let i = 0; i < 80 && worst(text) < AA; i += 1) {
    text = text.map((c) => c * 0.95) as Rgb;
  }
  return {
    "--primary": css(primary),
    "--primary-foreground": css(foreground),
    "--primary-text": css(text),
    "--ring": css(text)
  };
}
