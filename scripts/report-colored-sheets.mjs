#!/usr/bin/env node
/**
 * Reports colored preview coverage across coloring sheets and updates
 * `assets/colored-sheets/PROGRESS.md`. Already-colored source sheets
 * (bundled colored SVGs and Pokemon sheets) count as covered.
 *
 * Usage:
 *   pnpm run report:colored
 *   node scripts/report-colored-sheets.mjs --bundled
 *   node scripts/report-colored-sheets.mjs --category=animals --missing
 *   node scripts/report-colored-sheets.mjs --json
 */
import { buildColoredCoverageReport } from './generate-sheet-thumbs.mjs';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const showMissing = args.includes('--missing');
const bundledOnly = args.includes('--bundled');
const catArg = args.find((a) => a.startsWith('--category='));
const filterCategory = catArg ? catArg.slice('--category='.length).trim().toLowerCase() : null;

const report = await buildColoredCoverageReport({
  writeMarkdown: !bundledOnly,
  includeExternal: !bundledOnly,
});

const filteredCategories = filterCategory
  ? report.categories.filter((c) => c.category.toLowerCase() === filterCategory)
  : report.categories;

if (asJson) {
  console.log(
    JSON.stringify(
      {
        scope: bundledOnly ? 'bundled' : 'all',
        total: report.total,
        covered: report.covered,
        manual: report.manual,
        sourceColored: report.sourceColored,
        accepted: report.accepted,
        missing: report.missing,
        pct: report.pct,
        bundled: report.bundled,
        unmatchedFiles: report.unmatchedFiles,
        categories: filteredCategories.map((c) => ({
          category: c.category,
          covered: c.covered,
          manual: c.manual,
          sourceColored: c.sourceColored,
          accepted: c.accepted,
          total: c.total,
          missingCount: c.missing.length,
          ...(showMissing
            ? { missing: c.missing.map((e) => ({ id: e.id, title: e.title, origin: e.origin })) }
            : {}),
        })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(
  `Colored previews (${bundledOnly ? 'bundled' : 'all sheets'}): ${report.covered} / ${report.total} (${report.pct.toFixed(1)}%) | ${report.manual} hand-colored + ${report.sourceColored} source-colored + ${report.accepted} accepted | ${report.missing} missing`,
);
if (!bundledOnly) {
  console.log(
    `Bundled only: ${report.bundled.covered} / ${report.bundled.total} (${report.bundled.pct.toFixed(1)}%) | ${report.bundled.manual} hand-colored + ${report.bundled.sourceColored} source-colored + ${report.bundled.accepted} accepted | ${report.bundled.missing} missing`,
  );
}
console.log('');

for (const cat of filteredCategories) {
  const pct = cat.total > 0 ? ((cat.covered / cat.total) * 100).toFixed(1) : '0.0';
  const filledBars = Math.round((cat.covered / Math.max(1, cat.total)) * 16);
  const bar = '#'.repeat(filledBars) + '.'.repeat(16 - filledBars);
  console.log(
    `  ${cat.category.padEnd(11)} [${bar}] ${String(cat.covered).padStart(4)} / ${String(cat.total).padStart(4)} (${pct.padStart(5)}%)  ${String(cat.missing.length).padStart(3)} missing (${cat.manual} hand, ${cat.sourceColored} source, ${cat.accepted} accepted)`,
  );
}

if (report.unmatchedFiles.length > 0) {
  console.log('');
  console.log('Unmatched files in assets/colored-sheets/:');
  for (const file of report.unmatchedFiles) {
    console.log(`  - ${file}`);
  }
}

if (showMissing) {
  console.log('');
  console.log('Missing colored examples:');
  for (const cat of filteredCategories) {
    if (cat.missing.length === 0) continue;
    console.log(`\n[${cat.category}] (${cat.missing.length})`);
    for (const entry of cat.missing) {
      console.log(`  ${entry.id}  (${entry.title}) [${entry.origin}]`);
    }
  }
}

if (!bundledOnly) {
  console.log(`\nUpdated checklist: ${report.reportPath}`);
}
