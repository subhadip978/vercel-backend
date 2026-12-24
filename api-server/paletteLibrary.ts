import type { GeneratedFile } from './aiService';

/**
 * Curated palette library (minimized C1).
 *
 * Palettes are defined in terms of the template's token families
 * (ocean, lagoon, grape, blossom, mint, sunset, midnight, electric,
 * limepop, flare, coffee, brown, cream, sand, ink + default Tailwind
 * neutrals). The first three palettes are JS-Mastery-inspired
 * (Xora deep-navy SaaS, Brainwave AI, Zentry-style Sky Violet) and win
 * keyword ties because they appear first in this list.
 * Selection is deterministic (keyword scoring over the user prompt) and the
 * selected palette is injected into the generation prompt as a locked block:
 * the LLM must not invent or substitute colors.
 *
 * Approved text/background pairs are restricted to combinations that pass
 * WCAG contrast thresholds (validated in tests); the model may only pair
 * text/backgrounds from the approved list.
 */
export interface PalettePair {
  text: string; // token shade, e.g. 'cream' or 'ocean-200'
  on: string; // token shade, e.g. 'ocean-950'
}

export interface PaletteDef {
  id: string;
  name: string;
  mood: string;
  keywords: string[];
  colors: {
    background: string;
    surface: string;
    altSurface: string;
    primary: string;
    accent: string;
    highlight: string;
    text: string;
    muted: string;
  };
  gradients: string[];
  allowedHues: string[];
  recipe: string;
  pairs: PalettePair[];
}

const NEUTRALS = ['white', 'black', 'zinc', 'gray', 'slate', 'stone', 'transparent', 'cream', 'ink'];

