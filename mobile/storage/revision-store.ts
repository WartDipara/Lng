import type { ContentPack, Sense, Word } from '../../src/types.ts';

// The native representation shares identical definitions within a word's
// history. Nothing in the JSON import format or its fingerprints changes.
export interface StoredWord {
  senses: Sense[];
  versions: (Omit<Word, 'senses'> & { senses: number[] })[];
}
export interface LinkedPack {
  layout: 'word-history-v1';
  pack: ContentPack;
  blocks: { file: string; refs: [number, number][] }[];
}

function expandWord(word: StoredWord, revision: number): Word {
  const version = word?.versions.find(v => v.revision === revision);
  if (!version) throw new Error('A dictionary revision is missing.');
  const senses = version.senses.map(index => word.senses[index]);
  if (senses.some(s => !s)) throw new Error('A dictionary meaning is missing.');
  return { ...version, senses };
}

/** Reading one card does not require reconstructing the logical import shard.
 *  Cache two small blocks, sharing an in-flight read among nearby lookups. */
export function wordReader(read: (asset: number) => Promise<unknown>, assets: Record<string, number>) {
  const cache = new Map<string, Promise<StoredWord[]>>();
  return async (file: string, row: number, revision: number) => {
    if (!Object.prototype.hasOwnProperty.call(assets, file)) throw new Error('A bundled dictionary part is missing.');
    let pending = cache.get(file);
    if (!pending) {
      pending = read(assets[file]) as Promise<StoredWord[]>;
      cache.set(file, pending);
      if (cache.size > 2) cache.delete(cache.keys().next().value!);
    }
    try { return expandWord((await pending)[row], revision); }
    catch (error) {
      if (cache.get(file) === pending) cache.delete(file);
      throw error;
    }
  };
}

/** Reconstitute the original logical shard, including its original order.
 *  Read blocks serially to bound the number of simultaneous native buffers. */
export async function loadPack(
  read: (asset: number) => Promise<unknown>, assets: Record<string, number>, file: string,
): Promise<ContentPack | null> {
  if (!Object.prototype.hasOwnProperty.call(assets, file)) return null;
  const source = await read(assets[file]) as ContentPack | LinkedPack;
  if (!('layout' in source)) return source;
  if (source.layout !== 'word-history-v1') throw new Error('Unknown dictionary storage format.');
  const vocabulary: Word[] = [];
  for (const block of source.blocks) {
    if (!Object.prototype.hasOwnProperty.call(assets, block.file)) throw new Error('A bundled dictionary part is missing.');
    const rows = await read(assets[block.file]) as StoredWord[];
    for (const [row, revision] of block.refs) {
      vocabulary.push(expandWord(rows[row], revision));
    }
  }
  return { ...source.pack, vocabulary };
}
