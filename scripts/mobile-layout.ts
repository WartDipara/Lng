import { canonical } from '../src/catalog.ts';
import type { Catalog, Word } from '../src/types.ts';
import type { WordRow } from '../mobile/engine.ts';
import type { ArchiveKind, ArchivePart } from '../mobile/storage/archive.ts';
import type { PackedIndex } from '../mobile/storage/index-loader.ts';
import type { StoredWord } from '../mobile/storage/revision-store.ts';

export function packWord(history: Word[]): StoredWord {
  const senses: StoredWord['senses'] = [];
  const lookup = new Map<string, number>();
  const versions = history.map(word => ({
    ...word,
    senses: word.senses.map(sense => {
      // The same ID may have been corrected. Only equal contents can be shared.
      const key = canonical(sense);
      const found = lookup.get(key);
      if (found !== undefined) return found;
      lookup.set(key, senses.length);
      return senses.push(sense) - 1;
    }),
  }));
  return { senses, versions };
}

function intern(values: string[], value: string) {
  const index = values.indexOf(value);
  return index === -1 ? values.push(value) - 1 : index;
}

export function packIndex(words: WordRow[], vocabulary: Catalog['entities']['vocabulary'], locations?: Map<string, [string, number, number]>): PackedIndex {
  const result: PackedIndex = { files: [], sources: [], rows: [] };
  for (const word of words) {
    const senses: string[] = [];
    result.rows.push([word, senses, Object.values(vocabulary[word.id]).map(e => [
      e.revision, e.hash, intern(result.files, e.file),
      (e.sourceIds ?? []).map(id => intern(result.sources, id)),
      (e.senseIds ?? []).map(id => intern(senses, id)),
    ]), locations?.get(word.id) ?? null]);
  }
  return result;
}

export function packArchive(words: WordRow[], vocabulary: Catalog['entities']['vocabulary']) {
  const files: string[] = [];
  const index = { word: Array.from({ length: 256 }, () => [] as string[]),
    sense: Array.from({ length: 256 }, () => [] as string[]) };
  function append(kind: ArchiveKind, id: string, file: number) {
    const suffix = id.slice(kind.length + 1);
    if (file > 255 || !id.startsWith(kind + ':') || !/^[a-f0-9]{24}$/.test(suffix)) {
      throw new Error('Unexpected archive key or file number for ' + id);
    }
    index[kind][parseInt(suffix.slice(0, 2), 16)].push(suffix.slice(2) + file.toString(16).padStart(2, '0'));
  }
  for (const word of words) {
    const versions = vocabulary[word.id];
    if (!versions[1] || Object.keys(versions).length !== 1) throw new Error('Unlisted non-legacy word: ' + word.id);
    const file = intern(files, versions[1].file);
    append('word', word.id, file);
    for (const sid of versions[1].senseIds ?? []) append('sense', sid, file);
  }
  const parts: ArchivePart[] = [];
  for (const kind of ['word', 'sense'] as const) {
    for (let start = 0; start < 256; start += 64) {
      const buckets = index[kind].slice(start, start + 64).map(rows => rows.sort().join(''));
      parts.push({ kind, start, buckets });
    }
  }
  return { files, parts };
}
