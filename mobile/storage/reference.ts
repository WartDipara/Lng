import type { Catalog, ContentPack, Word } from '../../src/types.ts';

export type ReferenceKind = 'word' | 'sense';
export type ReferenceBucket = Record<ReferenceKind, string>;
export type ReferenceStats = { words: number; senses: number; packs: number };
export interface ReferenceCatalog {
  packs: Catalog['packs'];
  sources: Catalog['entities']['sources'];
}
export interface ReferenceDirectory {
  stats: ReferenceStats;
  files: string[];
  // Expansion rows occupy complete pages. A sparse list identifies baseline
  // words without a newer revision, in files already shipped for old notes.
  pages: { first: string; last: string; count: number }[];
  baseline: [key: string, file: number, row: number][];
}
export interface ReferenceEntry { word: Word; file: string }
export interface ReferenceReader {
  catalog(): Promise<ReferenceCatalog>;
  stats(): Promise<ReferenceStats>;
  entry(kind: ReferenceKind, id: string, revision?: number): Promise<ReferenceEntry | null>;
  word(id: string, revision?: number): Promise<Word | null>;
  sense(id: string, revision?: number): Promise<Word | null>;
  search(query: string, limit?: number, offset?: number): Promise<Word[]>;
}

export function referenceKey(value: string) {
  return value.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-').replace(/\s+/g, ' ');
}

function lowerBound(length: number, before: (i: number) => boolean) {
  let lo = 0, hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (before(mid)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Store only 32 bits of the original 96-bit hash and a page number. The first
// byte selects an asset, leaving six hex digits and a three-digit page number.
// These are hints, never identity. Check each candidate against the full ID.
export const referenceWidth = 9;
export function referenceCandidates(index: string, key: string): number[] {
  if (index.length % referenceWidth || key.length !== 6) throw new Error('Invalid reference lookup index.');
  const first = lowerBound(index.length / referenceWidth, i => index.slice(i * referenceWidth, i * referenceWidth + 6) < key);
  const pages: number[] = [];
  for (let at = first * referenceWidth; index.startsWith(key, at); at += referenceWidth) {
    const file = parseInt(index.slice(at + 6, at + referenceWidth), 16);
    if (file !== pages[pages.length - 1]) pages.push(file);
  }
  return pages;
}

export function referenceReader(read: (asset: number) => Promise<unknown>, assets: Record<string, number>): ReferenceReader {
  // Each cache also coalesces concurrent requests. A failed read is retryable.
  function loader<T>(capacity: number) {
    const cache = new Map<string, Promise<T>>();
    return function load(file: string) {
      if (!Object.prototype.hasOwnProperty.call(assets, file)) throw new Error('Missing offline reference file: ' + file);
      let promise = cache.get(file);
      if (!promise) {
        promise = read(assets[file]) as Promise<T>;
        cache.set(file, promise);
        if (cache.size > capacity) cache.delete(cache.keys().next().value!);
        promise.catch(() => { if (cache.get(file) === promise) cache.delete(file); });
      }
      return promise;
    };
  }
  const catalog = loader<ReferenceCatalog>(1);
  const directory = loader<ReferenceDirectory>(1);
  const buckets = loader<ReferenceBucket>(3);
  const pages = loader<ContentPack>(2);
  const index = () => directory('ref-directory.pack');
  async function vocabulary(file: string) {
    const words = (await pages(file)).vocabulary;
    if (!words) throw new Error('Reference page has no entries.');
    return words;
  }

  async function entry(kind: ReferenceKind, id: string, revision?: number) {
    const key = /^(word|sense):([0-9a-f]{2})([0-9a-f]{6})[0-9a-f]{16}$/.exec(id);
    if (!key || kind !== key[1]) return null;
    const bucket = await buckets('ref-ids-' + key[2] + '.pack');
    const matches = referenceCandidates(bucket[kind], key[3]);
    if (!matches.length) return null;
    const { files } = await index();
    // Expansion files sort before baseline files, so the first exact match
    // is the current revision unless the caller pinned an older revision.
    for (const n of matches) {
      const file = files[n];
      const word = (await vocabulary(file)).find(w => (revision === undefined || revision === w.revision) &&
        (kind === 'word' ? w.id === id : w.senses.some(s => s.id === id)));
      if (word) return { word, file };
    }
    return null;
  }

  async function search(query: string, limit = 50, offset = 0) {
    const result: Word[] = [];
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset) || limit <= 0 || offset < 0) return result;
    const key = referenceKey(query);
    const { pages: blocks, baseline, files } = await index();
    let b = lowerBound(baseline.length, i => baseline[i][0] < key);
    let p = lowerBound(blocks.length, i => blocks[i].last < key);
    // Merge the two ordered streams. On an equal spelling prefer the newer
    // source. Rows skipped for pagination never require a baseline file read.
    async function appendBefore(bound?: string) {
      while (b < baseline.length && result.length < limit) {
        const [name, file, row] = baseline[b];
        if ((bound !== undefined && name >= bound) || !name.startsWith(key)) break;
        b++;
        if (offset) { offset--; continue; }
        const word = (await vocabulary(files[file]))[row];
        if (!word || referenceKey(word.headword) !== name) throw new Error('Stale reference word position.');
        result.push(word);
      }
    }
    for (; p < blocks.length && result.length < limit; p++) {
      const block = blocks[p];
      if (block.first > key && !block.first.startsWith(key)) break;
      await appendBefore(block.first);
      if (result.length === limit) return result;
      if (block.first.startsWith(key) && block.last.startsWith(key) && offset >= block.count) {
        const end = lowerBound(baseline.length, i => baseline[i][0] < block.last);
        const span = block.count + end - b;
        if (offset >= span) {
          offset -= span;
          b = end;
          continue;
        }
      }
      const rows = await vocabulary(files[p]);
      const first = lowerBound(rows.length, i => referenceKey(rows[i].headword) < key);
      for (let i = first; i < rows.length; i++) {
        const name = referenceKey(rows[i].headword);
        if (!name.startsWith(key)) break;
        if (b < baseline.length && baseline[b][0] < name) await appendBefore(name);
        if (result.length === limit) return result;
        if (offset) offset--;
        else result.push(rows[i]);
        if (result.length === limit) return result;
      }
    }
    await appendBefore();
    return result;
  }

  return {
    catalog: () => catalog('ref-catalog.pack'),
    stats: async () => (await index()).stats,
    word: async (id, revision) => (await entry('word', id, revision))?.word ?? null,
    sense: async (id, revision) => (await entry('sense', id, revision))?.word ?? null,
    search, entry,
  };
}
