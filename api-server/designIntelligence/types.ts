/**
 * Design Intelligence Library — Unified Data Model & Extensible Module Registry
 *
 * 12 logical knowledge modules with typed metadata, relationships, provenance,
 * confidence scoring, screenshots, tags, and reusability info.
 * New modules can be registered dynamically via `registerDesignModule()`.
 */

export type BuiltinDesignModuleId =
  | 'visual_dna'
  | 'layout_intelligence'
  | 'section_intelligence'
  | 'component_intelligence'
  | 'motion_intelligence'
  | 'spatial_3d_intelligence'
  | 'interaction_intelligence'
  | 'responsive_intelligence'
  | 'visual_effects_intelligence'
  | 'design_system_intelligence'
  | 'page_composition_intelligence'
  | 'visual_composition_intelligence'
  | 'design_recipes';

export type DesignModuleId = BuiltinDesignModuleId | (string & {});

export interface ReferenceWebsite {
  url: string;
  domain: string;
  title?: string;
  industry?: string;
}

export interface ReferenceScreenshot {
  urlOrPath: string;
  viewport?: 'desktop' | 'tablet' | 'mobile' | string;
  caption?: string;
}

export interface ExtractionProvenance {
  extractedAt: string;
  extractor: string;
  method: 'dom_css_parse' | 'playwright_computed' | 'manual_import' | 'api_ingest' | string;
  sourceUrl: string;
  selectorOrPath?: string;
}

export interface ReusabilityInfo {
  score: number; // 0..1
  frameworks: string[];
  dependencies?: string[];
  notes?: string;
}

export type DesignRelationType = 'uses' | 'part_of' | 'pairs_with' | 'variant_of';

export interface DesignRelation {
  targetId: string;
  type: DesignRelationType;
}

// --- Module-Specific Metadata Interfaces ---

export type EvidenceSourceType =
  | 'dom'
  | 'computed_css'
  | 'screenshot'
  | 'runtime_interaction'
  | 'inference';

export type EvidenceReliability =
  | 'directly_observed'
  | 'derived'
  | 'ai_inferred'
  | 'unknown';

export interface EvidenceItem<T> {
  value: T;
  source: EvidenceSourceType;
  reliability: EvidenceReliability;
  selector?: string;
  viewport?: string;
  confidence: number;
  method: string;
}

export type SemanticColorRole =
  | 'page_background'
  | 'section_background'
  | 'surface_background'
  | 'primary_background'
  | 'secondary_background'
  | 'surface'
  | 'elevated_surface'
  | 'primary_text'
  | 'secondary_text'
  | 'muted_text'
  | 'primary_button_background'
  | 'primary_button_text'
  | 'primary_accent'
  | 'secondary_accent'
  | 'accent'
  | 'border'
  | 'divider'
  | 'gradient'
  | 'unclassified';

export interface SemanticColorToken {
  original: string;
  normalizedHex: string;
  normalizedRgba?: string;
  alpha?: number;
  role: SemanticColorRole;
  frequency: number;
  elements: string[];
  viewport: string;
  source: EvidenceSourceType;
  reliability?: EvidenceReliability;
  confidence: number;
}

export interface TypographyLevel {
  level: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  letterSpacing?: string;
  textTransform?: string;
  textAlign?: string;
  maxWidth?: string;
  approxLines?: number;
  sections?: string[];
  count?: number;
}

export interface VisualDnaMetadata {
  theme?: 'dark' | 'light' | 'mixed' | 'unknown';
  semanticColors?: SemanticColorToken[];
  colorPalettes?: string[];
  typography?: { fontFamilies?: string[]; headingFont?: string; bodyFont?: string };
  fontHierarchy?: TypographyLevel[];
  gradients?: string[];
  shadows?: string[];
  borders?: string[];
  backgroundTreatments?: string[];
  visualIdentity?: string;
}

