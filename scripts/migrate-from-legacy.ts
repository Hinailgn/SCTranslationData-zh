import fs from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import {
  buildCanonicalStoryRelPath,
  exportRawJsonToBlankCsv,
  extractCategoryAndId,
  findCharacterByAnyName,
  findCharacterByGameCode,
  isPureAiTranslator,
  isStoryPath,
  normalizeAiTranslatorLabel,
  normalizeArcOrCardFolder,
  normalizeStoryCsvContent,
  normalizeStoryPath,
  normalizeUnitId,
  parseStoryCsvMeta,
  type OwnershipEntry,
  type OwnershipLedger,
  type RawStoryJsonItem,
  type StoryBaseRecord,
  type StorySubCategory,
} from '../packages/lint-core/index.js';
import { copyTree, readTextUtf8, toPosixPath, walkFiles, writeTextUtf8 } from './fs-utils.js';

const SOURCE_WORKSPACE = process.env.SCZH_SOURCE_DIR ?? 'd:\\闪耀色彩汉化工程';
const TARGET_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

const TYPE_LABEL_BY_CAT: Record<string, string> = {
  produce_events: '角色剧情',
  game_event_communications: '活动剧情',
  special_communications: '特别剧情',
  character_special_communications: '特别剧情',
  produce_communications: '培育剧情',
  produce_communications_promises: '约定剧情',
  produce_communication_promise_results: '约定结果',
  produce_communication_auditions: '试镜剧情',
  produce_communication_cheers: '应援剧情',
  produce_communication_judges: '审查剧情',
  produce_communication_televisions: '电视剧情',
  mypage_communications: '主页剧情',
  business_unit_communication: '营业剧情',
  poker_produce_events: '283舞台剧情',
};

interface EnzaCatalogStory {
  cat: string;
  id: string;
  title?: string;
  titleZh?: string;
  folder?: string;
  type?: string;
  unit?: string;
  chapter?: string;
  part?: string;
  lines?: number;
  charNames?: string[];
  unitChar?: string;
  timelineOrder?: number;
  timelineDate?: string;
  timelineTitle?: string;
}

interface ManifestCsvRow {
  分组?: string;
  发布时间?: string;
  类型?: string;
  角色名?: string;
  '卡名/活动名'?: string;
  剧情标题?: string;
  剧情ID?: string;
  有无翻译?: string;
  译者?: string;
  'AI 翻译'?: string;
}

function inferCharacterFromStoryId(cat: string, storyId: string) {
  // ShinyColors story ID conventions:
  // produce_events: 1XXYYYZZ (main arc) / 2XXYYYZZ (P-card) / 3XXYYYZZ (S-card), where XX is 01..28 or 91
  // produce_communications*: X0XX... where digits [1..4] or [2..4] encode char id
  if (cat === 'produce_events' && /^\d{9}$/.test(storyId)) {
    const code = storyId.slice(1, 3);
    const ch = findCharacterByGameCode(code);
    if (ch) return ch;
    const collabCode = storyId.slice(1, 4);
    const collab = findCharacterByGameCode(collabCode);
    if (collab) return collab;
  }
  if (
    cat.startsWith('produce_communication') &&
    /^\d{11,12}$/.test(storyId)
  ) {
    const code = storyId.slice(2, 4);
    const ch = findCharacterByGameCode(code);
    if (ch) return ch;
  }
  return null;
}

function classifySubCategory(cat: string, storyId: string, cardOrEventName: string): StorySubCategory {
  if (cat === 'game_event_communications') return 'event';
  if (cat === 'special_communications' || cat === 'character_special_communications') return 'special';
  if (cat === 'business_unit_communication' || cat === 'mypage_communications') return 'daily_misc';

  if (cat === 'produce_events') {
    if (storyId.startsWith('2') && cardOrEventName.startsWith('【')) return 'p_card';
    if (storyId.startsWith('3') && cardOrEventName.startsWith('【')) return 's_card';
    if (
      /W\.?I\.?N\.?G|G\.?R\.?A\.?D|Landing|S\.?T\.?E\.?P|感謝祭|Say\s*Halo/i.test(cardOrEventName) ||
      storyId.startsWith('1')
    ) {
      return 'produce_arc';
    }
    if (storyId.startsWith('2')) return 'p_card';
    if (storyId.startsWith('3')) return 's_card';
    return 'produce_arc';
  }

  if (
    cat === 'produce_communication_auditions' ||
    cat === 'produce_communication_cheers' ||
    cat === 'produce_communication_judges' ||
    cat === 'produce_communication_televisions'
  ) {
    return 'produce_arc';
  }

  return 'daily_misc';
}

