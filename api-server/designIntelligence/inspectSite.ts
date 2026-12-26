import { inspectAndExtractSite } from './playwrightInspector';
import { designStore } from './store';

async function main() {
  const url = process.argv[2];
  const industry = process.argv[3];

  if (!url) {
    console.error('Usage: npx tsx designIntelligence/inspectSite.ts <url> [industry]');
    process.exit(1);
  }

  console.log(`[DesignInspector] Inspecting ${url}...`);
  const records = await inspectAndExtractSite(url, { industry });
  designStore.upsertMany(records);

  console.log(`\n[DesignInspector] Extracted and stored ${records.length} records (total in library: ${designStore.count()}):`);
  console.log('================================================================================');
  for (const r of records) {
    console.log(`\n[${r.module}] (${r.category}) | id=${r.id} | confidence=${r.confidence.toFixed(2)}`);
    console.log(`  site:        ${r.referenceWebsite.url} (${r.referenceWebsite.title || 'no title'})`);
    console.log(`  tags:        ${r.tags.join(', ')}`);
    if (r.screenshots?.length) {
      console.log(`  screenshots: ${r.screenshots.map((s) => `${s.viewport}: ${s.urlOrPath}`).join(' | ')}`);
    }
    if (r.relations?.length) {
      console.log(`  relations:   ${r.relations.map((rel) => `${rel.type}->${rel.targetId}`).join(', ')}`);
    }
    console.log('  metadata:');
    console.log(
      JSON.stringify(r.metadata, null, 2)
        .split('\n')
        .map((line) => `    ${line}`)
        .join('\n')
    );
  }
  console.log('\n================================================================================');
  const recipe = records.find((r) => r.module === 'design_recipes');
  const qr = (recipe?.metadata as { qualityReport?: { canonicalSections: number; unclassifiedSections: number; zeroSizedFiltered: number; nestedFiltered: number; scores: Record<string, number>; warnings: string[] } })?.qualityReport;
  if (qr) {
    console.log('\nDesign Intelligence Quality Report');
    console.log(`  Canonical sections:      ${qr.canonicalSections}`);
    console.log(`  Unclassified sections:   ${qr.unclassifiedSections}`);
    console.log(`  Zero-sized filtered:     ${qr.zeroSizedFiltered}`);
    console.log(`  Nested/dup filtered:     ${qr.nestedFiltered}`);
    for (const [k, v] of Object.entries(qr.scores)) {
      console.log(`  ${k}: ${v}%`);
    }
    if (qr.warnings.length) {
      console.log('  Warnings:');
      for (const w of qr.warnings) console.log(`    - ${w}`);
    }
  }
}

main().catch((err) => {
  console.error('[DesignInspector] Failed:', (err as Error).message);
  process.exit(1);
});
