'use strict';

const INTEROLOG_DBS = Object.freeze([
  'hpidb',
  'mint',
  'intact',
  'dip',
  'biogrid',
  'string',
  'arabihpi',
]);

const INTEROLOG_DB_SET = new Set(INTEROLOG_DBS);

const DOMAIN_DBS = Object.freeze(['3did', 'iddi', 'domine']);

const DOMAIN_DB_SET = new Set(DOMAIN_DBS);

const SPECIES_ALIAS_MAP = Object.freeze({
  aestivum: 'aestivum',
  aestivums: 'aestivum',
  aestivumns: 'aestivum',
  interolog_aestivum: 'aestivum',
  interolog_aestivums: 'aestivum',
  't. aestivum': 'aestivum',
  't.aestivum': 'aestivum',
  'triticum aestivum': 'aestivum',
  triticum_aestivum: 'aestivum',
  taestivum: 'aestivum',

  turgidum: 'turgidum',
  turgidums: 'turgidum',
  turgidumns: 'turgidum',
  interolog_turgidum: 'turgidum',
  interolog_turgidums: 'turgidum',
  't. turgidum': 'turgidum',
  't.turgidum': 'turgidum',
  'triticum turgidum': 'turgidum',
  triticum_turgidum: 'turgidum',
  tturgidum: 'turgidum',

  tindica: 'tindica',
  tindicas: 'tindica',
  interolog_tindica: 'tindica',
  interolog_tindicas: 'tindica',
  't. indica': 'tindica',
  't.indica': 'tindica',
  'tilletia indica': 'tindica',
  tilletia_indica: 'tindica',
});

const SPECIES_PLURAL_MAP = Object.freeze({
  aestivum: 'aestivums',
  turgidum: 'turgidums',
  tindica: 'tindicas',
});

const SPECIES_LABEL_MAP = Object.freeze({
  aestivum: 'Triticum aestivum',
  aestivums: 'Triticum aestivum',
  turgidum: 'Triticum turgidum',
  turgidums: 'Triticum turgidum',
  tindica: 'Tilletia indica',
  tindicas: 'Tilletia indica',
});

const EFFECTOR_TYPE_ALIAS_MAP = Object.freeze({
  effector: 'effector protein',
  'effector protein': 'effector protein',
  'effector proteins': 'effector protein',
  secretory: 'secretory protein',
  'secretory protein': 'secretory protein',
  'secretory proteins': 'secretory protein',
  effector_and_secretory: 'effector and secretory protein',
  'effector and secretory': 'effector and secretory protein',
  'effector and secretory protein': 'effector and secretory protein',
  'effector and secretory proteins': 'effector and secretory protein',
});

/**
 * Escape special regex characters in user-supplied search strings.
 */