function mergeKeyValueCsvs(filesInPriorityOrder: string[], keyCol: string, valCol: string): string | null {
  const seen = new Map<string, Record<string, string>>();
  let fields: string[] | null = null;
  for (const fp of filesInPriorityOrder) {
    if (!fs.existsSync(fp)) continue;
    const parsed = Papa.parse<Record<string, string>>(readTextUtf8(fp), {
      header: true,
      skipEmptyLines: true,
    });
    if (!fields && parsed.meta.fields?.length) fields = parsed.meta.fields;
    for (const row of parsed.data) {
      const k = (row[keyCol] ?? '').trim();
      if (!k) continue;
      if (valCol && !(row[valCol] ?? '').trim()) continue;
      if (!seen.has(k)) seen.set(k, row);
    }
  }
  if (!fields || seen.size === 0) return null;
  return Papa.unparse(Array.from(seen.values()), { columns: fields, newline: '\n' }) + '\n';
}

function main(): void {
  const t0 = Date.now();
  const upstreamDir = path.join(SOURCE_WORKSPACE, 'data', 'upstream');
  const localDir = path.join(SOURCE_WORKSPACE, 'data', 'local');
  const aiDir = path.join(SOURCE_WORKSPACE, 'data', 'ai');
  const enzaDir = path.join(SOURCE_WORKSPACE, 'enza-story-resources.7z等3项文件', 'enza-story-resources');
  const manifestCsvPath = path.join(SOURCE_WORKSPACE, 'translations', 'EXPORT', '剧情总清单.csv');

  console.info(`[migrate] Source workspace: ${SOURCE_WORKSPACE}`);
  console.info(`[migrate] Target repo root: ${TARGET_ROOT}`);

  const targetDataDir = path.join(TARGET_ROOT, 'data');
  const targetAiDir = path.join(TARGET_ROOT, 'ai');
  const targetTplDir = path.join(TARGET_ROOT, 'templates');
  const targetMetaDir = path.join(TARGET_ROOT, 'meta');

  fs.rmSync(targetDataDir, { recursive: true, force: true });
  fs.rmSync(targetAiDir, { recursive: true, force: true });
  fs.rmSync(targetTplDir, { recursive: true, force: true });
  fs.mkdirSync(targetDataDir, { recursive: true });
  fs.mkdirSync(targetAiDir, { recursive: true });
  fs.mkdirSync(targetTplDir, { recursive: true });
  fs.mkdirSync(targetMetaDir, { recursive: true });

  // 1. Copy & merge non-story static tables and media (local image/etc overrides upstream; upstream > local for text tables)
  console.info('[migrate] Step 1/5: Migrating non-story tables, fonts, images, and AI dictionaries...');
  for (const sub of ['etc', 'font', 'picture', 'type-text']) {
    copyTree(path.join(upstreamDir, sub), path.join(targetDataDir, sub));
  }
  copyTree(path.join(upstreamDir, 'image'), path.join(targetDataDir, 'image'));
  copyTree(path.join(localDir, 'image'), path.join(targetDataDir, 'image'));

  // Merge etc/image.csv with local priority
  const mergedImageCsv = mergeKeyValueCsvs(
    [path.join(localDir, 'etc', 'image.csv'), path.join(upstreamDir, 'etc', 'image.csv')],
    'name',
    'version',
  );
  if (mergedImageCsv) {
    writeTextUtf8(path.join(targetDataDir, 'etc', 'image.csv'), mergedImageCsv);
  }

  const topLevelSpecs: Array<{ file: string; key: string; val: string }> = [
    { file: 'phrase.csv', key: 'id', val: 'trans' },
    { file: 'common.csv', key: 'text', val: 'trans' },
    { file: 'comm-story.csv', key: 'text', val: 'trans' },
    { file: 'name.csv', key: 'name', val: 'trans' },
    { file: 'profile.csv', key: 'id', val: '' },
    { file: 'skill.csv', key: 'text', val: 'trans' },
    { file: 'title.csv', key: 'text', val: 'trans' },
    { file: 'type-text.csv', key: 'text', val: 'trans' },
  ];
  for (const spec of topLevelSpecs) {
    const merged = mergeKeyValueCsvs(
      [path.join(upstreamDir, spec.file), path.join(localDir, spec.file)],
      spec.key,
      spec.val,
    );
    if (merged) {
      writeTextUtf8(path.join(targetDataDir, spec.file), merged);
    }
  }

  for (const aiFile of ['common.csv', 'story-patches.csv', 'title.csv', 'type-text.csv']) {
    const src = path.join(aiDir, aiFile);
    if (fs.existsSync(src)) {
      writeTextUtf8(path.join(targetAiDir, aiFile), readTextUtf8(src));
    }
  }

  // 2. Load metadata sources (剧情总清单.csv, catalog.json, story_dates.json, story_titles.json)
  console.info('[migrate] Step 2/5: Loading catalog, timeline dates, and story manifest...');
  const manifestById = new Map<string, ManifestCsvRow>();
  if (fs.existsSync(manifestCsvPath)) {
    const parsed = Papa.parse<ManifestCsvRow>(readTextUtf8(manifestCsvPath), {
      header: true,
      skipEmptyLines: true,
    });
    for (const row of parsed.data) {
      const id = (row['剧情ID'] ?? '').trim();
      if (id && !manifestById.has(id)) {
        manifestById.set(id, row);
      }
    }
  }

  const enzaCatalogRaw = JSON.parse(readTextUtf8(path.join(enzaDir, 'catalog.json'))) as {
    stories: EnzaCatalogStory[];
  };
  const enzaByInfo = new Map<string, EnzaCatalogStory>();
  const enzaById = new Map<string, EnzaCatalogStory>();
  for (const s of enzaCatalogRaw.stories) {
    const info = `${s.cat}/${s.id}.json`;
    enzaByInfo.set(info, s);
    if (!enzaById.has(s.id)) enzaById.set(s.id, s);
  }

  const storyDatesRaw = JSON.parse(readTextUtf8(path.join(enzaDir, 'story_dates.json'))) as Record<
    string,
    { date?: string; source?: string }
  >;
  const storyTitlesRaw = JSON.parse(readTextUtf8(path.join(enzaDir, 'story_titles.json'))) as Record<
    string,
    { title?: string; folder?: string; cat?: string }
  >;

  // 3. Export ALL raw JSON story scripts to templates/story/<cat>/<storyId>.csv
  console.info('[migrate] Step 3/5: Exporting raw Japanese story templates from enza-story-resources...');
  const rawJsonRoot = path.join(enzaDir, 'voice', 'json', 'json', 'json');
  const allKnownInfoPaths = new Set<string>();
  let templatesExported = 0;

  if (fs.existsSync(rawJsonRoot)) {
    for (const catDir of fs.readdirSync(rawJsonRoot, { withFileTypes: true })) {
      if (!catDir.isDirectory()) continue;
      const cat = catDir.name;
      if (!isStoryPath(`${cat}/test.json`)) continue;
      const fullCatDir = path.join(rawJsonRoot, cat);
      for (const file of fs.readdirSync(fullCatDir)) {
        if (!file.endsWith('.json')) continue;
        const storyId = file.replace(/\.json$/i, '');
        const infoPath = normalizeStoryPath(`${cat}/${storyId}.json`);
        allKnownInfoPaths.add(infoPath);
        try {
          const items = JSON.parse(readTextUtf8(path.join(fullCatDir, file))) as RawStoryJsonItem[];
          if (!Array.isArray(items)) continue;
          const blankCsv = exportRawJsonToBlankCsv(items, infoPath, '');
          writeTextUtf8(path.join(targetTplDir, 'story', cat, `${storyId}.csv`), blankCsv);
          templatesExported += 1;
        } catch {
          // Ignore malformed non-story json
        }
      }
    }
  }
  console.info(`[migrate] Exported ${templatesExported} blank CSV templates.`);

  // 4. Scan legacy upstream & ai stories, clean disguised AI, and build canonical base catalog
  console.info('[migrate] Step 4/5: Cleaning and migrating human & AI stories...');
  interface RawStoryRecord {
    infoPath: string;
    content: string;
    translator: string;
    sourceRel: string;
    isAi: boolean;
  }

  const humanStories = new Map<string, RawStoryRecord>();
  const aiStories = new Map<string, RawStoryRecord>();
  let disguisedAiCount = 0;
  let skippedNoInfo = 0;

  const upstreamStoryRoot = path.join(upstreamDir, 'story');
  for (const file of walkFiles(upstreamStoryRoot)) {
    if (!file.toLowerCase().endsWith('.csv')) continue;
    const rawContent = readTextUtf8(file);
    const meta = parseStoryCsvMeta(rawContent);
    if (!meta.infoPath || !isStoryPath(meta.infoPath)) {
      skippedNoInfo += 1;
      continue;
    }
    allKnownInfoPaths.add(meta.infoPath);
    const rel = toPosixPath(path.relative(upstreamStoryRoot, file));

    if (isPureAiTranslator(meta.translator)) {
      const normalizedTranslator = normalizeAiTranslatorLabel(meta.translator);
      const cleaned = normalizeStoryCsvContent(rawContent, {
        infoPath: meta.infoPath,
        translator: normalizedTranslator,
      });
      if (!aiStories.has(meta.infoPath)) {
        aiStories.set(meta.infoPath, {
          infoPath: meta.infoPath,
          content: cleaned,
          translator: normalizedTranslator,
          sourceRel: rel,
          isAi: true,
        });
        disguisedAiCount += 1;
      }
    } else if (!humanStories.has(meta.infoPath)) {
      const cleaned = normalizeStoryCsvContent(rawContent, {
        infoPath: meta.infoPath,
        translator: meta.translator,
      });
      humanStories.set(meta.infoPath, {
        infoPath: meta.infoPath,
        content: cleaned,
        translator: meta.translator,
        sourceRel: rel,
        isAi: false,
      });
    }
  }

  const aiStoryRoot = path.join(aiDir, 'story');
  for (const file of walkFiles(aiStoryRoot)) {
    if (!file.toLowerCase().endsWith('.csv')) continue;
    const rawContent = readTextUtf8(file);
    const meta = parseStoryCsvMeta(rawContent);
    if (!meta.infoPath || !isStoryPath(meta.infoPath)) continue;
    allKnownInfoPaths.add(meta.infoPath);
    if (!aiStories.has(meta.infoPath)) {
      const normalizedTranslator = meta.translator
        ? normalizeAiTranslatorLabel(meta.translator)
        : 'AI(unknown)';
      const cleaned = normalizeStoryCsvContent(rawContent, {
        infoPath: meta.infoPath,
        translator: normalizedTranslator,
      });
      aiStories.set(meta.infoPath, {
        infoPath: meta.infoPath,
        content: cleaned,
        translator: normalizedTranslator,
        sourceRel: toPosixPath(path.relative(aiStoryRoot, file)),
        isAi: true,
      });
    }
  }

  // Build StoryBaseRecord for every known story across templates + human + ai
  const baseRecords: StoryBaseRecord[] = [];
  const baseByInfo = new Map<string, StoryBaseRecord>();

  for (const infoPath of Array.from(allKnownInfoPaths).sort()) {
    const { cat, storyId } = extractCategoryAndId(infoPath);
    const enza = enzaByInfo.get(infoPath) ?? enzaById.get(storyId);
    const man = manifestById.get(storyId);
    const dateKey = `${cat}/${storyId}`;
    const titleMeta = storyTitlesRaw[storyId];

    // Resolve character
    const charCandidates = [
      man?.['角色名'],
      enza?.unitChar,
      enza?.charNames?.[0],
      titleMeta?.folder?.split(/[\\/]/)[0],
    ];
    let charDef = null;
    for (const c of charCandidates) {
      charDef = findCharacterByAnyName(c);
      if (charDef) break;
    }
    if (!charDef) {
      charDef = inferCharacterFromStoryId(cat, storyId);
    }

    const unitId = charDef
      ? charDef.unitId
      : normalizeUnitId(enza?.unit);

    // Resolve card / event / arc name
    let cardOrEventName = (man?.['卡名/活动名'] ?? '').trim();
    if (!cardOrEventName || cardOrEventName === '—') {
      const folderParts = (enza?.folder || titleMeta?.folder || '').split(/[\\/]/).filter(Boolean);
      if (folderParts.length >= 2) {
        cardOrEventName = folderParts[folderParts.length - 1];
      } else if (enza?.timelineTitle) {
        cardOrEventName = enza.timelineTitle;
      } else {
        cardOrEventName = '';
      }
    }
    if (cardOrEventName && cardOrEventName !== '—') {
      if (cat === 'produce_events' || cat.startsWith('produce_communication')) {
        cardOrEventName = normalizeArcOrCardFolder(cardOrEventName, charDef?.nameJp);
      }
    } else {
      cardOrEventName = TYPE_LABEL_BY_CAT[cat] ?? cat;
    }

    // Resolve releaseDate & timelineOrder
    let releaseDate: string | null = (man?.['发布时间'] ?? '').trim();
    if (!releaseDate || releaseDate === '—') {
      releaseDate = storyDatesRaw[dateKey]?.date ?? enza?.timelineDate ?? null;
    }
    const timelineOrder = enza?.timelineOrder ?? 999999;

    const title = (enza?.title || man?.['剧情标题'] || titleMeta?.title || storyId).trim();
    const titleZh = (enza?.titleZh || '').trim();
    const part = (enza?.part || storyId.slice(-2) || '01').padStart(2, '0');
    const subCategory = classifySubCategory(cat, storyId, cardOrEventName);
    const typeLabel = (man?.['类型'] ?? TYPE_LABEL_BY_CAT[cat] ?? cat).trim();

    // Build stable chapter grouping key so all episodes of one card/event/arc stay together
    const chapterKey =
      cat === 'game_event_communications'
        ? `event:${cardOrEventName}`
        : cat === 'produce_events'
          ? `pe:${charDef?.id ?? 'other'}:${cardOrEventName}`
          : cat === 'special_communications' || cat === 'character_special_communications'
            ? `sp:${cardOrEventName}`
            : `${cat}:${charDef?.id ?? 'other'}:${cardOrEventName}`;

    const suggestedPath = buildCanonicalStoryRelPath({
      cat,
      storyId,
      charNameJp: charDef?.nameJp ?? null,
      cardOrEventName,
      episodeTitle: title,
      part,
    });

    const record: StoryBaseRecord = {
      infoPath,
      storyId,
      cat,
      unitId,
      charId: charDef?.id ?? null,
      charNameJp: charDef?.nameJp ?? null,
      charNameZh: charDef?.nameZh ?? null,
      subCategory,
      typeLabel,
      chapterKey,
      cardOrEventName,
      title,
      titleZh,
      part,
      releaseDate,
      timelineOrder,
      totalLines: enza?.lines ?? 0,
      suggestedPath,
    };

    baseRecords.push(record);
    baseByInfo.set(infoPath, record);
  }

  // Write human stories to canonical paths & AI stories to ai/story/<cat>/<storyId>.csv
  const ownershipEntries: Record<string, OwnershipEntry> = {};
  const nowIso = new Date().toISOString();
  const usedPaths = new Set<string>();
  let writtenHuman = 0;
  let writtenAi = 0;

  for (const [infoPath, rec] of humanStories) {
    const base = baseByInfo.get(infoPath)!;
    let relPath = base.suggestedPath;
    if (usedPaths.has(relPath)) {
      const extIdx = relPath.lastIndexOf('.csv');
      relPath = `${relPath.slice(0, extIdx)}_${base.cat}.csv`;
    }
    usedPaths.add(relPath);
    writeTextUtf8(path.join(TARGET_ROOT, relPath), rec.content);
    writtenHuman += 1;

    ownershipEntries[infoPath] = {
      infoPath,
      storyId: base.storyId,
      filePath: relPath,
      source: 'legacy',
      translator: rec.translator || '上游未署名',
      ownerGithubId: null,
      ownerGithubLogin: null,
      updatedAt: nowIso,
    };
  }

  for (const [infoPath, rec] of aiStories) {
    const { cat, storyId } = extractCategoryAndId(infoPath);
    const aiRel = `ai/story/${cat}/${storyId}.csv`;
    writeTextUtf8(path.join(TARGET_ROOT, aiRel), rec.content);
    writtenAi += 1;

    if (!ownershipEntries[infoPath]) {
      ownershipEntries[infoPath] = {
        infoPath,
        storyId,
        filePath: aiRel,
        source: 'ai',
        translator: rec.translator,
        ownerGithubId: null,
        ownerGithubLogin: null,
        updatedAt: nowIso,
      };
    }
  }

  // 5. Write meta/story-base-catalog.json and meta/ownership.json
  console.info('[migrate] Step 5/5: Writing meta/story-base-catalog.json and meta/ownership.json...');
  writeTextUtf8(
    path.join(targetMetaDir, 'story-base-catalog.json'),
    JSON.stringify({ version: 1, generatedAt: nowIso, stories: baseRecords }, null, 2) + '\n',
  );

  const ledger: OwnershipLedger = {
    version: 1,
    updatedAt: nowIso,
    entries: ownershipEntries,
  };
  writeTextUtf8(path.join(targetMetaDir, 'ownership.json'), JSON.stringify(ledger, null, 2) + '\n');

  console.info(
    `[migrate] Done in ${((Date.now() - t0) / 1000).toFixed(1)}s: ` +
      `base=${baseRecords.length}, human=${writtenHuman}, ai=${writtenAi} (incl. ${disguisedAiCount} cleaned legacy AI), ` +
      `templates=${templatesExported}, skippedNoInfo=${skippedNoInfo}`,
  );
}

main();
