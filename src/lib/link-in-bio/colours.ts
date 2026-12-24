/**
 * Every colour on the public page, worked out from the venue's two colours so
 * that text always has at least 4.5 to 1 contrast against what is behind it.
 */

const DEFAULT_PRIMARY = '#005131';
const DEFAULT_SECONDARY = '#a57626';
const CREAM = '#fff7e8';

type Rgb = [number, number, number];

function parse(value: unknown, fallback: string): Rgb {
  const hex = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)) as Rgb;
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [light, dark] = [luminance(parse(a, '#000000')), luminance(parse(b, '#000000'))].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** Cream where it reads well, otherwise white or black, whichever is clearer. */
function readableOn(background: string): string {
  if (contrastRatio(CREAM, background) >= 4.5) return CREAM;
  return contrastRatio('#ffffff', background) >= contrastRatio('#000000', background) ? '#ffffff' : '#000000';
}

export interface PageColours {
  background: string;
  text: string;
  surface: string;
  border: string;
  button: string;
  buttonText: string;
  accent: string;
}

export function pageColours(primary: unknown, secondary: unknown): PageColours {
  const base = parse(primary, DEFAULT_PRIMARY);
  const background = toHex(base);
  const button = toHex(parse(secondary, DEFAULT_SECONDARY));
  const text = readableOn(background);
  const towardsText = parse(text, CREAM);
  const mix = (amount: number) => toHex(base.map((channel, i) => channel + (towardsText[i]! - channel) * amount) as Rgb);
  // Cards are lifted a little from the background, unless that would cost legibility.
  const lifted = mix(0.07);
  const surface = contrastRatio(text, lifted) >= 4.5 ? lifted : background;

  return {
    background,
    text,
    surface,
    border: mix(0.25),
    button,
    buttonText: readableOn(button),
    accent: contrastRatio(button, surface) >= 4.5 ? button : text,
  };
}
