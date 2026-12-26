import { CanonicalSection, QualityReport, ReferenceWebsite, VisualDnaMetadata } from '../types';
import { ComponentSpec, SectionCompositionSpec } from './visualComposition';

export interface UnifiedDesignRecipeInput {
  site: ReferenceWebsite;
  visualDna: VisualDnaMetadata;
  layout: Record<string, unknown>;
  canonicalSections: CanonicalSection[];
  sectionCompositions: SectionCompositionSpec[];
  componentSpecs: ComponentSpec[];
  responsive: Record<string, unknown>;
  motion: Record<string, unknown>;
  visualEffects: Record<string, unknown>;
  designTokens: Record<string, string>;
  sourceIntelligenceIds: string[];
}

export function compileUnifiedDesignRecipe(input: UnifiedDesignRecipeInput) {
  const missingInformation: string[] = [];
  if (!input.visualDna.semanticColors?.length) missingInformation.push('semanticColors');
  if (!input.sectionCompositions.length) missingInformation.push('sectionCompositions');
  if (!input.componentSpecs.length) missingInformation.push('componentSpecs');
  if (!Object.keys(input.designTokens).length) missingInformation.push('cssCustomProperties');

  const compBySection = new Map<string, ComponentSpec[]>();
  for (const c of input.componentSpecs) {
    const key = c.parentSectionId || 'unassigned';
    const list = compBySection.get(key) || [];
    list.push(c);
    compBySection.set(key, list);
  }

  const pageStructure = input.canonicalSections.map((sec) => {
    const comp = input.sectionCompositions.find((sc) => sc.sectionId === sec.id);
    return {
      sectionId: sec.id,
      section: sec.semanticRole,
      order: sec.order,
      dimensions: sec.dimensions,
      composition: comp?.composition || null,
      container: comp?.container || null,
      backgroundLayers: comp?.backgroundLayers || null,
      components: (compBySection.get(sec.id) || []).map((c) => ({
        id: c.id,
        component: c.component,
        variant: c.variant,
        dimensions: c.dimensions,
        borderRadius: c.borderRadius,
        background: c.background,
      })),
    };
  });

  return {
    site: input.site.domain,
    globalDesignIdentity: {
      theme: input.visualDna.theme || 'unknown',
      industry: input.site.industry || 'unspecified',
      headingFont: input.visualDna.typography?.headingFont || null,
      bodyFont: input.visualDna.typography?.bodyFont || null,
    },
    colorSystem: {
      palette: input.visualDna.colorPalettes || [],
      semanticColors: input.visualDna.semanticColors || [],
    },
    typographySystem: input.visualDna.fontHierarchy || [],
    pageLayout: input.layout,
    sectionOrder: input.canonicalSections.map((s) => `${s.id}:${s.semanticRole}`),
    pageStructure,
    componentPatterns: input.componentSpecs,
    motionAndInteractions: input.motion,
    visualEffects: input.visualEffects,
    responsiveBehavior: input.responsive,
    designTokens: input.designTokens,
    sourceIntelligenceIds: input.sourceIntelligenceIds,
    missingInformation,
  };
}

export function buildQualityReport(
  canonicalSections: CanonicalSection[],
  stats: { zeroSizedFiltered: number; hiddenFiltered: number; nestedFiltered: number },
  sectionCompositions: SectionCompositionSpec[],
  componentSpecs: ComponentSpec[],
  visualDna: VisualDnaMetadata,
  responsive: { desktopLayout?: string; tabletLayout?: string; mobileLayout?: string }
): QualityReport {
  const unclassifiedSections = canonicalSections.filter((s) => s.semanticRole === 'unclassified').length;
  const classifiedRatio = canonicalSections.length > 0
    ? Math.round(((canonicalSections.length - unclassifiedSections) / canonicalSections.length) * 100)
    : 0;

  const visualDnaScore = Math.min(
    100,
    (visualDna.semanticColors?.length ? 50 : 0) +
      (visualDna.fontHierarchy?.length ? 35 : 0) +
      (visualDna.theme && visualDna.theme !== 'unknown' ? 15 : 0)
  );
  const compositionScore = canonicalSections.length > 0
    ? Math.round((sectionCompositions.length / canonicalSections.length) * 100)
    : 0;
  const componentScore = componentSpecs.length > 0
    ? Math.min(100, 50 + Math.round((componentSpecs.filter((c) => c.parentSectionId).length / componentSpecs.length) * 50))
    : 0;
  const responsiveScore = [responsive.desktopLayout, responsive.tabletLayout, responsive.mobileLayout].filter(Boolean).length * 33;
  const recipeScore = Math.round((visualDnaScore + classifiedRatio + compositionScore + componentScore + responsiveScore) / 5);

  const warnings: string[] = [];
  if (unclassifiedSections > 0) warnings.push(`${unclassifiedSections} section(s) could not be classified semantically.`);
  if (stats.zeroSizedFiltered > 0) warnings.push(`Filtered ${stats.zeroSizedFiltered} zero-sized element(s).`);
  if (stats.nestedFiltered > 0) warnings.push(`Filtered ${stats.nestedFiltered} nested/duplicate section(s).`);
  if (componentSpecs.length === 0) warnings.push('No reusable UI components were detected.');

  return {
    canonicalSections: canonicalSections.length,
    unclassifiedSections,
    duplicateSections: 0,
    zeroSizedFiltered: stats.zeroSizedFiltered,
    nestedFiltered: stats.nestedFiltered,
    hiddenFiltered: stats.hiddenFiltered,
    scores: {
      visualDna: visualDnaScore,
      sectionIntelligence: classifiedRatio,
      visualComposition: compositionScore,
      componentIntelligence: componentScore,
      responsiveIntelligence: Math.min(100, responsiveScore),
      designRecipeCompleteness: recipeScore,
    },
    warnings,
  };
}