function escapeRegex(value) {
  if (value == null) return '';
  const str = String(value).slice(0, 500);
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normalize species identifier to singular canonical key:
 * "aestivum" | "turgidum" | "tindica" | ""
 */
function normalizeSpecies(species) {
  if (species == null) return '';
  const cleaned = String(species)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return '';
  if (SPECIES_ALIAS_MAP[cleaned]) {
    return SPECIES_ALIAS_MAP[cleaned];
  }
  // Handle dynamic prefixes like domain_3did_aestivums or go_turgidums
  if (cleaned.endsWith('_aestivums') || cleaned.endsWith('_aestivum')) {
    return 'aestivum';
  }
  if (cleaned.endsWith('_turgidums') || cleaned.endsWith('_turgidum')) {
    return 'turgidum';
  }
  if (cleaned.endsWith('_tindicas') || cleaned.endsWith('_tindica')) {
    return 'tindica';
  }
  return '';
}

/**
 * Convert species input to plural suffix ("aestivums" | "turgidums" | "tindicas" | "").
 */
function toSpeciesPlural(species) {
  const canonical = normalizeSpecies(species);
  return SPECIES_PLURAL_MAP[canonical] || '';
}

/**
 * Scientific display label for a species.
 */
function speciesLabel(species) {
  const canonical = normalizeSpecies(species);
  return SPECIES_LABEL_MAP[canonical] || '';
}

/**
 * Resolve effector query parameters (legacy `species` overloaded as effector type + optional `vtype`).
 * Returns `{ validSpecies: boolean, effectorType: string | null }`.
 */
function resolveEffectorFilter(rawSpecies, rawVtype) {
  const spTrimmed = rawSpecies == null ? '' : String(rawSpecies).toLowerCase().trim().replace(/\s+/g, ' ');
  const vtTrimmed = rawVtype == null ? '' : String(rawVtype).toLowerCase().trim().replace(/\s+/g, ' ');

  // Explicit non-tindica wheat species on /effector returns empty gracefully
  const normalizedSp = normalizeSpecies(spTrimmed);
  if (normalizedSp === 'aestivum' || normalizedSp === 'turgidum') {
    return { validSpecies: false, effectorType: null };
  }

  if (vtTrimmed && vtTrimmed !== 'all') {
    const mappedVt = EFFECTOR_TYPE_ALIAS_MAP[vtTrimmed];
    return { validSpecies: true, effectorType: mappedVt || vtTrimmed };
  }

  if (!spTrimmed || spTrimmed === 'all' || normalizedSp === 'tindica') {
    return { validSpecies: true, effectorType: null };
  }

  if (EFFECTOR_TYPE_ALIAS_MAP[spTrimmed]) {
    return { validSpecies: true, effectorType: EFFECTOR_TYPE_ALIAS_MAP[spTrimmed] };
  }

  return { validSpecies: false, effectorType: null };
}

const ISOFORM_SUFFIX_RE = /^([A-Za-z0-9_-]*[A-Za-z][A-Za-z0-9_-]*?)(?:(?:\.cds\.?\d+|\.\d+))+$/i;

/**
 * Trim whitespace and strip trailing transcript/CDS isoform suffixes
 * (.1, .2, .cds1, .CDS1, .CDS.1) while preserving bare locus/protein IDs.
 */
function normalizeGeneId(id) {
  if (id == null) return '';
  const trimmed = String(id).trim();
  if (!trimmed) return '';
  const match = ISOFORM_SUFFIX_RE.exec(trimmed);
  return match ? match[1] : trimmed;
}

/**
 * Tokenize string or array of strings on whitespace, commas, or semicolons.
 */
function tokenizeGeneInput(input) {
  if (input == null) return [];
  const rawItems = Array.isArray(input) ? input : [input];
  const tokens = [];
  for (const item of rawItems) {
    if (item == null) continue;
    const parts = String(item).split(/[\s,;]+/);
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed) {
        tokens.push(trimmed);
      }
    }
  }
  return tokens;
}

/**
 * Parse gene list into deduplicated, normalized bare locus/protein IDs.
 */
function parseGeneList(input) {
  const tokens = tokenizeGeneInput(input);
  const seen = new Set();
  const result = [];
  for (const token of tokens) {
    const norm = normalizeGeneId(token);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      result.push(norm);
    }
  }
  return result;
}

/**
 * Build candidate ID list for MongoDB `$in` queries containing BOTH normalized bare IDs
 * and exact raw IDs (so `.1` queries match bare DB rows AND exact isoform rows if any exist).
 */
function expandGeneCandidates(input) {
  const tokens = tokenizeGeneInput(input);
  const seen = new Set();
  const candidates = [];
  for (const raw of tokens) {
    const norm = normalizeGeneId(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      candidates.push(norm);
    }
    if (raw && !seen.has(raw)) {
      seen.add(raw);
      candidates.push(raw);
    }
  }
  return candidates;
}

/**
 * Parse 0-based page and size parameters cleanly (fixes legacy off-by-one bug).
 */
function parsePagination(source = {}, { defaultSize = 25, maxSize = 5000 } = {}) {
  const rawPage = source.page;
  const rawSize = source.size ?? source.limit;

  let page = 0;
  if (rawPage !== undefined && rawPage !== null && rawPage !== '') {
    const parsedPage = Number.parseInt(String(rawPage), 10);
    if (Number.isFinite(parsedPage) && parsedPage >= 0) {
      page = parsedPage;
    }
  }

  let limit = defaultSize;
  if (rawSize !== undefined && rawSize !== null && rawSize !== '') {
    const parsedSize = Number.parseInt(String(rawSize), 10);
    if (Number.isFinite(parsedSize) && parsedSize > 0) {
      limit = Math.min(parsedSize, maxSize);
    }
  }

  const skip = page * limit;
  return { page, size: limit, limit, skip };
}

/**
 * Parse interaction or domain database selection list.
 */
