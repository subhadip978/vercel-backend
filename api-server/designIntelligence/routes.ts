import { Router } from 'express';
import { designStore } from './store';
import { extractDesignIntelligenceFromUrl } from './extractor';
import { inspectAndExtractSite } from './playwrightInspector';
import { DesignModuleId, DesignRecord, listDesignModules } from './types';

export const designIntelligenceRouter = Router();

designIntelligenceRouter.get('/modules', (_req, res) => {
  res.json({ modules: listDesignModules(), totalRecords: designStore.count() });
});

designIntelligenceRouter.get('/records', (req, res) => {
  const { q, module, category, tag, domain, minConfidence, limit } = req.query;
  const records = designStore.search({
    q: typeof q === 'string' ? q : undefined,
    module: typeof module === 'string' ? (module as DesignModuleId) : undefined,
    category: typeof category === 'string' ? category : undefined,
    tag: typeof tag === 'string' ? tag : undefined,
    domain: typeof domain === 'string' ? domain : undefined,
    minConfidence: typeof minConfidence === 'string' ? Number(minConfidence) : undefined,
    limit: typeof limit === 'string' ? Number(limit) : undefined,
  });
  res.json({ count: records.length, records });
});

designIntelligenceRouter.get('/records/:id', (req, res) => {
  const found = designStore.getById(req.params.id);
  if (!found) return res.status(404).json({ error: 'Design record not found' });
  res.json(found);
});

designIntelligenceRouter.post('/records', (req, res) => {
  const record = req.body as DesignRecord;
  if (!record?.id || !record?.module || !record?.referenceWebsite?.url) {
    return res.status(400).json({ error: 'id, module, and referenceWebsite.url are required' });
  }
  const saved = designStore.upsert(record);
  res.status(201).json(saved);
});

designIntelligenceRouter.post('/extract', async (req, res) => {
  const { url, industry, screenshotUrl } = req.body || {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required' });
  }
  try {
    let extracted: DesignRecord[];
    try {
      extracted = await inspectAndExtractSite(url, { industry });
    } catch (pwErr) {
      console.warn(`[DesignIntelligence] Playwright inspection failed, falling back to HTML/CSS fetch: ${(pwErr as Error).message}`);
      extracted = await extractDesignIntelligenceFromUrl(url, { industry, screenshotUrl });
    }
    designStore.upsertMany(extracted);
    res.status(201).json({ count: extracted.length, records: extracted });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

designIntelligenceRouter.delete('/records/:id', (req, res) => {
  const deleted = designStore.delete(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'Design record not found' });
  res.json({ deleted: true });
});
