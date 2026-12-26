import path from 'path';
import { Page } from 'playwright';
import {
  LayoutIntelligenceMetadata,
  ReferenceScreenshot,
  ResponsiveIntelligenceMetadata,
  SemanticColorRole,
  SemanticColorToken,
  TypographyLevel,
  VisualDnaMetadata,
} from '../types';

export interface FoundationExtractionResult {
  visualDna: VisualDnaMetadata;
  layout: LayoutIntelligenceMetadata & {
    levels?: {
      page: Record<string, unknown>;
      sections: Array<Record<string, unknown>>;
      components: Array<Record<string, unknown>>;
    };
  };
}

export async function extractVisualDnaAndLayout(page: Page): Promise<FoundationExtractionResult> {
  return page.evaluate(() => {
    const parseRgba = (cssColor: string): { r: number; g: number; b: number; a: number; hex: string; rgba: string } | null => {
      const m = cssColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
      if (!m) return null;
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      const to2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
      const hex = a < 1 ? `#${to2(r)}${to2(g)}${to2(b)}${to2(a * 255)}` : `#${to2(r)}${to2(g)}${to2(b)}`;
      return { r, g, b, a, hex, rgba: `rgba(${r}, ${g}, ${b}, ${a})` };
    };

    const colorMap = new Map<
      string,
      { original: string; hex: string; rgba: string; alpha: number; role: SemanticColorRole; freq: number; elements: Set<string>; reliability: 'directly_observed' | 'derived' }
    >();

    const recordColor = (cssColor: string, role: SemanticColorRole, elDesc: string, reliability: 'directly_observed' | 'derived' = 'derived') => {
      if (!cssColor || cssColor === 'transparent') return;
      const parsed = parseRgba(cssColor);
      if (!parsed || parsed.a === 0) return;
      const key = `${parsed.rgba}:${role}`;
      const existing = colorMap.get(key);
      if (existing) {
        existing.freq += 1;
        existing.elements.add(elDesc);
      } else {
        colorMap.set(key, {
          original: cssColor,
          hex: parsed.hex,
          rgba: parsed.rgba,
          alpha: parsed.a,
          role,
          freq: 1,
          elements: new Set([elDesc]),
          reliability,
        });
      }
    };

    const bodyCs = getComputedStyle(document.body);
    recordColor(bodyCs.backgroundColor, 'page_background', 'body', 'directly_observed');
    recordColor(bodyCs.color, 'primary_text', 'body', 'directly_observed');

    const bodyParsed = parseRgba(bodyCs.backgroundColor);
    const lum = bodyParsed ? (0.299 * bodyParsed.r + 0.587 * bodyParsed.g + 0.114 * bodyParsed.b) / 255 : null;
    const theme: VisualDnaMetadata['theme'] = lum === null ? 'unknown' : lum < 0.45 ? 'dark' : 'light';

    const gradients = new Set<string>();
    const shadows = new Set<string>();
    const sampleEls = Array.from(document.querySelectorAll('header, nav, section, article, footer, h1, h2, h3, p, a, button, small')).slice(0, 300);

    for (const el of sampleEls) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const tag = el.tagName.toLowerCase();
      const cs = getComputedStyle(el);

      if (tag === 'section' || tag === 'footer') {
        recordColor(cs.backgroundColor, 'section_background', tag);
      } else if (tag === 'header' || tag === 'nav' || tag === 'article' || el.className.toString().includes('card')) {
        recordColor(cs.backgroundColor, 'surface_background', tag);
      } else if (tag === 'button' || (tag === 'a' && cs.backgroundColor !== 'rgba(0, 0, 0, 0)')) {
        recordColor(cs.backgroundColor, 'primary_button_background', tag);
        recordColor(cs.color, 'primary_button_text', tag);
      } else if (tag === 'a') {
        recordColor(cs.color, 'accent', 'a');
      } else if (tag === 'p') {
        recordColor(cs.color, 'secondary_text', 'p');
      } else if (tag === 'small') {
        recordColor(cs.color, 'muted_text', 'small');
      }

      if (cs.borderTopWidth !== '0px' && cs.borderTopColor) {
        recordColor(cs.borderTopColor, 'border', tag);
      }
      if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) gradients.add(cs.backgroundImage);
      if (cs.boxShadow && cs.boxShadow !== 'none') shadows.add(cs.boxShadow);
    }

    const semanticColors: SemanticColorToken[] = Array.from(colorMap.values())
      .map((v) => ({
        original: v.original,
        normalizedHex: v.hex,
        normalizedRgba: v.rgba,
        alpha: v.alpha,
        role: v.role,
        frequency: v.freq,
        elements: Array.from(v.elements).slice(0, 6),
        viewport: 'desktop',
        source: 'computed_css' as const,
        reliability: v.reliability,
        confidence: v.reliability === 'directly_observed' ? 0.95 : v.role === 'unclassified' ? 0.4 : 0.8,
      }))
      .sort((a, b) => b.frequency - a.frequency)
      .slice(0, 24);

    // Section-aware Typography Variants
    const typoMap = new Map<string, TypographyLevel & { sectionsSet: Set<string> }>();
    const typoEls = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, button, small, figcaption')).slice(0, 200);
    for (const el of typoEls) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      const level = el.tagName.toLowerCase();
      const key = `${level}:${cs.fontFamily}:${cs.fontSize}:${cs.fontWeight}`;
      const secEl = el.closest('section, header, footer, main');
      const secName = secEl ? (secEl.id || secEl.tagName.toLowerCase()) : 'page';
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      const approxLines = Math.max(1, Math.round(r.height / lh));

      const existing = typoMap.get(key);
      if (existing) {
        existing.count = (existing.count || 1) + 1;
        existing.sectionsSet.add(secName);
      } else {
        typoMap.set(key, {
          level,
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          lineHeight: cs.lineHeight,
          letterSpacing: cs.letterSpacing !== 'normal' ? cs.letterSpacing : undefined,
          textTransform: cs.textTransform !== 'none' ? cs.textTransform : undefined,
          textAlign: cs.textAlign,
          maxWidth: `${Math.round(r.width)}px`,
          approxLines,
          count: 1,
          sectionsSet: new Set([secName]),
        });
      }
    }

    const fontHierarchy: TypographyLevel[] = Array.from(typoMap.values())
      .map(({ sectionsSet, ...rest }) => ({ ...rest, sections: Array.from(sectionsSet).slice(0, 6) }))
      .slice(0, 20);

    // 3-Level Layout Extraction (Page, Sections, Components)
    const sectionEls = Array.from(document.querySelectorAll('header, main > section, section, footer')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).slice(0, 15);

    const sectionLayouts = sectionEls.map((el, idx) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        id: el.id || `${el.tagName.toLowerCase()}-${idx + 1}`,
        display: cs.display,
        gridColumns: cs.gridTemplateColumns !== 'none' ? cs.gridTemplateColumns : undefined,
        gridRows: cs.gridTemplateRows !== 'none' ? cs.gridTemplateRows : undefined,
        columnGap: cs.columnGap,
        rowGap: cs.rowGap,
        flexDirection: cs.display.includes('flex') ? cs.flexDirection : undefined,
        justifyContent: cs.justifyContent,
        alignItems: cs.alignItems,
        position: cs.position,
        rect: { width: Math.round(r.width), height: Math.round(r.height), y: Math.round(r.y) },
        padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
        margin: `${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`,
      };
    });

    const mainContainer = document.querySelector('main > div, section > div, .container') as HTMLElement | null;
    const containerCs = mainContainer ? getComputedStyle(mainContainer) : null;
    const maxWidth = containerCs?.maxWidth && containerCs.maxWidth !== 'none' ? containerCs.maxWidth : '100%';
    const alignment = containerCs && containerCs.marginLeft === containerCs.marginRight ? 'center' : 'left';

    const firstGrid = sectionLayouts.find((s) => s.gridColumns);
    const cols = firstGrid?.gridColumns ? firstGrid.gridColumns.split(/\s+/).filter(Boolean).length : 1;

    return {
      visualDna: {
        theme,
        semanticColors,
        colorPalettes: semanticColors.map((c) => c.normalizedHex),
        typography: {
          fontFamilies: Array.from(new Set(fontHierarchy.map((f) => f.fontFamily))).slice(0, 6),
          headingFont: fontHierarchy.find((f) => f.level === 'h1')?.fontFamily,
          bodyFont: fontHierarchy.find((f) => f.level === 'p')?.fontFamily,
        },
        fontHierarchy,
        gradients: Array.from(gradients).slice(0, 8),
        shadows: Array.from(shadows).slice(0, 8),
      },
      layout: {
        container: { maxWidth, alignment },
        layout: {
          type: firstGrid ? `${cols}-column-grid` : 'flow',
          columns: cols,
          gap: firstGrid?.columnGap || '0px',
        },
        spacingTokens: {
          sectionPaddingY: sectionLayouts[0]?.padding.split(' ')[0] || '0px',
          contentGap: firstGrid?.columnGap || '0px',
        },
        levels: {
          page: { maxWidth, alignment, overflowX: document.documentElement.scrollWidth > window.innerWidth },
          sections: sectionLayouts,
          components: [],
        },
      },
    };
  });
}