export interface LayoutIntelligenceMetadata {
  container?: { maxWidth: string; alignment: 'center' | 'left' | 'full' | string };
  layout?: { type: string; columns: number; gap: string };
  spacingTokens?: { sectionPaddingY?: string; contentGap?: string };
  gridSystems?: string[];
  spacing?: string[];
  alignment?: string[];
  containers?: string[];
  columns?: number[];
  layoutComposition?: string;
}

export interface CanonicalSection {
  id: string;
  type: string;
  semanticRole: string;
  selector: string;
  tagName: string;
  order: number;
  visible: boolean;
  dimensions: { width: number; height: number };
  position: { x: number; y: number };
  content: {
    headings: string[];
    paragraphCount: number;
    buttonCount: number;
    imageCount: number;
  };
  confidence: number;
  evidence: string;
}

export interface QualityReport {
  canonicalSections: number;
  unclassifiedSections: number;
  duplicateSections: number;
  zeroSizedFiltered: number;
  nestedFiltered: number;
  hiddenFiltered: number;
  scores: Record<string, number>;
  warnings: string[];
}

export interface SectionIntelligenceMetadata {
  sectionType: 'hero' | 'feature' | 'testimonials' | 'pricing' | 'cta' | 'footer' | string;
  structure?: string;
  slots?: string[];
  codeSnippet?: string;
}

export interface ComponentIntelligenceMetadata {
  componentType: 'navigation' | 'button' | 'card' | 'form' | 'tabs' | 'modal' | 'dropdown' | string;
  variants?: string[];
  states?: string[];
  codeSnippet?: string;
}

export interface MotionIntelligenceMetadata {
  cssAnimations?: string[];
  transitions?: string[];
  keyframes?: string[];
  easing?: string[];
  duration?: string[];
  scrollTriggered?: boolean;
  animationSequences?: string[];
}

export interface Spatial3DIntelligenceMetadata {
  libraries?: string[];
  objects?: string[];
  rotation?: string;
  perspective?: string;
  depth?: string;
  lighting?: string[];
  cameraBehaviour?: string;
  shaders?: string[];
}

export interface InteractionIntelligenceMetadata {
  hoverInteractions?: string[];
  cursorTracking?: boolean;
  mouseInteractions?: string[];
  dragInteractions?: boolean;
  magneticButtons?: boolean;
  interactiveComponents?: string[];
}

export interface ResponsiveIntelligenceMetadata {
  desktopLayout?: string;
  tabletLayout?: string;
  mobileLayout?: string;
  breakpoints?: string[];
  transformations?: string[];
}

export interface VisualEffectsIntelligenceMetadata {
  glassmorphism?: boolean;
  blur?: string[];
  glow?: string[];
  particles?: boolean;
  noise?: boolean;
  textures?: string[];
  backgroundEffects?: string[];
}

export interface DesignSystemIntelligenceMetadata {
  designTokens?: Record<string, string>;
  typographyScales?: string[];
  spacingScales?: string[];
  componentConsistency?: string;
  colorSystems?: string[];
}

export interface PageCompositionIntelligenceMetadata {
  pageStructure?: string;
  sectionOrder?: string[];
  visualHierarchy?: string;
  contentDensity?: 'low' | 'medium' | 'high' | string;
  pageStorytelling?: string;
}

export interface DesignRecipesMetadata {
  visualStyleIds?: string[];
  layoutPatternIds?: string[];
  componentIds?: string[];
  motionIds?: string[];
  recipeSummary?: string;
}

export type DesignModuleMetadata =
  | VisualDnaMetadata
  | LayoutIntelligenceMetadata
  | SectionIntelligenceMetadata
  | ComponentIntelligenceMetadata
  | MotionIntelligenceMetadata
  | Spatial3DIntelligenceMetadata
  | InteractionIntelligenceMetadata
  | ResponsiveIntelligenceMetadata
  | VisualEffectsIntelligenceMetadata
  | DesignSystemIntelligenceMetadata
  | PageCompositionIntelligenceMetadata
  | DesignRecipesMetadata
  | Record<string, unknown>;

