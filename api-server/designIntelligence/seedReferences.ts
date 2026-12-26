import { designStore } from './store';
import { DesignRecord } from './types';

const NOW = '2026-12-26T00:00:00.000Z';

export function ensureReferenceVisualDnaSeeded(): void {
  const hasLiveblocks = Boolean(designStore.getById('di_design_recipes_liveblocks_ref'));
  const hasNova = Boolean(designStore.getById('di_design_recipes_nova_agency_ref'));
  if (hasLiveblocks && hasNova) return;

  const records: DesignRecord[] = [];

  if (!hasLiveblocks) {
    records.push({
      id: 'di_design_recipes_liveblocks_ref',
      referenceWebsite: { url: 'https://liveblocks.io/', domain: 'liveblocks.io', title: 'Liveblocks — Dark Minimal', industry: 'saas' },
      module: 'design_recipes',
      category: 'reference_visual_dna',
      confidence: 0.95,
      provenance: { extractedAt: NOW, extractor: 'reference_visual_dna_v1', method: 'manual_import', sourceUrl: 'https://liveblocks.io/' },
      tags: ['liveblocks', 'dark-minimal', 'saas', 'developer', 'monochromatic'],
      reusability: { score: 0.95, frameworks: ['react', 'tailwind', 'css'] },
      metadata: {
        designStyle: 'Liveblocks — Dark Minimal Technical SaaS',
        cssVariables: {
          '--lb-background': '#000000',
          '--lb-surface': '#0A0A0A',
          '--lb-surface-elevated': '#161616',
          '--lb-text-primary': '#FFFFFF',
          '--lb-text-secondary': '#B7B4B4',
          '--lb-text-muted': '#918D8D',
          '--lb-text-subtle': '#635F5F',
          '--lb-accent-purple': '#D165EC',
          '--lb-accent-blue': '#88BEF2',
          '--lb-accent-amber': '#EFD26C',
          '--lb-border': 'rgba(255, 255, 255, 0.12)',
          '--lb-overlay': 'rgba(253, 252, 252, 0.16)',
        },
        typography: {
          primaryFont: 'Suisse, Inter, sans-serif',
          monoFont: 'JetBrains Mono, monospace',
          h1: 'clamp(40px, 5vw, 60px) / 1.1 / 500 / letter-spacing: -0.02em',
          h2: '52px / 1.15 / 500',
          body: '14px / 1.6 / #B7B4B4',
        },
        layoutRules: [
          'Container: width: min(100% - 48px, 1536px); margin-inline: auto;',
          'Hero: min-height: 85vh, centered flex column, padding: 120px 24px 96px, bg #000000',
          'Hero H1 max-width: 950px; description p max-width: 580px; horizontal CTA group below',
          '4px spacing grid (4px, 8px, 16px, 28px, 48px); radii: 4px, 6px, 8px',
        ],
        components: {
          buttonPrimary: 'padding: 10px 16px; border-radius: 6px; background: #FFFFFF; color: #000000; font-size: 14px; font-weight: 500; hover: translateY(-2px)',
          cards: '1px solid rgba(255,255,255,0.12), minimal shadows, subtle radial/mesh gradients',
        },
        effectsAndMotion: [
          'Subtle radial & mesh gradients, curved gradient arcs, selective purple (#D165EC) and blue (#88BEF2) highlights',
          'Smooth reveal animations, opacity/translate transitions, respect prefers-reduced-motion',
        ],
        responsiveRules: [
          '@media (max-width: 768px): .lb-hero min-height: 75vh, padding: 96px 20px 64px; h1 font-size: clamp(36px, 10vw, 48px)',
        ],
        dosAndDonts: [
          'DO: Keep interface minimal, technical, spacious with fine 1px borders',
          'DONT: Use heavy card shadows, excessively rounded buttons, or decorative color clutter',
        ],
      },
    });
  }

  if (!hasNova) {
    records.push({
      id: 'di_design_recipes_nova_agency_ref',
      referenceWebsite: { url: 'https://nova-agency.design/', domain: 'nova-agency.design', title: 'Nova Agency — Creative Digital Agency', industry: 'agency' },
      module: 'design_recipes',
      category: 'reference_visual_dna',
      confidence: 0.95,
      provenance: { extractedAt: NOW, extractor: 'reference_visual_dna_v1', method: 'manual_import', sourceUrl: 'https://nova-agency.design/' },
      tags: ['nova', 'nova-agency', 'agency', 'creative', 'editorial', 'lime'],
      reusability: { score: 0.95, frameworks: ['react', 'tailwind', 'css'] },
      metadata: {
        designStyle: 'Nova Agency — Editorial Creative Digital Agency',
        cssVariables: {
          '--nova-background': '#08090D',
          '--nova-background-secondary': '#101116',
          '--nova-surface': '#151720',
          '--nova-text-primary': '#F7F7F5',
          '--nova-text-secondary': '#A4A5AD',
          '--nova-text-muted': '#747681',
          '--nova-accent-lime': '#D7FF45',
          '--nova-accent-lime-soft': 'rgba(215, 255, 69, 0.12)',
          '--nova-border': 'rgba(255, 255, 255, 0.12)',
          '--nova-glow': 'rgba(215, 255, 69, 0.18)',
        },
        typography: {
          primaryFont: 'Bold modern grotesk display sans-serif',
          h1: 'clamp(52px, 7vw, 104px) / 0.98 / 700 / letter-spacing: -0.065em',
          body: '16px / 1.65 / #A4A5AD',
          microLabels: 'Uppercase micro-labels for project categories and section identifiers',
        },
        layoutRules: [
          'Container: width: min(100% - 64px, 1440px); margin-inline: auto;',
          'Hero: asymmetric 2-column grid (1.15fr 0.85fr), min-height: 90vh, gap: 48px, padding: 120px 0',
          'Left-aligned oversized editorial headline (max-width: 850px) + right-side/background visual',
          'Full-width portfolio sections, large image-to-text ratios, clear separation of services/projects/process/about',
        ],
        components: {
          buttonPrimary: 'padding: 14px 22px; border-radius: 4px; background: #D7FF45; color: #08090D; font-weight: 600; hover: translateY(-3px)',
          cards: 'background: #151720; border: 1px solid rgba(255,255,255,0.12); border-radius: 12px; hover: translateY(-6px) + border-color rgba(215,255,69,0.5)',
        },
        effectsAndMotion: [
          'Oversized editorial typography, masked image reveals, staggered text/image entrances, image zoom on card hover',
          'Subtle lime glow effects; avoid excessive neon glow or unnecessary animation',
        ],
        responsiveRules: [
          '@media (max-width: 768px): .nova-hero grid-template-columns: 1fr; min-height: auto; padding: 100px 0 64px; h1 font-size: clamp(44px, 12vw, 68px)',
        ],
        dosAndDonts: [
          'DO: Use intentional asymmetry, strong negative space, and large project imagery',
          'DONT: Use generic SaaS card grids or excessive neon glow',
        ],
      },
    });
  }

  if (records.length > 0) {
    designStore.upsertMany(records);
  }
}
