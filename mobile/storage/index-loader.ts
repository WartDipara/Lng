import type { BootProgress, BundleIndex, WordRow } from '../engine.ts';
import type { Catalog } from '../../src/types.ts';
import { ArchiveDirectory, type ArchivePart } from './archive.ts';
import { wordReader } from './revision-store.ts';

export interface IndexShard {
  vocabulary: Catalog['entities']['vocabulary'];
  words: WordRow[];
}
export interface PackedIndex {
  files: string[];
  sources: string[];
  rows: [WordRow, string[], [number, string, number, number[], number[]][], [string, number, number] | null][];
}

function expandIndex(index: BundleIndex, part: PackedIndex, locations: Map<string, [string, number, number]>) {
  for (const [word, senses, versions, location] of part.rows) {
    if (location) locations.set(word.id, location);
    const records: Catalog['entities']['vocabulary'][string] = {};
    for (const [revision, hash, file, sourceRefs, senseRefs] of versions) {
      const sourceIds = sourceRefs.map(ref => part.sources[ref]);
      const senseIds = senseRefs.map(ref => senses[ref]);
      if (!part.files[file] || sourceIds.some(id => !id) || senseIds.some(id => !id)) {
        throw new Error('Invalid dictionary index reference.');
      }
      records[revision] = { revision, hash, file: part.files[file], sourceIds, senseIds };
    }
    index.catalog.entities.vocabulary[word.id] = records;
    index.words.push(word);
  }
}

/** Keep each native UTF-8 decode small: File.text() uses temporary Java buffers. */
export async function loadIndex(read: (asset: number) => Promise<unknown>, metadata: number, shards: number[], onProgress?: (progress: BootProgress) => void, assets?: Record<string, number>): Promise<BundleIndex> {
  onProgress?.({ phase: 'Opening bundled library', completed: 0, total: 1 });
  const index = await read(metadata) as BundleIndex & { archiveFiles?: string[] };
  if (index.archiveFiles) index.archive = new ArchiveDirectory(index.archiveFiles);
  const locations = new Map<string, [string, number, number]>();
  for (let i = 0; i < shards.length; i++) {
    onProgress?.({ phase: 'Loading dictionary parts', completed: i, total: shards.length });
    // Release the JS thread between chunks so progress and touch events can render.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    const asset = shards[i];
    const part = await read(asset) as IndexShard | PackedIndex | ArchivePart;
    if ('buckets' in part) {
      if (!index.archive) throw new Error('Missing dictionary directory.');
      index.archive.add(part);
    } else if ('rows' in part) {
      expandIndex(index, part, locations);
    } else {
      Object.assign(index.catalog.entities.vocabulary, part.vocabulary);
      index.words.push(...part.words);
    }
  }
  index.archive?.checkComplete();
  if (locations.size && assets) {
    const load = wordReader(read, assets);
    index.lookupWord = async (id, revision) => {
      const location = locations.get(id);
      if (!location || revision < location[2]) return null;
      const word = await load(location[0], location[1], revision);
      if (word.id !== id) throw new Error('The dictionary index does not match its content.');
      return word;
    };
  }
  onProgress?.({ phase: 'Loading dictionary parts', completed: shards.length, total: shards.length });
  return index;
}
