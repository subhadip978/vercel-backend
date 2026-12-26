import crypto from 'crypto';
import {
  DesignModuleId,
  DesignModuleMetadata,
  DesignRecord,
  ReferenceWebsite,
} from './types';

function makeId(module: DesignModuleId, domain: string, category: string): string {
  const hash = crypto.createHash('sha1').update(`${module}:${domain}:${category}:${Date.now()}`).digest('hex').slice(0, 10);
  return `di_${module}_${hash}`;
}

function unique(arr: string[], max = 16): string[] {
  return Array.from(new Set(arr.map((s) => s.trim()).filter(Boolean))).slice(0, max);
}

export async function extractDesignIntelligenceFromUrl(
  url: string,
  options: { industry?: string; screenshotUrl?: string } = {}
): Promise<DesignRecord[]> {
  const parsedUrl = new URL(url);
  const res = await fetch(parsedUrl.toString(), {
    headers: { 'User-Agent': 'DesignIntelligenceExtractor/1.0' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  const html = await res.text();
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const site: ReferenceWebsite = {
    url: parsedUrl.toString(),
    domain: parsedUrl.hostname,
    title: titleMatch?.[1]?.trim(),
    industry: options.industry,
  };

  const now = new Date().toISOString();
  const baseProvenance = {
    extractedAt: now,
    extractor: 'dom_css_regex_v1',
    method: 'dom_css_parse' as const,
    sourceUrl: site.url,
  };

  const screenshots = options.screenshotUrl
    ? [{ urlOrPath: options.screenshotUrl, viewport: 'desktop' }]
    : undefined;

  const records: DesignRecord[] = [];
  const addRecord = <T extends DesignModuleMetadata>(
    module: DesignModuleId,
    category: string,
    metadata: T,
    confidence: number,
    tags: string[],
    relations: DesignRecord['relations'] = []
  ): DesignRecord<T> => {
    const rec: DesignRecord<T> = {
      id: makeId(module, site.domain, category),
      referenceWebsite: site,
      module,
      category,
      metadata,
      screenshots,
      confidence,
      provenance: baseProvenance,
      tags: unique([site.domain, ...(options.industry ? [options.industry] : []), ...tags]),
      reusability: {
        score: confidence,
        frameworks: ['react', 'tailwind'],
      },
      relations,
    };
    records.push(rec);
    return rec;
  };

  // 1. Visual DNA (colors, fonts, gradients, shadows)
  const hexColors = unique(html.match(/#[0-9a-fA-F]{3,8}\b/g) || [], 20);
  const fonts = unique(
    Array.from(html.matchAll(/font-family\s*:\s*([^;}"']+)/gi)).map((m) => m[1]),
    8
  );
  const gradients = unique(html.match(/(?:linear|radial|conic)-gradient\([^)]+\)/gi) || [], 8);
  const shadows = unique(
    Array.from(html.matchAll(/box-shadow\s*:\s*([^;}"']+)/gi)).map((m) => m[1]),
    8
  );

  const visualRec = addRecord(
    'visual_dna',
    'palette',
    {
      colorPalettes: hexColors,
      typography: { fontFamilies: fonts },
      gradients,
      shadows,
    },
    hexColors.length > 0 || fonts.length > 0 ? 0.8 : 0.35,
    ['visual-dna', ...(gradients.length ? ['gradients'] : [])]
  );

  // 2. Layout Intelligence
  const grids = unique(html.match(/\bgrid-cols-\d+\b|display\s*:\s*grid/gi) || [], 10);
  const containers = unique(html.match(/\bmax-w-[a-z0-9]+\b/gi) || [], 8);
  const layoutRec = addRecord(
    'layout_intelligence',
    'grid',
    { gridSystems: grids, containers },
    grids.length > 0 || containers.length > 0 ? 0.75 : 0.35,
    ['layout', 'grid']
  );

  // 3. Section Intelligence
  const sectionMatches = unique(
    Array.from(html.matchAll(/<(header|nav|main|section|footer)\b[^>]*>/gi)).map((m) => m[1].toLowerCase()),
    12
  );
  addRecord(
    'section_intelligence',
    'page_sections',
    { sectionType: 'mixed', slots: sectionMatches },
    sectionMatches.length > 0 ? 0.75 : 0.3,
    ['sections', ...sectionMatches]
  );

  // 4. Component Intelligence
  const hasNav = /<nav\b/i.test(html);
  const hasForm = /<form\b/i.test(html);
  const buttonCount = (html.match(/<button\b/gi) || []).length;
  addRecord(
    'component_intelligence',
    'ui_primitives',
    {
      componentType: hasNav ? 'navigation' : 'button',
      variants: [
        ...(hasNav ? ['navigation'] : []),
        ...(hasForm ? ['form'] : []),
        ...(buttonCount > 0 ? [`button(${buttonCount})`] : []),
      ],
    },
    buttonCount > 0 || hasNav ? 0.75 : 0.3,
    ['components']
  );

  // 5. Motion Intelligence
  const keyframes = unique(
    Array.from(html.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)/g)).map((m) => m[1]),
    10
  );
  const transitions = unique(
    Array.from(html.matchAll(/transition(?:-duration)?\s*:\s*([^;}"']+)/gi)).map((m) => m[1]),
    8
  );
  const motionRec = addRecord(
    'motion_intelligence',
    'animation',
    { keyframes, transitions },
    keyframes.length > 0 || transitions.length > 0 ? 0.7 : 0.25,
    ['motion']
  );

  // 6. 3D & Spatial Intelligence
  const threeDetected = /three(?:\.min)?\.js|@react-three|webgl/i.test(html);
  addRecord(
    'spatial_3d_intelligence',
    'webgl',
    { libraries: threeDetected ? ['three/webgl'] : [] },
    threeDetected ? 0.8 : 0.2,
    threeDetected ? ['3d', 'webgl'] : ['2d']
  );

  // 7. Interaction Intelligence
  const hoverClasses = unique(html.match(/\bhover:[a-zA-Z0-9_-]+/g) || [], 12);
  addRecord(
    'interaction_intelligence',
    'hover',
    { hoverInteractions: hoverClasses },
    hoverClasses.length > 0 ? 0.75 : 0.3,
    ['interaction', 'hover']
  );

  // 8. Responsive Intelligence
  const breakpoints = unique(html.match(/\b(?:sm|md|lg|xl|2xl):|@media\s*\([^)]+\)/g) || [], 12);
  addRecord(
    'responsive_intelligence',
    'breakpoints',
    { breakpoints },
    breakpoints.length > 0 ? 0.8 : 0.3,
    ['responsive']
  );

  // 9. Visual Effects Intelligence
  const blurEffects = unique(html.match(/\bbackdrop-blur[a-z0-9-]*|\bblur-\[?[a-z0-9]+\]?/gi) || [], 8);
  addRecord(
    'visual_effects_intelligence',
    'blur',
    { glassmorphism: blurEffects.length > 0, blur: blurEffects },
    blurEffects.length > 0 ? 0.75 : 0.25,
    ['effects']
  );

  // 10. Design System Intelligence
  const cssVars: Record<string, string> = {};
  for (const m of html.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;}"']+)/g)) {
    cssVars[m[1]] = m[2].trim();
    if (Object.keys(cssVars).length >= 25) break;
  }
  addRecord(
    'design_system_intelligence',
    'tokens',
    { designTokens: cssVars },
    Object.keys(cssVars).length > 0 ? 0.85 : 0.25,
    ['design-system', 'tokens']
  );

  // 11. Page & Composition Intelligence
  addRecord(
    'page_composition_intelligence',
    'structure',
    { sectionOrder: sectionMatches, contentDensity: sectionMatches.length > 6 ? 'high' : 'medium' },
    sectionMatches.length > 0 ? 0.7 : 0.3,
    ['composition']
  );

  // 12. Design Recipes & Patterns (links Visual DNA + Layout + Motion)
  addRecord(
    'design_recipes',
    'full_page',
    {
      visualStyleIds: [visualRec.id],
      layoutPatternIds: [layoutRec.id],
      motionIds: [motionRec.id],
      recipeSummary: `${site.domain} extracted recipe`,
    },
    0.7,
    ['recipe'],
    [
      { targetId: visualRec.id, type: 'uses' },
      { targetId: layoutRec.id, type: 'uses' },
      { targetId: motionRec.id, type: 'uses' },
    ]
  );

  return records;
}
