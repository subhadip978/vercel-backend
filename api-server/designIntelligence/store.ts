import fs from 'fs';
import path from 'path';
import { DesignModuleId, DesignRecord } from './types';

export interface DesignQuery {
  q?: string;
  module?: DesignModuleId;
  category?: string;
  tag?: string;
  domain?: string;
  minConfidence?: number;
  limit?: number;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'design-intelligence.json');

export class DesignIntelligenceStore {
  private records: Map<string, DesignRecord> = new Map();
  private readonly filePath: string;

  constructor(filePath: string = DEFAULT_STORE_PATH) {
    this.filePath = filePath;
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const rec of parsed) {
          if (rec && typeof rec.id === 'string') {
            this.records.set(rec.id, rec as DesignRecord);
          }
        }
      }
    } catch {
      // Start empty if file is unreadable or malformed; never invent records
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(Array.from(this.records.values()), null, 2), 'utf-8');
  }

  upsert(record: DesignRecord): DesignRecord {
    // Deduplicate by (domain, module, category)
    for (const [existingId, existing] of this.records.entries()) {
      if (
        existing.referenceWebsite.domain === record.referenceWebsite.domain &&
        existing.module === record.module &&
        existing.category === record.category &&
        existingId !== record.id
      ) {
        this.records.delete(existingId);
      }
    }
    this.records.set(record.id, record);
    this.persist();
    return record;
  }

  upsertMany(records: DesignRecord[]): DesignRecord[] {
    for (const rec of records) {
      for (const [existingId, existing] of this.records.entries()) {
        if (
          existing.referenceWebsite.domain === rec.referenceWebsite.domain &&
          existing.module === rec.module &&
          existing.category === rec.category &&
          existingId !== rec.id
        ) {
          this.records.delete(existingId);
        }
      }
      this.records.set(rec.id, rec);
    }
    this.persist();
    return records;
  }

  getById(id: string): { record: DesignRecord; related: DesignRecord[] } | null {
    const record = this.records.get(id);
    if (!record) return null;
    const related = (record.relations || [])
      .map((rel) => this.records.get(rel.targetId))
      .filter((r): r is DesignRecord => Boolean(r));
    return { record, related };
  }

  delete(id: string): boolean {
    const existed = this.records.delete(id);
    if (existed) this.persist();
    return existed;
  }

  search(query: DesignQuery = {}): DesignRecord[] {
    const tokens = (query.q || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1);

    const scored: Array<{ record: DesignRecord; score: number }> = [];

    for (const rec of this.records.values()) {
      if (query.module && rec.module !== query.module) continue;
      if (query.category && rec.category.toLowerCase() !== query.category.toLowerCase()) continue;
      if (query.domain && !rec.referenceWebsite.domain.toLowerCase().includes(query.domain.toLowerCase())) continue;
      if (query.tag && !rec.tags.some((t) => t.toLowerCase() === query.tag!.toLowerCase())) continue;
      if (typeof query.minConfidence === 'number' && rec.confidence < query.minConfidence) continue;

      let score = rec.confidence * 0.4 + rec.reusability.score * 0.2;
      if (tokens.length > 0) {
        const haystack = JSON.stringify({
          module: rec.module,
          category: rec.category,
          tags: rec.tags,
          site: rec.referenceWebsite,
          metadata: rec.metadata,
        }).toLowerCase();

        let hits = 0;
        for (const tok of tokens) {
          if (haystack.includes(tok)) hits++;
        }
        if (hits === 0) continue;
        score += (hits / tokens.length) * 0.4;
      }

      scored.push({ record: rec, score });
    }

    scored.sort((a, b) => b.score - a.score);
    const limit = query.limit ?? 20;
    return scored.slice(0, limit).map((s) => s.record);
  }

  buildDesignContextPrompt(query: string, limit = 6): string {
    const qLower = query.toLowerCase();
    const refDomain = qLower.includes('liveblocks')
      ? 'liveblocks.io'
      : qLower.includes('nova')
      ? 'nova-agency.design'
      : undefined;

    let matches = refDomain
      ? this.search({ domain: refDomain, module: 'design_recipes', limit: 2 })
      : this.search({ q: query, limit, minConfidence: 0.4 });
    if (matches.length === 0) {
      // Default to Nova Agency Visual DNA when user doesn't specify a color/style
      matches = this.search({ domain: 'nova-agency.design', module: 'design_recipes', limit: 1 });
    }
    if (matches.length === 0) return '';

    const lines = matches.map((r) => {
      const m = r.metadata as Record<string, unknown>;
      if (r.category === 'reference_visual_dna' && m.cssVariables) {
        return [
          `REFERENCE VISUAL DESIGN SYSTEM: ${m.designStyle || r.referenceWebsite.title} (${r.referenceWebsite.url})`,
          `CSS Tokens: ${JSON.stringify(m.cssVariables)}`,
          `Typography: ${JSON.stringify(m.typography)}`,
          `Layout & Alignment: ${(m.layoutRules as string[] || []).join(' | ')}`,
          `Components: ${JSON.stringify(m.components)}`,
          `Effects & Motion: ${(m.effectsAndMotion as string[] || []).join(' | ')}`,
          `Responsive Rules: ${(m.responsiveRules as string[] || []).join(' | ')}`,
          `Do's & Don'ts: ${(m.dosAndDonts as string[] || []).join(' | ')}`,
        ].join('\n');
      }
      return `- [${r.module}/${r.category}] (${r.referenceWebsite.domain}, conf=${r.confidence.toFixed(2)}): ${JSON.stringify(r.metadata)}`;
    });
    return `RETRIEVED DESIGN INTELLIGENCE (model-independent implementation spec):\n${lines.join('\n\n')}`;
  }

  count(): number {
    return this.records.size;
  }
}

export const designStore = new DesignIntelligenceStore();
