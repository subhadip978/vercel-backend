import { Page } from 'playwright';
import { CanonicalSection } from '../types';

export interface SectionRegistryResult {
  sections: CanonicalSection[];
  stats: {
    zeroSizedFiltered: number;
    hiddenFiltered: number;
    nestedFiltered: number;
  };
}

export async function buildCanonicalSectionRegistry(page: Page): Promise<SectionRegistryResult> {
  return page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('header, nav, main > section, section, footer'));
    let zeroSizedFiltered = 0;
    let hiddenFiltered = 0;
    let nestedFiltered = 0;

    const acceptedEls: Element[] = [];
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        zeroSizedFiltered++;
        continue;
      }
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
        hiddenFiltered++;
        continue;
      }
      // Filter nested nav inside header, or nested sections inside another accepted section
      const parentSection = el.parentElement?.closest('header, main > section, section, footer');
      if (parentSection && candidates.includes(parentSection)) {
        nestedFiltered++;
        continue;
      }
      acceptedEls.push(el);
    }

    const sections: CanonicalSection[] = acceptedEls.slice(0, 25).map((el, idx) => {
      const r = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();
      const text = (el.textContent || '').toLowerCase();
      const headings = Array.from(el.querySelectorAll('h1, h2, h3'))
        .map((h) => h.textContent?.trim() || '')
        .filter(Boolean)
        .slice(0, 4);

      let semanticRole = 'unclassified';
      let confidence = 0.5;
      let evidence = `tag=${tag}`;

      if (tag === 'header') {
        semanticRole = 'header';
        confidence = 0.95;
      } else if (tag === 'nav') {
        semanticRole = 'navigation';
        confidence = 0.9;
      } else if (tag === 'footer') {
        semanticRole = 'footer';
        confidence = 0.95;
      } else if (tag === 'section') {
        if (r.top < 700 && el.querySelector('h1')) {
          semanticRole = 'hero';
          confidence = 0.95;
          evidence = 'above-fold + h1';
        } else if (/pricing|plan|\$\d+|per month/i.test(text)) {
          semanticRole = 'pricing';
          confidence = 0.85;
          evidence = 'pricing keywords';
        } else if (/faq|frequently asked/i.test(text)) {
          semanticRole = 'faq';
          confidence = 0.85;
          evidence = 'faq keywords';
        } else if (/testimonial|customer|review|trusted by/i.test(text)) {
          semanticRole = el.querySelectorAll('img, svg').length >= 4 && text.length < 400 ? 'logo_cloud' : 'testimonials';
          confidence = 0.8;
          evidence = 'social-proof/testimonial keywords';
        } else if (/compare|comparison|vs\b/i.test(text)) {
          semanticRole = 'comparison';
          confidence = 0.8;
          evidence = 'comparison keywords';
        } else if (/feature|capabilit|workflow|built for/i.test(text)) {
          semanticRole = 'features';
          confidence = 0.8;
          evidence = 'feature keywords';
        } else if (/get started|sign up|try free|start building/i.test(text) && r.height < 600) {
          semanticRole = 'cta';
          confidence = 0.8;
          evidence = 'cta keywords + compact height';
        }
      }

      const order = idx + 1;
      const id = `section_${semanticRole}_${String(order).padStart(3, '0')}`;
      const selector = el.id ? `${tag}#${el.id}` : `${tag}:nth-of-type(${order})`;

      return {
        id,
        type: semanticRole,
        semanticRole,
        selector,
        tagName: tag,
        order,
        visible: true,
        dimensions: { width: Math.round(r.width), height: Math.round(r.height) },
        position: { x: Math.round(r.x), y: Math.round(r.y) },
        content: {
          headings,
          paragraphCount: el.querySelectorAll('p').length,
          buttonCount: el.querySelectorAll('button, a[class*="btn"], a[class*="button"]').length,
          imageCount: el.querySelectorAll('img, svg, video, canvas').length,
        },
        confidence,
        evidence,
      };
    });

    return {
      sections,
      stats: { zeroSizedFiltered, hiddenFiltered, nestedFiltered },
    };
  });
}