export const PALETTES: PaletteDef[] = [
  {
    id: 'midnight-saas',
    name: 'Midnight SaaS',
    mood: 'JS-Mastery style deep-navy premium SaaS with electric glow (default)',
    keywords: ['saas', 'dashboard', 'analytics', 'fintech', 'payments', 'platform', 'software', 'startup', 'productivity'],
    colors: { background: 'midnight-900', surface: 'midnight-800', altSurface: 'midnight-600', primary: 'midnight-300', accent: 'electric-300', highlight: 'limepop-300', text: 'midnight-50', muted: 'midnight-100' },
    gradients: ['bg-midnight-glow', 'bg-electric-gradient'],
    allowedHues: [...NEUTRALS, 'midnight', 'electric', 'limepop', 'ocean', 'grape', 'lagoon'],
    recipe:
      'Hero: bg-midnight-900 page with a bg-midnight-glow layered gradient, large blurred glow orbs (absolute rounded-full bg-electric-300/20 blur-[120px] and bg-midnight-300/30 blur-[160px] behind the headline/product), and a subtle fine grid. Headings text-midnight-50 font-bold tracking-tight, body text-midnight-100, small accent labels/captions text-limepop-300 uppercase. Cards: layered surfaces from bg-midnight-800 to bg-midnight-600 gradients with border-white/10 rounded-3xl shadow-inset-highlight; alternate a highlighted plan/feature card with a bg-midnight-glow gradient. CTA: gradient-border button (p-[1.5px] bg-electric-gradient wrapper, inner bg-midnight-900) or solid bg-midnight-300 text-white shadow-glow-electric with an electric glow line on hover (before/after gradient strip). Pricing toggle active pill bg-electric-gradient. Footer: bg-midnight-950 text-midnight-100.',
    pairs: [
      { text: 'midnight-50', on: 'midnight-900' },
      { text: 'midnight-100', on: 'midnight-900' },
      { text: 'white', on: 'midnight-300' },
      { text: 'limepop-300', on: 'midnight-900' },
    ],
  },
  {
    id: 'brainwave-ai',
    name: 'Brainwave AI',
    mood: 'Dark violet AI with rainbow conic celebration accents',
    keywords: ['ai', 'artificial intelligence', 'chatbot', 'copilot', 'llm', 'generative', 'futuristic', 'neon', 'cyber', 'space'],
    colors: { background: 'midnight-950', surface: 'grape-950', altSurface: 'midnight-800', primary: 'grape-400', accent: 'flare-300', highlight: 'amber-300', text: 'white', muted: 'grape-200' },
    gradients: ['bg-brainwave-conic', 'bg-aurora', 'bg-midnight-glow'],
    allowedHues: [...NEUTRALS, 'midnight', 'grape', 'flare', 'blossom', 'electric', 'amber'],
    recipe:
      'Hero: bg-midnight-950 with radial violet glows (bg-grape-500/20 blur-[160px] orbs) and fine grid/circle geometry lines. Centerpiece or celebratory ring: a thin bg-brainwave-conic conic-gradient ring/border (amber→cyan→violet→pink). Bento-style feature grid: cards bg-grape-950 and bg-midnight-800 with gradient borders (border-grape-500/30) and hover glow. Headings text-white, body text-grape-200, eyebrow labels text-flare-300 or text-amber-300. CTA: bg-grape-600 text-white shadow-glow, or conic-gradient border wrapper. Pricing highlight: bg-grape-600/20 with border-grape-400. Footer: bg-midnight-950 border-t border-white/10.',
    pairs: [
      { text: 'white', on: 'midnight-950' },
      { text: 'grape-200', on: 'midnight-950' },
      { text: 'white', on: 'grape-600' },
      { text: 'amber-300', on: 'midnight-950' },
    ],
  },
  {
    id: 'sky-violet',
    name: 'Sky Violet',
    mood: 'Light lavender editorial chapters diving into dark, electric violet + sky (Zentry inspired)',
    keywords: ['portfolio', 'creative agency', 'design agency', 'award', 'editorial', 'gaming', 'metaverse', 'brand', 'agency'],
    colors: { background: 'grape-50', surface: 'white', altSurface: 'ocean-50', primary: 'grape-600', accent: 'ocean-400', highlight: 'limepop-300', text: 'ink', muted: 'grape-700' },
    gradients: ['bg-sky-gradient', 'bg-aurora'],
    allowedHues: [...NEUTRALS, 'grape', 'ocean', 'lagoon', 'limepop', 'electric', 'cream'],
    recipe:
      'Light chapters: bg-grape-50 with white cards (border-grape-100, shadow-soft), huge tight display headings text-ink, gradient accent words via bg-sky-gradient text. Dark dive chapters: bg-grape-950 or bg-ink sections with text-white, electric-300/limepop-300 accents, and blurred violet/sky glow orbs. Bento grid with tilt/hover glow cards mixing light and dark tiles. CTA: bg-grape-600 text-white shadow-glow or bg-sky-gradient; on dark, limepop-300 pill with ink text as the electric pop. Footer: bg-ink text-grape-100.',
    pairs: [
      { text: 'ink', on: 'grape-50' },
      { text: 'ink', on: 'white' },
      { text: 'white', on: 'grape-600' },
      { text: 'ink', on: 'limepop-300' },
    ],
  },
  {
    id: 'aurora-borealis',
    name: 'Aurora Borealis',
    mood: 'Dark, futuristic, premium tech',
    keywords: ['ai', 'artificial intelligence', 'futuristic', 'creative agency', 'design agency', 'portfolio', 'award', 'neon', 'space', 'cyber'],
    colors: { background: 'ocean-950', surface: 'ocean-900', altSurface: 'grape-950', primary: 'ocean-600', accent: 'mint-400', highlight: 'blossom-500', text: 'cream', muted: 'ocean-200' },
    gradients: ['bg-aurora', 'bg-ocean-gradient'],
    allowedHues: [...NEUTRALS, 'ocean', 'grape', 'lagoon', 'mint', 'blossom', 'cream', 'ink'],
    recipe:
      'Hero: bg-ocean-950 with a bg-aurora gradient layer and soft glow blobs. Sections alternate bg-ocean-950 and bg-grape-950 with bg-white/5 glass cards. CTA: bg-aurora or bg-ocean-600 with white text and shadow-glow. Footer: bg-ocean-950.',
    pairs: [
      { text: 'cream', on: 'ocean-950' },
      { text: 'ocean-200', on: 'ocean-950' },
      { text: 'white', on: 'ocean-600' },
      { text: 'mint-300', on: 'ocean-950' },
    ],
  },
  {
    id: 'ocean-depth',
    name: 'Ocean Depth',
    mood: 'Clean, trustworthy light SaaS',
    keywords: ['saas', 'dashboard', 'analytics', 'productivity', 'software', 'startup', 'platform', 'fintech', 'payments'],
    colors: { background: 'white', surface: 'white', altSurface: 'ocean-50', primary: 'ocean-600', accent: 'grape-600', highlight: 'lagoon-500', text: 'ink', muted: 'slate-500' },
    gradients: ['bg-ocean-gradient', 'bg-aurora'],
    allowedHues: [...NEUTRALS, 'ocean', 'grape', 'lagoon', 'cream', 'sand'],
    recipe:
      'Hero: white/ocean-50 background with a bg-ocean-gradient headline accent or gradient CTA. Sections alternate white and ocean-50. CTA: bg-ocean-600 hover:bg-ocean-500 text-white shadow-glow. Cards: white with border-ocean-100 and shadow-soft. Footer: bg-ocean-950 text-ocean-200.',
    pairs: [
      { text: 'ink', on: 'white' },
      { text: 'ink', on: 'ocean-50' },
      { text: 'white', on: 'ocean-600' },
      { text: 'ocean-700', on: 'white' },
    ],
  },
  {
    id: 'royal-navy-gold',
    name: 'Royal Navy + Gold',
    mood: 'Premium finance and enterprise',
    keywords: ['fintech', 'bank', 'banking', 'wealth', 'enterprise', 'luxury', 'premium finance', 'insurance', 'investing'],
    colors: { background: 'cream', surface: 'white', altSurface: 'ocean-50', primary: 'ocean-900', accent: 'amber-500', highlight: 'amber-400', text: 'ink', muted: 'ocean-900' },
    gradients: ['bg-ocean-gradient'],
    allowedHues: [...NEUTRALS, 'ocean', 'amber', 'cream', 'sand'],
    recipe:
      'Hero: cream background with ocean-900 headline text and an amber-400 underline/accent. Dark sections: bg-ocean-900 with amber-300/400 accents and cream text. CTA: bg-ocean-900 text-cream hover:bg-ocean-800, or amber-500 with ocean-950 text. Footer: bg-ocean-950 text-cream.',
    pairs: [
      { text: 'ink', on: 'cream' },
      { text: 'cream', on: 'ocean-900' },
      { text: 'cream', on: 'ocean-950' },
      { text: 'amber-300', on: 'ocean-950' },
    ],
  },
  {
    id: 'botanical-sage',
    name: 'Botanical Sage',
    mood: 'Calm wellness and nature',
    keywords: ['wellness', 'yoga', 'nature', 'sustainability', 'organic', 'health', 'spa', 'eco', 'plant'],
    colors: { background: 'cream', surface: 'white', altSurface: 'mint-50', primary: 'mint-700', accent: 'sunset-400', highlight: 'lagoon-500', text: 'ink', muted: 'mint-900' },
    gradients: ['bg-mint-gradient'],
    allowedHues: [...NEUTRALS, 'mint', 'lagoon', 'sunset', 'cream', 'sand'],
    recipe:
      'Hero: cream background with a mint-gradient dark band or mint-900 headline accents. Sections alternate cream, white, and mint-50. CTA: bg-mint-700 hover:bg-mint-600 text-white. Cards: white with border-mint-100. Footer: bg-mint-950 text-mint-100.',
    pairs: [
      { text: 'ink', on: 'cream' },
      { text: 'white', on: 'mint-700' },
      { text: 'mint-100', on: 'mint-950' },
      { text: 'mint-900', on: 'mint-50' },
    ],
  },
  {
    id: 'sunset-terracotta',
    name: 'Sunset Terracotta',
    mood: 'Warm food and creative brands',
    keywords: ['coffee', 'food', 'restaurant', 'bakery', 'warm', 'sunset', 'travel', 'hospitality'],
    colors: { background: 'cream', surface: 'white', altSurface: 'sunset-50', primary: 'sunset-600', accent: 'blossom-600', highlight: 'amber-500', text: 'coffee-900', muted: 'coffee-700' },
    gradients: ['bg-sunset-gradient'],
    allowedHues: [...NEUTRALS, 'sunset', 'blossom', 'amber', 'coffee', 'brown', 'cream', 'sand'],
    recipe:
      'Hero: cream background with sunset-gradient headline accent text and a sunset-600 CTA. Feature sections alternate cream and sunset-50. Pricing highlight card: bg-sunset-600 text-white. Footer: bg-coffee-900 text-cream.',
    pairs: [
      { text: 'coffee-900', on: 'cream' },
      { text: 'white', on: 'sunset-600' },
      { text: 'white', on: 'blossom-600' },
      { text: 'cream', on: 'coffee-900' },
    ],
  },
  {
    id: 'cyber-neon',
    name: 'Cyber Neon',
    mood: 'Electric developer/gaming energy',
    keywords: ['developer', 'devtools', 'developer tools', 'gaming', 'crypto', 'web3', 'hacker', 'terminal', 'cli'],
    colors: { background: 'ink', surface: 'ocean-950', altSurface: 'grape-950', primary: 'lagoon-500', accent: 'grape-500', highlight: 'mint-400', text: 'cream', muted: 'lagoon-200' },
    gradients: ['bg-aurora', 'bg-ocean-gradient'],
    allowedHues: [...NEUTRALS, 'lagoon', 'grape', 'mint', 'ocean', 'cream', 'ink'],
    recipe:
      'Near-black ink backgrounds everywhere; lagoon-400 accents and grape-600 secondary accents; mono font touches. Hero: bg-ink with bg-aurora glow blobs. CTA: bg-lagoon-500 text-ink or bg-grape-600 text-white with shadow-glow. Cards: bg-white/5 border-lagoon-500/30.',
    pairs: [
      { text: 'cream', on: 'ink' },
      { text: 'lagoon-200', on: 'ink' },
      { text: 'ink', on: 'lagoon-400' },
      { text: 'white', on: 'grape-600' },
    ],
  },
  {
    id: 'rose-quartz',
    name: 'Rose Quartz',
    mood: 'Soft beauty and fashion',
    keywords: ['beauty', 'fashion', 'cosmetics', 'salon', 'boutique', 'wedding', 'jewelry bran'],
    colors: { background: 'blossom-50', surface: 'white', altSurface: 'cream', primary: 'blossom-600', accent: 'grape-500', highlight: 'amber-400', text: 'blossom-950', muted: 'grape-700' },
    gradients: ['bg-sunset-gradient', 'bg-aurora'],
    allowedHues: [...NEUTRALS, 'blossom', 'grape', 'amber', 'cream', 'sand'],
    recipe:
      'Hero: blossom-50 background with a sunset-gradient or aurora gradient accent headline. Sections alternate white, blossom-50, and cream. CTA: bg-blossom-600 hover:bg-blossom-500 text-white. Footer: bg-blossom-950 text-blossom-100.',
    pairs: [
      { text: 'blossom-950', on: 'blossom-50' },
      { text: 'blossom-950', on: 'white' },
      { text: 'white', on: 'blossom-600' },
      { text: 'blossom-100', on: 'blossom-950' },
    ],
  },
  {
    id: 'desert-sand',
    name: 'Desert Sand',
    mood: 'Premium light architecture/real estate',
    keywords: ['real estate', 'architecture', 'interior', 'property', 'minimal', 'home', 'furniture'],
    colors: { background: 'sand', surface: 'white', altSurface: 'cream', primary: 'coffee-800', accent: 'amber-600', highlight: 'sunset-500', text: 'coffee-900', muted: 'coffee-700' },
    gradients: ['bg-sunset-gradient'],
    allowedHues: [...NEUTRALS, 'coffee', 'brown', 'amber', 'sunset', 'cream', 'sand'],
    recipe:
      'Hero: sand/cream background with coffee-900 serif headline and amber-600 accent line/CTA. Sections alternate sand, cream, and white. CTA: bg-coffee-800 text-cream hover:bg-coffee-700. Cards: white with border-coffee-100 shadow-soft. Footer: bg-coffee-900 text-cream.',
    pairs: [
      { text: 'coffee-900', on: 'sand' },
      { text: 'coffee-900', on: 'cream' },
      { text: 'cream', on: 'coffee-800' },
      { text: 'cream', on: 'coffee-900' },
    ],
  },
  {
    id: 'mono-electric',
    name: 'Mono + Electric',
    mood: 'Minimal monochrome, one electric accent',
    keywords: ['api', 'minimal', 'monochrome', 'saas minimal', 'infrastructure', 'cloud', 'security'],
    colors: { background: 'white', surface: 'white', altSurface: 'zinc-50', primary: 'ink', accent: 'lagoon-500', highlight: 'lagoon-400', text: 'ink', muted: 'zinc-500' },
    gradients: ['bg-ocean-gradient'],
    allowedHues: [...NEUTRALS, 'lagoon'],
    recipe:
      'Almost everything white/black/zinc; the ONLY color is lagoon used sparingly: CTA bg-lagoon-500 text-ink, small accent labels text-lagoon-600, one gradient hero strip bg-ocean-gradient max. Dark section (if any): bg-ink text-cream with lagoon-300 accents. Restraint is the design.',
    pairs: [
      { text: 'ink', on: 'white' },
      { text: 'ink', on: 'lagoon-400' },
      { text: 'cream', on: 'ink' },
      { text: 'white', on: 'lagoon-600' },
    ],
  },
  {
    id: 'burgundy-luxe',
    name: 'Burgundy Luxe',
    mood: 'Rich premium fashion/jewelry',
    keywords: ['jewelry', 'luxury', 'fashion luxury', 'premium brand', 'wine', 'hotel', 'fine dining'],
    colors: { background: 'cream', surface: 'white', altSurface: 'blossom-50', primary: 'blossom-900', accent: 'amber-400', highlight: 'amber-300', text: 'blossom-950', muted: 'blossom-900' },
    gradients: ['bg-sunset-gradient'],
    allowedHues: [...NEUTRALS, 'blossom', 'amber', 'cream', 'sand'],
    recipe:
      'Hero: blossom-950 (deep burgundy) background with amber-300 italic serif accents and cream headline; light sections alternate cream and white with blossom-900 headings. CTA: bg-amber-400 text-blossom-950 or bg-blossom-900 text-cream. Footer: bg-blossom-950 text-amber-200.',
    pairs: [
      { text: 'cream', on: 'blossom-950' },
      { text: 'amber-200', on: 'blossom-950' },
      { text: 'blossom-950', on: 'cream' },
      { text: 'blossom-950', on: 'amber-400' },
    ],
  },
];

