import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import {
  decodeCsvNewlines,
  encodeCsvNewlines,
  normalizeLookupText,
  parseStoryCsvMeta,
  type StoryBaseRecord,
} from '../packages/lint-core/index.js';
import { readTextUtf8, walkFiles, writeTextUtf8 } from './fs-utils.js';

const SOURCE_ENZA =
  process.env.ENZA_RESOURCES_DIR ??
  'd:\\闪耀色彩汉化工程\\enza-story-resources.7z等3项文件\\enza-story-resources';
const ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')),
  '..',
);

function normalizeZhText(raw: string): string {
  return raw
    .trim()
    .replace(/\.\.\./g, '……')
    .replace(/~/g, '～')
    .replace(/『/g, '“')
    .replace(/』/g, '”');
}

function main(): void {
  const trDir = path.join(SOURCE_ENZA, 'translations');
  if (!fs.existsSync(trDir)) {
    throw new Error(`enza-story-resources translations dir not found: ${trDir}`);
  }

  console.info(`[sync:enza] Reading local enza-story-resources from ${trDir}`);
  const zhDynamic = JSON.parse(readTextUtf8(path.join(trDir, 'zh_dynamic.json'))) as Record<
    string,
    string
  >;
  const zhAligned = JSON.parse(readTextUtf8(path.join(trDir, 'zh_aligned.json'))) as Record<
    string,
    { zh?: string }
  >;
  const titleZh = JSON.parse(readTextUtf8(path.join(trDir, 'title_zh.json'))) as Record<
    string,
    string
  >;

  // Build normalized lookup map from zh_aligned + zh_dynamic
  const sentenceMap = new Map<string, string>();
  for (const [jp, obj] of Object.entries(zhAligned)) {
    if (!obj?.zh?.trim()) continue;
    const key = normalizeLookupText(jp);
    if (key && !sentenceMap.has(key)) sentenceMap.set(key, normalizeZhText(obj.zh));
  }
  for (const [jp, zh] of Object.entries(zhDynamic)) {
    if (!zh?.trim()) continue;
    const key = normalizeLookupText(jp);
    if (key && !sentenceMap.has(key)) sentenceMap.set(key, normalizeZhText(zh));
  }

  // 1. Sync missing blank lines in data/story/ human partial files into ai/story-patches.csv (never touching human rows!)
  const patchPath = path.join(ROOT, 'ai', 'story-patches.csv');
  const existingPatches = new Map<string, { info: string; id: string; text: string; trans: string }>();

  if (fs.existsSync(patchPath)) {
    const parsed = Papa.parse<Record<string, string>>(readTextUtf8(patchPath), {
      header: true,
      skipEmptyLines: true,
    });
    for (const row of parsed.data) {
      const info = (row.info ?? '').trim();
      const id = (row.id ?? '').trim();
      const text = row.text ?? '';
      const trans = (row.trans ?? '').trim();
      if (!info || !text || !trans) continue;
      const key = `${info}\0${id}\0${normalizeLookupText(decodeCsvNewlines(text, false))}`;
      if (!existingPatches.has(key)) {
        existingPatches.set(key, { info, id, text, trans });
      }
    }
  }

  let newlyPatchedStories = 0;
  let newlyPatchedRows = 0;

  for (const file of walkFiles(path.join(ROOT, 'data', 'story'))) {
    if (!file.toLowerCase().endsWith('.csv')) continue;
    const meta = parseStoryCsvMeta(readTextUtf8(file));
    if (!meta.infoPath || meta.coveragePct >= 100) continue;

    let storyHit = 0;
    for (const row of meta.rows) {
      if (row.id === 'info' || row.id === '译者' || row.id === 'translator') continue;
      if (row.trans.trim()) continue;
      const normText = normalizeLookupText(decodeCsvNewlines(row.text, false));
      if (!normText) continue;
      const zh = sentenceMap.get(normText);
      if (!zh) continue;
      const key = `${meta.infoPath}\0${row.id}\0${normText}`;
      if (!existingPatches.has(key)) {
        existingPatches.set(key, {
          info: meta.infoPath,
          id: row.id,
          text: encodeCsvNewlines(decodeCsvNewlines(row.text, false)),
          trans: encodeCsvNewlines(zh),
        });
        storyHit += 1;
        newlyPatchedRows += 1;
      }
    }
    if (storyHit > 0) newlyPatchedStories += 1;
  }

  const sortedPatches = Array.from(existingPatches.values()).sort((a, b) =>
    `${a.info}:${a.id}`.localeCompare(`${b.info}:${b.id}`),
  );
  writeTextUtf8(
    patchPath,
    Papa.unparse(sortedPatches, { columns: ['info', 'id', 'text', 'trans'], newline: '\n' }) + '\n',
  );

  // 2. Sync title_zh.json into ai/title.csv (deduplicating against data/title.csv and existing ai/title.csv)
  const existingTitles = new Set<string>();
  const dataTitlePath = path.join(ROOT, 'data', 'title.csv');
  if (fs.existsSync(dataTitlePath)) {
    const p = Papa.parse<Record<string, string>>(readTextUtf8(dataTitlePath), {
      header: true,
      skipEmptyLines: true,
    });
    for (const r of p.data) {
      if (r.text?.trim() && r.trans?.trim()) existingTitles.add(r.text.trim());
    }
  }

  const aiTitlePath = path.join(ROOT, 'ai', 'title.csv');
  const aiTitleRows: Array<{ text: string; trans: string; type: string }> = [];
  if (fs.existsSync(aiTitlePath)) {
    const p = Papa.parse<Record<string, string>>(readTextUtf8(aiTitlePath), {
      header: true,
      skipEmptyLines: true,
    });
    for (const r of p.data) {
      const t = (r.text ?? '').trim();
      const tr = (r.trans ?? '').trim();
      if (!t || !tr || existingTitles.has(t)) continue;
      existingTitles.add(t);
      aiTitleRows.push({ text: t, trans: tr, type: (r.type ?? '').trim() });
    }
  }

  let addedTitles = 0;
  for (const [jp, zh] of Object.entries(titleZh)) {
    const t = jp.trim();
    const tr = normalizeZhText(zh);
    if (!t || !tr || existingTitles.has(t)) continue;
    existingTitles.add(t);
    aiTitleRows.push({ text: t, trans: tr, type: '' });
    addedTitles += 1;
  }

  writeTextUtf8(
    aiTitlePath,
    Papa.unparse(aiTitleRows, { columns: ['text', 'trans', 'type'], newline: '\n' }) + '\n',
  );

  // 3. Enrich meta/story-base-catalog.json titleZh using title_zh.json
  const baseCatalogPath = path.join(ROOT, 'meta', 'story-base-catalog.json');
  const baseDoc = JSON.parse(readTextUtf8(baseCatalogPath)) as {
    version: number;
    generatedAt: string;
    stories: StoryBaseRecord[];
  };
  let enrichedBaseTitles = 0;
  for (const s of baseDoc.stories) {
    if (!s.titleZh && titleZh[s.title]) {
      s.titleZh = normalizeZhText(titleZh[s.title]);
      enrichedBaseTitles += 1;
    }
  }
  baseDoc.generatedAt = new Date().toISOString();
  writeTextUtf8(baseCatalogPath, JSON.stringify(baseDoc, null, 2) + '\n');

  console.info(
    `[sync:enza] Done: patchedStories=+${newlyPatchedStories} (+${newlyPatchedRows} rows, total patches=${sortedPatches.length}), ` +
      `aiTitles=+${addedTitles} (total=${aiTitleRows.length}), catalogTitleZh=+${enrichedBaseTitles}`,
  );
}

main();
