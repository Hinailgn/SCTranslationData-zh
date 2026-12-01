import path from 'node:path';
import { lintStoryCsvContent } from '../packages/lint-core/index.js';
import { readTextUtf8, toPosixPath, walkFiles } from './fs-utils.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

function lintDir(dir: string, requireTranslator: boolean): { files: number; errors: number; warnings: number } {
  let files = 0;
  let errors = 0;
  let warnings = 0;
  for (const file of walkFiles(dir)) {
    if (!file.toLowerCase().endsWith('.csv')) continue;
    files += 1;
    const rel = toPosixPath(path.relative(ROOT, file));
    const issues = lintStoryCsvContent(readTextUtf8(file), rel, { requireTranslator });
    for (const issue of issues) {
      if (issue.severity === 'error') {
        errors += 1;
        if (errors <= 25) {
          console.error(`  [ERROR] ${issue.file}:${issue.line} (${issue.rule}) ${issue.message}`);
        }
      } else {
        warnings += 1;
      }
    }
  }
  return { files, errors, warnings };
}

function main(): void {
  const human = lintDir(path.join(ROOT, 'data', 'story'), false);
  const ai = lintDir(path.join(ROOT, 'ai', 'story'), true);
  console.info(`[lint] data/story: ${human.files} files, ${human.errors} errors, ${human.warnings} warnings`);
  console.info(`[lint] ai/story:   ${ai.files} files, ${ai.errors} errors, ${ai.warnings} warnings`);
  if (human.errors > 0 || ai.errors > 0) {
    process.exit(1);
  }
}

main();