const DEFAULT_PALETTE = PALETTES.find((p) => p.id === 'midnight-saas') || PALETTES[0];

export interface PaletteSelection {
  palette: PaletteDef;
  score: number;
  matchedKeywords: string[];
}

/** Deterministic keyword scoring — no LLM call, fully reproducible. */
export function selectPalette(prompt: string): PaletteSelection {
  const text = ` ${prompt.toLowerCase()} `;
  let best: PaletteSelection = { palette: DEFAULT_PALETTE, score: 0, matchedKeywords: [] };

  for (const palette of PALETTES) {
    const matched = palette.keywords.filter((k) =>
      new RegExp(`\\b${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)
    );
    const score = matched.length;
    if (score > best.score) {
      best = { palette, score, matchedKeywords: matched };
    }
  }
  return best;
}

export function getPaletteById(id: string): PaletteDef | undefined {
  return PALETTES.find((p) => p.id === id);
}

export function buildPalettePromptBlock(palette: PaletteDef): string {
  const c = palette.colors;
  const pairs = palette.pairs.map((p) => `text-${p.text} on bg-${p.on}`).join('; ');
  return [
    `SELECTED PALETTE (locked — do not invent, substitute, or rename colors): ${palette.name} — ${palette.mood}`,
    `Tokens: page background bg-${c.background}; surface bg-${c.surface}; alternate surface bg-${c.altSurface}; primary bg-${c.primary}; accent bg/text-${c.accent}; highlight ${c.highlight}; main text text-${c.text}; muted text-${c.muted}.`,
    `Gradient backgrounds available: ${palette.gradients.join(', ')}.`,
    `Color recipe: ${palette.recipe}`,
    `Approved text/background pairings (use ONLY these for text): ${pairs}. Neutrals (white/black/zinc/stone/gray/slate) may be used for borders and secondary text. Every other color class must come from this palette.`,
  ].join('\n');
}

export interface PaletteAudit {
  adherence: number; // 0..1 share of color classes using allowed hues
  totalColorClasses: number;
  offHues: string[];
}

const SHADED_COLOR_RE = /\b(?:bg|text|border|ring|from|via|to|divide|outline|fill|stroke|decoration)-([a-z]+)-(\d{2,3})\b/g;
const BARE_COLORS = new Set(['cream', 'sand', 'ink', 'white', 'black', 'transparent', 'current']);
const BARE_COLOR_RE = /\b(?:bg|text|border)-([a-z]+)\b/g;
const VALID_SHADES = new Set(['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']);

/** Deterministic check: what fraction of generated color classes use the selected palette's hues? */
export function auditPaletteAdherence(files: GeneratedFile[], palette: PaletteDef): PaletteAudit {
  const allowed = new Set(palette.allowedHues);
  let total = 0;
  const off = new Map<string, number>();

  for (const file of files) {
    if (!/\.(tsx|jsx|css)$/.test(file.path)) continue;
    const content = file.content;
    for (const match of content.matchAll(SHADED_COLOR_RE)) {
      if (!VALID_SHADES.has(match[2])) continue;
      const hue = match[1];
      total++;
      if (!allowed.has(hue)) off.set(hue, (off.get(hue) || 0) + 1);
    }
    for (const match of content.matchAll(BARE_COLOR_RE)) {
      const hue = match[1];
      if (!BARE_COLORS.has(hue)) continue;
      total++;
      if (!allowed.has(hue)) off.set(hue, (off.get(hue) || 0) + 1);
    }
    // Gradient tokens defined by this palette count as on-palette usage.
    for (const gradient of palette.gradients) {
      const count = content.split(gradient).length - 1;
      total += count;
    }
  }

  const offHues = [...off.entries()].sort((a, b) => b[1] - a[1]).map(([hue]) => hue);
  const offCount = [...off.values()].reduce((a, b) => a + b, 0);
  return {
    adherence: total === 0 ? 1 : (total - offCount) / total,
    totalColorClasses: total,
    offHues,
  };
}