export interface DesignRecord<TMeta = DesignModuleMetadata> {
  id: string;
  referenceWebsite: ReferenceWebsite;
  module: DesignModuleId;
  category: string;
  metadata: TMeta;
  screenshots?: ReferenceScreenshot[];
  confidence: number; // 0..1
  provenance: ExtractionProvenance;
  tags: string[];
  reusability: ReusabilityInfo;
  relations?: DesignRelation[];
}

export interface DesignModuleDefinition {
  id: DesignModuleId;
  name: string;
  description: string;
  categories: string[];
}

const MODULE_REGISTRY = new Map<DesignModuleId, DesignModuleDefinition>([
  ['visual_dna', { id: 'visual_dna', name: 'Visual DNA', description: 'Color palettes, typography, font hierarchy, gradients, shadows, borders, backgrounds, visual identity.', categories: ['palette', 'typography', 'gradients', 'shadows', 'identity'] }],
  ['layout_intelligence', { id: 'layout_intelligence', name: 'Layout Intelligence', description: 'Grid systems, spacing, alignment, containers, columns, layout composition.', categories: ['grid', 'spacing', 'container', 'composition'] }],
  ['section_intelligence', { id: 'section_intelligence', name: 'Section Intelligence', description: 'Hero, feature, testimonials, pricing, CTA, footer, and reusable sections.', categories: ['hero', 'feature', 'testimonials', 'pricing', 'cta', 'footer'] }],
  ['component_intelligence', { id: 'component_intelligence', name: 'Component Intelligence', description: 'Navigation, buttons, cards, forms, tabs, modals, dropdowns.', categories: ['navigation', 'button', 'card', 'form', 'tabs', 'modal', 'dropdown'] }],
  ['motion_intelligence', { id: 'motion_intelligence', name: 'Motion Intelligence', description: 'CSS animations, transitions, keyframes, easing, duration, scroll-triggered animations.', categories: ['animation', 'transition', 'keyframes', 'scroll'] }],
  ['spatial_3d_intelligence', { id: 'spatial_3d_intelligence', name: '3D & Spatial Intelligence', description: 'Three.js, WebGL, 3D objects, rotation, perspective, depth, lighting, camera, shaders.', categories: ['threejs', 'webgl', 'camera', 'lighting', 'shader'] }],
  ['interaction_intelligence', { id: 'interaction_intelligence', name: 'Interaction Intelligence', description: 'Hover, cursor tracking, mouse, drag, magnetic buttons, interactive components.', categories: ['hover', 'cursor', 'drag', 'magnetic'] }],
  ['responsive_intelligence', { id: 'responsive_intelligence', name: 'Responsive Intelligence', description: 'Desktop, tablet, mobile layouts, breakpoints, responsive transformations.', categories: ['breakpoints', 'mobile', 'tablet', 'desktop'] }],
  ['visual_effects_intelligence', { id: 'visual_effects_intelligence', name: 'Visual Effects Intelligence', description: 'Glassmorphism, blur, glow, particles, noise, textures, background effects.', categories: ['glassmorphism', 'blur', 'glow', 'particles', 'noise'] }],
  ['design_system_intelligence', { id: 'design_system_intelligence', name: 'Design System Intelligence', description: 'Design tokens, typography scales, spacing scales, component consistency, color systems.', categories: ['tokens', 'scales', 'color_system'] }],
  ['page_composition_intelligence', { id: 'page_composition_intelligence', name: 'Page & Composition Intelligence', description: 'Complete page structures, section ordering, visual hierarchy, content density, storytelling.', categories: ['structure', 'hierarchy', 'storytelling'] }],
  ['design_recipes', { id: 'design_recipes', name: 'Design Recipes & Patterns', description: 'Reusable combinations of visual styles, layouts, components, motion, and full page recipes.', categories: ['recipe', 'pattern', 'full_page'] }],
]);

export function registerDesignModule(def: DesignModuleDefinition): void {
  MODULE_REGISTRY.set(def.id, def);
}

export function listDesignModules(): DesignModuleDefinition[] {
  return Array.from(MODULE_REGISTRY.values());
}

export function getDesignModule(id: DesignModuleId): DesignModuleDefinition | undefined {
  return MODULE_REGISTRY.get(id);
}
