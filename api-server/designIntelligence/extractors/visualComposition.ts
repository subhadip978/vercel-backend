import { Page } from 'playwright';
import { CanonicalSection } from '../types';

export interface CompositionElement {
  type: 'eyebrow' | 'heading' | 'description' | 'cta-group' | 'product-visual' | 'cards';
  position: string;
  fontSize?: string;
  maxWidth?: string;
  layout?: string;
}

export interface SectionCompositionSpec {
  sectionId: string;
  sectionType: string;
  container: {
    maxWidth: string;
    actualWidth: number;
    alignment: 'center' | 'left' | 'full';
    padding: string;
  };
  composition: {
    layout: string;
    columnCount: number;
    elements: CompositionElement[];
    spacing: {
      headingToDescription?: string;
      descriptionToCta?: string;
    };
  };
  backgroundLayers: {
    type: 'solid' | 'gradient' | 'image' | 'video' | 'transparent';
    color: string;
    hasGradient: boolean;
    hasBlurOrGlow: boolean;
  };
}

export interface ComponentSpec {
  id: string;
  component: string;
  variant: string;
  parentSectionId: string | null;
  count: number;
  dimensions: { width: number; height: number };
  padding: string;
  margin: string;
  borderRadius: string;
  background: string;
  border: string;
  typography: { fontSize: string; fontWeight: string };
  boxShadow: string;
  transition: string;
}

