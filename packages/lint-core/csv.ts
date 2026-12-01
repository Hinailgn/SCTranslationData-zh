import Papa from 'papaparse';
import {
  decodeCsvNewlines,
  encodeCsvNewlines,
  isPureAiTranslator,
  normalizeStoryPath,
  stripBom,
  trimSpaces,
} from './normalize.js';

export interface StoryCsvRow {
  id: string;
  name: string;
  text: string;
  trans: string;
}

export interface ParsedStoryMeta {
  infoPath: string | null;
  translator: string;
  isAI: boolean;
  totalDialogueLines: number;
  translatedLines: number;
  coveragePct: number;
  lineIds: string[];
  rows: StoryCsvRow[];
}

export interface RawStoryJsonItem {
  id?: string | number;
  speaker?: string;
  text?: string;
  select?: string;
}

const HAS_JAPANESE_RE = /[\u3040-\u30ff\u3400-\u9fffA-Za-z0-9]/;

export function parseStoryCsvMeta(csvText: string): ParsedStoryMeta {
  const clean = stripBom(csvText);
  const parsed = Papa.parse<Record<string, string>>(clean, {
    header: true,
    skipEmptyLines: true,
  });

  let infoPath: string | null = null;
  let translator = '';
  let totalDialogueLines = 0;
  let translatedLines = 0;
  const lineIds: string[] = [];
  const rows: StoryCsvRow[] = [];

  for (const rawRow of parsed.data) {
    const id = trimSpaces(rawRow.id);
    const name = trimSpaces(rawRow.name);
    const text = rawRow.text ?? '';
    const trans = rawRow.trans ?? '';

    rows.push({ id, name, text, trans });

    if (id === 'info') {
      if (name) infoPath = normalizeStoryPath(name);
      continue;
    }
    if (id === '译者' || id === 'translator') {
      if (name) translator = name;
      continue;
    }

    const decodedText = decodeCsvNewlines(text, false);
    if (!decodedText && !id) continue;

    if (id && id !== 'select' && !/^0+$/.test(id)) {
      lineIds.push(id);
    }

    // Count meaningful dialogue/select lines (skip pure punctuation lines like ……)
    if (HAS_JAPANESE_RE.test(decodedText)) {
      totalDialogueLines += 1;
      if (trans.trim().length > 0) {
        translatedLines += 1;
      }
    }
  }

  const coveragePct =
    totalDialogueLines === 0 ? 100 : Math.round((translatedLines / totalDialogueLines) * 100);

  return {
    infoPath,
    translator,
    isAI: isPureAiTranslator(translator),
    totalDialogueLines,
    translatedLines,
    coveragePct,
    lineIds,
    rows,
  };
}

export function exportRawJsonToBlankCsv(
  entries: readonly RawStoryJsonItem[],
  infoPath: string,
  translator = '',
): string {
  const rows: StoryCsvRow[] = [];

  for (const item of entries) {
    const text = trimSpaces(encodeCsvNewlines(item.text));
    if (text) {
      rows.push({
        id:
          item.id !== undefined && item.id !== null && String(item.id).trim() !== ''
            ? String(item.id).trim()
            : '0000000000000',
        name: trimSpaces(item.speaker),
        text,
        trans: '',
      });
    } else if (item.select) {
      const select = trimSpaces(encodeCsvNewlines(item.select));
      if (select) {
        rows.push({
          id: 'select',
          name: '',
          text: select,
          trans: '',
        });
      }
    }
  }

  rows.push({ id: 'info', name: normalizeStoryPath(infoPath), text: '', trans: '' });
  rows.push({ id: '译者', name: translator, text: '', trans: '' });

  return (
    Papa.unparse(rows, {
      columns: ['id', 'name', 'text', 'trans'],
      newline: '\n',
    }) + '\n'
  );
}

/**
 * Re-serialize a story CSV into canonical UTF-8 (no BOM) + LF format,
 * converting any literal physical newlines inside cells into `\n`,
 * and optionally injecting/overriding `info` and `译者` rows.
 */
export function normalizeStoryCsvContent(
  csvText: string,
  options: { infoPath?: string; translator?: string } = {},
): string {
  const clean = stripBom(csvText);
  const parsed = Papa.parse<Record<string, string>>(clean, {
    header: true,
    skipEmptyLines: true,
  });

  const bodyRows: StoryCsvRow[] = [];
  let detectedInfo = '';
  let detectedTranslator = '';

  for (const raw of parsed.data) {
    const id = trimSpaces(raw.id);
    const name = trimSpaces(raw.name);
    if (id === 'info') {
      if (name) detectedInfo = normalizeStoryPath(name);
      continue;
    }
    if (id === '译者' || id === 'translator') {
      if (name) detectedTranslator = name;
      continue;
    }
    bodyRows.push({
      id,
      name,
      text: encodeCsvNewlines(raw.text ?? ''),
      trans: encodeCsvNewlines(raw.trans ?? ''),
    });
  }

  const finalInfo = options.infoPath ? normalizeStoryPath(options.infoPath) : detectedInfo;
  const finalTranslator =
    options.translator !== undefined ? options.translator.trim() : detectedTranslator;

  if (finalInfo) {
    bodyRows.push({ id: 'info', name: finalInfo, text: '', trans: '' });
  }
  if (finalTranslator || options.translator !== undefined) {
    bodyRows.push({ id: '译者', name: finalTranslator, text: '', trans: '' });
  }

  return (
    Papa.unparse(bodyRows, {
      columns: ['id', 'name', 'text', 'trans'],
      newline: '\n',
    }) + '\n'
  );
}

/**
 * Checks whether `nextCsv` strictly preserves every already-translated non-empty `trans`
 * cell from `prevCsv` (used to allow safe co-translator gap filling on legacy partial stories).
 */
export function isStrictlyAdditivePatch(prevCsv: string, nextCsv: string): {
  additive: boolean;
  modifiedExistingLines: number;
  addedLines: number;
} {
  const prev = parseStoryCsvMeta(prevCsv);
  const next = parseStoryCsvMeta(nextCsv);

  const prevMap = new Map<string, string>();
  prev.rows.forEach((r, idx) => {
    if (r.id === 'info' || r.id === '译者' || r.id === 'translator') return;
    const key = `${idx}:${r.id}:${r.text}`;
    prevMap.set(key, r.trans.trim());
  });

  let modifiedExistingLines = 0;
  let addedLines = 0;

  next.rows.forEach((r, idx) => {
    if (r.id === 'info' || r.id === '译者' || r.id === 'translator') return;
    const key = `${idx}:${r.id}:${r.text}`;
    const oldTrans = prevMap.get(key) ?? '';
    const newTrans = r.trans.trim();
    if (oldTrans && newTrans !== oldTrans) {
      modifiedExistingLines += 1;
    } else if (!oldTrans && newTrans) {
      addedLines += 1;
    }
  });

  // Also ensure no previously translated lines vanished
  if (prev.translatedLines > 0 && next.translatedLines < prev.translatedLines) {
    modifiedExistingLines += prev.translatedLines - next.translatedLines;
  }

  return {
    additive: modifiedExistingLines === 0 && addedLines > 0,
    modifiedExistingLines,
    addedLines,
  };
}