export async function extractResponsiveComparison(
  page: Page,
  screenshotDir: string
): Promise<{ responsive: ResponsiveIntelligenceMetadata; screenshots: ReferenceScreenshot[] }> {
  const viewports: Array<{ name: 'desktop' | 'laptop' | 'tablet' | 'mobile'; width: number; height: number; capture: boolean }> = [
    { name: 'desktop', width: 1440, height: 900, capture: true },
    { name: 'laptop', width: 1024, height: 768, capture: false },
    { name: 'tablet', width: 768, height: 1024, capture: true },
    { name: 'mobile', width: 390, height: 844, capture: true },
  ];

  const screenshots: ReferenceScreenshot[] = [];
  const summary: Record<string, string> = {};
  const transformations: string[] = [];

  for (const vp of viewports) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);

    if (vp.capture) {
      const shotPath = path.join(screenshotDir, `${vp.name}.png`);
      await page.screenshot({ path: shotPath, fullPage: true });
      screenshots.push({ urlOrPath: shotPath, viewport: vp.name });
    }

    const metrics = await page.evaluate(() => {
      const nav = document.querySelector('nav, header nav');
      const navLinks = nav ? Array.from(nav.querySelectorAll('a, button')).filter((el) => (el as HTMLElement).offsetParent !== null).length : 0;
      const h1 = document.querySelector('h1');
      const h1Size = h1 ? getComputedStyle(h1).fontSize : 'none';
      const overflowX = document.documentElement.scrollWidth > window.innerWidth;
      const sections = Array.from(document.querySelectorAll('main > section, section'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .slice(0, 6)
        .map((el, i) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return `${el.id || `sec${i + 1}`}:${Math.round(r.width)}x${Math.round(r.height)}(${cs.display})`;
        });
      return { navLinks, h1Size, overflowX, sections };
    });

    summary[vp.name] = `${vp.width}px (navLinks=${metrics.navLinks}, h1=${metrics.h1Size}, overflowX=${metrics.overflowX})`;
    transformations.push(`${vp.name}: ${metrics.sections.join(', ')}`);
  }

  return {
    responsive: {
      desktopLayout: summary.desktop,
      tabletLayout: summary.tablet,
      mobileLayout: summary.mobile,
      breakpoints: ['1440px', '1024px', '768px', '390px'],
      transformations,
    },
    screenshots,
  };
}