export async function extractVisualComposition(
  page: Page,
  canonicalSections: CanonicalSection[]
): Promise<SectionCompositionSpec[]> {
  return page.evaluate((sections: CanonicalSection[]) => {
    const results: SectionCompositionSpec[] = [];

    for (const sec of sections) {
      const el = document.querySelector(sec.selector) as HTMLElement | null;
      if (!el) continue;

      const cs = getComputedStyle(el);
      const inner = (el.querySelector(':scope > div') as HTMLElement | null) || el;
      const innerCs = getComputedStyle(inner);
      const innerRect = inner.getBoundingClientRect();

      const h = el.querySelector('h1, h2, h3') as HTMLElement | null;
      const p = el.querySelector('p') as HTMLElement | null;
      const cta = el.querySelector('button, a[class*="btn"], a[class*="button"]') as HTMLElement | null;
      const media = el.querySelector('img, video, canvas, svg') as HTMLElement | null;

      const elements: CompositionElement[] = [];
      if (h) {
        const hCs = getComputedStyle(h);
        elements.push({ type: 'heading', position: hCs.textAlign === 'center' ? 'center' : 'left', fontSize: hCs.fontSize });
      }
      if (p) {
        const pCs = getComputedStyle(p);
        elements.push({ type: 'description', position: 'below-heading', fontSize: pCs.fontSize, maxWidth: pCs.maxWidth !== 'none' ? pCs.maxWidth : `${Math.round(p.getBoundingClientRect().width)}px` });
      }
      if (cta) {
        elements.push({ type: 'cta-group', position: 'below-description', layout: 'horizontal' });
      }
      if (media) {
        const mRect = media.getBoundingClientRect();
        const hRect = h?.getBoundingClientRect();
        const pos = hRect && Math.abs(mRect.top - hRect.top) < 120 && Math.abs(mRect.left - hRect.left) > 150
          ? (mRect.left > hRect.left ? 'right-of-text' : 'left-of-text')
          : 'below-cta';
        elements.push({ type: 'product-visual', position: pos });
      }

      const hRect = h?.getBoundingClientRect();
      const pRect = p?.getBoundingClientRect();
      const ctaRect = cta?.getBoundingClientRect();
      const headingToDescription = hRect && pRect && pRect.top >= hRect.bottom ? `${Math.round(pRect.top - hRect.bottom)}px` : undefined;
      const descriptionToCta = pRect && ctaRect && ctaRect.top >= pRect.bottom ? `${Math.round(ctaRect.top - pRect.bottom)}px` : undefined;

      const gridChild = Array.from(el.querySelectorAll('*')).find((c) => {
        const ccs = getComputedStyle(c);
        return ccs.display === 'grid' && ccs.gridTemplateColumns.split(/\s+/).filter(Boolean).length > 1;
      });
      const columnCount = gridChild ? getComputedStyle(gridChild).gridTemplateColumns.split(/\s+/).filter(Boolean).length : 1;

      const bgImg = cs.backgroundImage;
      const hasGradient = Boolean(bgImg && bgImg.includes('gradient'));
      const hasBlurOrGlow = Boolean((cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter && (cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter !== 'none') || (cs.boxShadow !== 'none' && cs.boxShadow.includes('rgba'));

      results.push({
        sectionId: sec.id,
        sectionType: sec.semanticRole,
        container: {
          maxWidth: innerCs.maxWidth !== 'none' ? innerCs.maxWidth : `${Math.round(innerRect.width)}px`,
          actualWidth: Math.round(innerRect.width),
          alignment: innerCs.marginLeft === innerCs.marginRight ? 'center' : 'left',
          padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
        },
        composition: {
          layout: columnCount > 1 ? `${columnCount}-column` : cs.textAlign === 'center' ? 'centered-single-column' : 'left-aligned-single-column',
          columnCount,
          elements,
          spacing: { headingToDescription, descriptionToCta },
        },
        backgroundLayers: {
          type: el.querySelector('video') ? 'video' : hasGradient ? 'gradient' : bgImg && bgImg !== 'none' ? 'image' : cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? 'solid' : 'transparent',
          color: cs.backgroundColor,
          hasGradient,
          hasBlurOrGlow,
        },
      });
    }

    return results;
  }, canonicalSections);
}

export async function extractComponentSpecs(
  page: Page,
  canonicalSections: CanonicalSection[]
): Promise<ComponentSpec[]> {
  return page.evaluate((sections: CanonicalSection[]) => {
    const specs = new Map<string, ComponentSpec>();
    const findParentSection = (y: number): string | null => {
      for (const s of sections) {
        if (y >= s.position.y && y <= s.position.y + s.dimensions.height) return s.id;
      }
      return null;
    };

    const targets: Array<{ component: string; selector: string }> = [
      { component: 'navigation', selector: 'nav, header nav' },
      { component: 'button', selector: 'button, a[class*="btn"], a[class*="button"]' },
      { component: 'card', selector: '[class*="card"], article' },
      { component: 'input', selector: 'input:not([type="hidden"]), textarea' },
      { component: 'badge', selector: '[class*="badge"], [class*="pill"]' },
    ];

    let idx = 1;
    for (const t of targets) {
      const els = Array.from(document.querySelectorAll(t.selector)).slice(0, 25);
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        const text = (el.textContent || '').trim();
        const variant = t.component === 'button'
          ? (!text ? 'icon-button' : cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? 'primary-cta' : 'ghost-button')
          : (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? 'filled' : 'outline');

        const variantKey = `${t.component}:${variant}:${cs.backgroundColor}:${cs.borderRadius}:${cs.fontSize}`;
        const existing = specs.get(variantKey);
        if (existing) {
          existing.count += 1;
        } else {
          specs.set(variantKey, {
            id: `comp_${t.component}_${String(idx++).padStart(3, '0')}`,
            component: t.component,
            variant,
            parentSectionId: findParentSection(r.top),
            count: 1,
            dimensions: { width: Math.round(r.width), height: Math.round(r.height) },
            padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
            margin: `${cs.marginTop} ${cs.marginRight} ${cs.marginBottom} ${cs.marginLeft}`,
            borderRadius: cs.borderRadius,
            background: cs.backgroundColor,
            border: cs.borderTopWidth !== '0px' ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : 'none',
            typography: { fontSize: cs.fontSize, fontWeight: cs.fontWeight },
            boxShadow: cs.boxShadow,
            transition: cs.transitionDuration !== '0s' ? `${cs.transitionProperty} ${cs.transitionDuration} ${cs.transitionTimingFunction}` : 'none',
          });
        }
      }
    }

    return Array.from(specs.values()).slice(0, 18);
  }, canonicalSections);
}
