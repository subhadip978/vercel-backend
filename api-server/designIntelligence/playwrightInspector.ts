import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Page } from 'playwright';
import { extractResponsiveComparison, extractVisualDnaAndLayout } from './extractors/foundation';
import { buildCanonicalSectionRegistry } from './extractors/sectionRegistry';
import { extractComponentSpecs, extractVisualComposition } from './extractors/visualComposition';
import { buildQualityReport, compileUnifiedDesignRecipe } from './extractors/recipeAndQuality';
import {
  DesignModuleId,
  DesignModuleMetadata,
  DesignRecord,
  ReferenceScreenshot,
  ReferenceWebsite,
} from './types';

function makeDeterministicId(module: DesignModuleId, domain: string, category: string): string {
  const hash = crypto.createHash('sha1').update(`${module}:${domain}:${category}`).digest('hex').slice(0, 12);
  return `di_${module}_${hash}`;
}

function unique(arr: string[], max = 16): string[] {
  return Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean))).slice(0, max);
}

async function captureViewportData(page: Page, viewportName: 'desktop' | 'tablet' | 'mobile', width: number, height: number, screenshotDir: string) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(350);

  const screenshotPath = path.join(screenshotDir, `${viewportName}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true });

  const layout = await page.evaluate(() => {
    const nav = document.querySelector('nav, header nav');
    const navRect = nav ? nav.getBoundingClientRect() : null;
    const navLinks = nav ? Array.from(nav.querySelectorAll('a, button')).filter((el) => (el as HTMLElement).offsetParent !== null).length : 0;
    const grids = Array.from(document.querySelectorAll('*'))
      .slice(0, 300)
      .map((el) => getComputedStyle(el))
      .filter((cs) => cs.display === 'grid' && cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none')
      .map((cs) => cs.gridTemplateColumns);
    const h1 = document.querySelector('h1');
    const h1Size = h1 ? getComputedStyle(h1).fontSize : null;
    return {
      navVisibleLinks: navLinks,
      navHeight: navRect ? Math.round(navRect.height) : 0,
      gridColumnsCount: Array.from(new Set(grids)).slice(0, 6),
      h1FontSize: h1Size,
    };
  });

  return {
    screenshot: { urlOrPath: screenshotPath, viewport: viewportName } as ReferenceScreenshot,
    layout,
  };
}

export async function inspectAndExtractSite(
  url: string,
  options: { industry?: string } = {}
): Promise<DesignRecord[]> {
  const parsedUrl = new URL(url);
  const domain = parsedUrl.hostname;
  const screenshotDir = path.resolve(process.cwd(), 'data', 'screenshots', domain.replace(/[^a-zA-Z0-9.-]/g, '_'));
  fs.mkdirSync(screenshotDir, { recursive: true });

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.addInitScript('window.__name = window.__name || ((fn) => fn);');

    const response = await page.goto(parsedUrl.toString(), { waitUntil: 'networkidle', timeout: 30000 }).catch(() =>
      page.goto(parsedUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 30000 })
    );

    if (!response) throw new Error(`No response from ${url}`);
    if (response.status() === 401 || response.status() === 403) {
      throw new Error(`Access restricted (HTTP ${response.status()}) — skipping without bypassing`);
    }

    const title = await page.title();
    const blockedText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) || '');
    if (/verify you are human|captcha|cloudflare|access denied/i.test(blockedText) && blockedText.length < 400) {
      throw new Error('Anti-bot or CAPTCHA gate detected — stopping without bypassing');
    }

    // PASS 1 (Canonical Registry + Foundation):
    const registry = await buildCanonicalSectionRegistry(page);
    const foundation = await extractVisualDnaAndLayout(page);
    const sectionCompositions = await extractVisualComposition(page, registry.sections);
    const componentSpecs = await extractComponentSpecs(page, registry.sections);
    if (foundation.layout.levels) {
      foundation.layout.levels.components = componentSpecs as unknown as Array<Record<string, unknown>>;
    }

    // PASS 1B: Sections, Components, CSS Vars, Keyframes & 3D/WebGL inspection
    const pass1 = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const h1 = document.querySelector('h1');
      const h1Style = h1 ? getComputedStyle(h1) : null;

      const colors = new Set<string>();
      const gradients = new Set<string>();
      const shadows = new Set<string>();
      const blurs = new Set<string>();
      const transitions = new Set<string>();
      const grids = new Set<string>();
      const spacings = new Set<string>();

      const allEls = Array.from(document.querySelectorAll('body, header, nav, main, section, footer, h1, h2, h3, p, a, button, div')).slice(0, 350);
      for (const el of allEls) {
        const cs = getComputedStyle(el);
        if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') colors.add(cs.backgroundColor);
        if (cs.color) colors.add(cs.color);
        if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) gradients.add(cs.backgroundImage);
        if (cs.boxShadow && cs.boxShadow !== 'none') shadows.add(cs.boxShadow);
        if ((cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter && (cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter !== 'none') {
          blurs.add((cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter!);
        }
        if (cs.transitionDuration && cs.transitionDuration !== '0s') transitions.add(`${cs.transitionProperty} ${cs.transitionDuration} ${cs.transitionTimingFunction}`);
        if (cs.display === 'grid' && cs.gridTemplateColumns !== 'none') grids.add(cs.gridTemplateColumns);
        if (cs.paddingTop && cs.paddingTop !== '0px') spacings.add(cs.paddingTop);
      }

      // Sections & bounding boxes
      const sectionEls = Array.from(document.querySelectorAll('header, nav, main > section, section, footer')).slice(0, 20);
      const sections = sectionEls.map((el) => {
        const r = el.getBoundingClientRect();
        const tag = el.tagName.toLowerCase();
        const text = (el.textContent || '').toLowerCase();
        let kind = tag;
        if (tag === 'section') {
          if (r.top < 700) kind = 'hero';
          else if (/pricing|plan|\$\d+/i.test(text)) kind = 'pricing';
          else if (/testimonial|customer|review/i.test(text)) kind = 'testimonials';
          else if (/feature|capabilit/i.test(text)) kind = 'feature';
          else if (/get started|sign up|try free/i.test(text)) kind = 'cta';
        }
        return { kind, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), textAlign: getComputedStyle(el).textAlign };
      });

      // CSS custom properties (:root) & @keyframes
      const cssVars: Record<string, string> = {};
      const keyframes: string[] = [];
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules || [])) {
            if (rule instanceof CSSStyleRule && rule.selectorText === ':root') {
              for (const prop of Array.from(rule.style)) {
                if (prop.startsWith('--') && Object.keys(cssVars).length < 30) {
                  cssVars[prop] = rule.style.getPropertyValue(prop).trim();
                }
              }
            } else if (rule instanceof CSSKeyframesRule && keyframes.length < 12) {
              keyframes.push(rule.name);
            }
          }
        } catch {
          // cross-origin stylesheet
        }
      }

      // 3D / WebGL detection
      const canvases = document.querySelectorAll('canvas').length;
      const hasThree = Boolean((window as unknown as Record<string, unknown>).THREE) || Array.from(document.scripts).some((s) => /three|spline|babylon/i.test(s.src));
      const hasPerspective = Array.from(document.querySelectorAll('*')).slice(0, 150).some((el) => getComputedStyle(el).perspective !== 'none');

      return {
        typography: {
          bodyFont: bodyStyle.fontFamily,
          bodySize: bodyStyle.fontSize,
          headingFont: h1Style?.fontFamily || bodyStyle.fontFamily,
          headingSize: h1Style?.fontSize,
          headingWeight: h1Style?.fontWeight,
        },
        colors: Array.from(colors).slice(0, 20),
        gradients: Array.from(gradients).slice(0, 8),
        shadows: Array.from(shadows).slice(0, 8),
        blurs: Array.from(blurs).slice(0, 8),
        transitions: Array.from(transitions).slice(0, 10),
        grids: Array.from(grids).slice(0, 10),
        spacings: Array.from(spacings).slice(0, 10),
        sections,
        cssVars,
        keyframes,
        spatial3d: { canvases, hasThree, hasPerspective },
        components: {
          navCount: document.querySelectorAll('nav').length,
          buttonCount: document.querySelectorAll('button, a[class*="btn"]').length,
          formCount: document.querySelectorAll('form').length,
        },
      };
    });

    // PASS 2: Active Hover & Scroll Probing
    const hoverChanges: string[] = [];
    const primaryBtn = page.locator('button, a').first();
    if ((await primaryBtn.count()) > 0) {
      const before = await primaryBtn.evaluate((el: Element) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, transform: cs.transform, opacity: cs.opacity, shadow: cs.boxShadow };
      }).catch(() => null);
      await primaryBtn.hover({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(200);
      const after = await primaryBtn.evaluate((el: Element) => {
        const cs = getComputedStyle(el);
        return { bg: cs.backgroundColor, transform: cs.transform, opacity: cs.opacity, shadow: cs.boxShadow };
      }).catch(() => null);
      if (before && after) {
        if (before.bg !== after.bg) hoverChanges.push(`background: ${before.bg} -> ${after.bg}`);
        if (before.transform !== after.transform) hoverChanges.push(`transform: ${before.transform} -> ${after.transform}`);
        if (before.opacity !== after.opacity) hoverChanges.push(`opacity: ${before.opacity} -> ${after.opacity}`);
        if (before.shadow !== after.shadow) hoverChanges.push(`shadow: changed`);
      }
    }

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight * 0.4));
    await page.waitForTimeout(300);
    const stickyNav = await page.evaluate(() => {
      const nav = document.querySelector('header, nav');
      if (!nav) return false;
      const pos = getComputedStyle(nav).position;
      return pos === 'fixed' || pos === 'sticky';
    });
    await page.evaluate(() => window.scrollTo(0, 0));

    // Responsive Multi-Viewport Capture (1440, 1024, 768, 390)
    const { responsive, screenshots } = await extractResponsiveComparison(page, screenshotDir);

    // Map into the 12 Design Intelligence Modules
    const site: ReferenceWebsite = { url: parsedUrl.toString(), domain, title, industry: options.industry };
    const provenance = {
      extractedAt: new Date().toISOString(),
      extractor: 'playwright_3pass_v1',
      method: 'playwright_computed' as const,
      sourceUrl: site.url,
    };

    const records: DesignRecord[] = [];
    const add = <T extends DesignModuleMetadata>(
      module: DesignModuleId,
      category: string,
      metadata: T,
      confidence: number,
      tags: string[],
      relations: DesignRecord['relations'] = []
    ): DesignRecord<T> => {
      const rec: DesignRecord<T> = {
        id: makeDeterministicId(module, domain, category),
        referenceWebsite: site,
        module,
        category,
        metadata,
        screenshots,
        confidence,
        provenance,
        tags: unique([domain, ...(options.industry ? [options.industry] : []), ...tags]),
        reusability: { score: confidence, frameworks: ['react', 'tailwind'] },
        relations,
      };
      records.push(rec);
      return rec;
    };

    const visualRec = add('visual_dna', 'palette_typography', foundation.visualDna, foundation.visualDna.semanticColors?.length ? 0.9 : 0.4, ['visual-dna', foundation.visualDna.theme || 'unknown']);

    const layoutRec = add('layout_intelligence', 'grid_spacing', {
      ...foundation.layout,
      layoutComposition: `${registry.sections.length} canonical sections`,
    }, 0.85, ['layout']);

    add('section_intelligence', 'page_sections', {
      sectionType: 'mixed',
      sections: registry.sections,
      slots: registry.sections.map((s) => `${s.id} (${s.dimensions.width}x${s.dimensions.height} @ y=${s.position.y})`),
    }, registry.sections.length > 0 ? 0.9 : 0.4, ['sections']);

    add('visual_composition_intelligence', 'sections', {
      sections: sectionCompositions,
    }, sectionCompositions.length > 0 ? 0.9 : 0.4, ['visual-composition']);

    add('component_intelligence', 'ui_primitives', {
      componentType: pass1.components.navCount > 0 ? 'navigation' : 'button',
      variants: componentSpecs.map((c) => `${c.component}:${c.variant}(${c.count})`),
      specs: componentSpecs,
    }, componentSpecs.length > 0 ? 0.9 : 0.4, ['components']);

    const motionRec = add('motion_intelligence', 'animation_transition', {
      keyframes: pass1.keyframes,
      transitions: pass1.transitions,
      scrollTriggered: stickyNav,
    }, pass1.transitions.length > 0 || pass1.keyframes.length > 0 ? 0.8 : 0.35, ['motion']);

    add('spatial_3d_intelligence', 'webgl_3d', {
      libraries: pass1.spatial3d.hasThree ? ['three/webgl'] : [],
      perspective: pass1.spatial3d.hasPerspective ? 'css-3d-perspective' : undefined,
      depth: pass1.spatial3d.canvases > 0 ? `${pass1.spatial3d.canvases} canvas(es)` : undefined,
    }, pass1.spatial3d.hasThree || pass1.spatial3d.canvases > 0 ? 0.85 : 0.3, ['3d']);

    add('interaction_intelligence', 'hover_scroll', {
      hoverInteractions: hoverChanges,
      interactiveComponents: stickyNav ? ['sticky-navbar'] : [],
    }, hoverChanges.length > 0 || stickyNav ? 0.8 : 0.4, ['interaction']);

    add('responsive_intelligence', 'viewports', responsive, 0.9, ['responsive']);

    add('visual_effects_intelligence', 'blur_glow', {
      glassmorphism: pass1.blurs.length > 0,
      blur: pass1.blurs,
      glow: pass1.shadows.filter((s: string) => s.includes('rgba')),
    }, pass1.blurs.length > 0 ? 0.85 : 0.35, ['effects']);

    add('design_system_intelligence', 'tokens', {
      designTokens: pass1.cssVars,
    }, Object.keys(pass1.cssVars).length > 0 ? 0.9 : 0.35, ['tokens']);

    add('page_composition_intelligence', 'structure', {
      sectionOrder: registry.sections.map((s) => `${s.id}:${s.semanticRole}`),
      contentDensity: registry.sections.length > 6 ? 'high' : 'medium',
      filteredStats: registry.stats,
    }, registry.sections.length > 0 ? 0.9 : 0.4, ['composition']);

    const qualityReport = buildQualityReport(
      registry.sections,
      registry.stats,
      sectionCompositions,
      componentSpecs,
      foundation.visualDna,
      responsive
    );

    const unifiedRecipe = compileUnifiedDesignRecipe({
      site,
      visualDna: foundation.visualDna,
      layout: foundation.layout as unknown as Record<string, unknown>,
      canonicalSections: registry.sections,
      sectionCompositions,
      componentSpecs,
      responsive: responsive as unknown as Record<string, unknown>,
      motion: { keyframes: pass1.keyframes, transitions: pass1.transitions, hoverInteractions: hoverChanges, stickyNav },
      visualEffects: { blurs: pass1.blurs, shadows: pass1.shadows.filter((s: string) => s.includes('rgba')) },
      designTokens: pass1.cssVars,
      sourceIntelligenceIds: records.map((r) => r.id),
    });

    add('design_recipes', 'full_page', {
      ...unifiedRecipe,
      qualityReport,
      visualStyleIds: [visualRec.id],
      layoutPatternIds: [layoutRec.id],
      motionIds: [motionRec.id],
      recipeSummary: `${domain} (${registry.sections.length} canonical sections, ${foundation.visualDna.theme} theme)`,
    }, Math.max(0.4, qualityReport.scores.designRecipeCompleteness / 100), ['recipe'], [
      { targetId: visualRec.id, type: 'uses' },
      { targetId: layoutRec.id, type: 'uses' },
      { targetId: motionRec.id, type: 'uses' },
    ]);

    return records;
  } finally {
    await browser.close();
  }
}