function parseDbList(input, allowedList, defaultList = []) {
  const allowedSet = new Set(allowedList);
  if (input === undefined || input === null || input === '') {
    return [...defaultList];
  }
  if (Array.isArray(input) && input.length === 0) {
    return [];
  }
  const rawTokens = Array.isArray(input) ? input : [input];
  const parsed = [];
  const seen = new Set();

  for (const item of rawTokens) {
    if (item == null) continue;
    const parts = String(item).split(/[\s,;]+/);
    for (let part of parts) {
      part = part.toLowerCase().trim();
      if (!part) continue;
      if (part === 'all') {
        return [...allowedList];
      }
      // Strip trailing 's' if collection plural was passed (e.g. "hpidbs" -> "hpidb")
      if (!allowedSet.has(part) && part.endsWith('s') && allowedSet.has(part.slice(0, -1))) {
        part = part.slice(0, -1);
      }
      if (part.startsWith('domain_')) {
        const sub = part.split('_')[1];
        if (sub && allowedSet.has(sub)) {
          part = sub;
        }
      }
      if (allowedSet.has(part) && !seen.has(part)) {
        seen.add(part);
        parsed.push(part);
      }
    }
  }

  return parsed;
}

function parseInterologDbs(input, defaultList = ['hpidb']) {
  return parseDbList(input, INTEROLOG_DBS, defaultList);
}

function parseDomainDbs(input, defaultList = ['3did']) {
  return parseDbList(input, DOMAIN_DBS, defaultList);
}

/**
 * Normalize a domain interaction row so BOTH canonical (`Domain*`, `Score`)
 * and legacy typo (`Domian*`, `score`) field names are populated.
 */
function normalizeDomainRow(row) {
  if (!row || typeof row !== 'object') return row;
  const domainAName = row.DomainA_name ?? row.DomianA_name ?? '';
  const domainAInterpro = row.DomainA_interpro ?? row.DomianA_interpro ?? '';
  const domainBName = row.DomainB_name ?? row.DomianB_name ?? '';
  const domainBInterpro = row.DomainB_interpro ?? row.DomianB_interpro ?? '';
  const rawScore = row.Score !== undefined ? row.Score : row.score;
  const resolvedScore = rawScore !== undefined ? rawScore : null;

  return {
    ...row,
    DomainA_name: domainAName,
    DomianA_name: domainAName,
    DomainA_interpro: domainAInterpro,
    DomianA_interpro: domainAInterpro,
    DomainB_name: domainBName,
    DomianB_name: domainBName,
    DomainB_interpro: domainBInterpro,
    DomianB_interpro: domainBInterpro,
    Score: resolvedScore,
    score: resolvedScore,
  };
}

/**
 * Split array into slices of `chunkSize`.
 */
function chunkArray(items, chunkSize = 2500) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const size = Math.max(1, Number(chunkSize) || 2500);
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Execute async worker across items with bounded concurrency, preserving order.
 */
async function runWithConcurrency(items, concurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runner() {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = [];
  for (let i = 0; i < limit; i += 1) {
    workers.push(runner());
  }
  await Promise.all(workers);
  return results;
}

/**
 * Expand `sseqid` keys for MongoDB `$in` queries on PPI collections so both string
 * and safe-integer representations match if legacy `mongoimport` stored numeric Entrez IDs as numbers.
 */
function expandSseqCandidates(sseqKeys) {
  const out = [];
  const seen = new Set();
  for (const rawKey of sseqKeys) {
    const strKey = String(rawKey);
    if (!seen.has(`s:${strKey}`)) {
      seen.add(`s:${strKey}`);
      out.push(strKey);
    }
    if (/^\d+$/.test(strKey)) {
      const numVal = Number(strKey);
      if (Number.isSafeInteger(numVal) && String(numVal) === strKey && !seen.has(`n:${numVal}`)) {
        seen.add(`n:${numVal}`);
        out.push(numVal);
      }
    }
  }
  return out;
}

module.exports = {
  INTEROLOG_DBS,
  INTEROLOG_DB_SET,
  DOMAIN_DBS,
  DOMAIN_DB_SET,
  escapeRegex,
  normalizeSpecies,
  toSpeciesPlural,
  speciesLabel,
  resolveEffectorFilter,
  normalizeGeneId,
  tokenizeGeneInput,
  parseGeneList,
  expandGeneCandidates,
  parsePagination,
  parseDbList,
  parseInterologDbs,
  parseDomainDbs,
  normalizeDomainRow,
  chunkArray,
  runWithConcurrency,
  expandSseqCandidates,
};
