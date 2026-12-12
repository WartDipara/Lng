import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip, gunzipSync } from 'node:zlib';
import { hash } from '../src/catalog.ts';
import { splitPack } from '../src/split.ts';
import { invariant, validatePack } from '../src/validation.ts';
import type { ContentPack, Word } from '../src/types.ts';
import { referenceKey, type ReferenceCatalog, type ReferenceDirectory, type ReferenceKind } from '../mobile/storage/reference.ts';

export async function* expansionPacks() {
  const input = createReadStream('data/vocabulary-expansion.jsonl.gz');
  const decoded = input.pipe(createGunzip());
  input.on('error', error => decoded.destroy(error));
  const lines = createInterface({ input: decoded, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      const pack: unknown = JSON.parse(line);
      validatePack(pack);
      yield pack;
    }
  } finally {
    lines.close();
    decoded.destroy();
    input.destroy();
  }
}

/** The expansion is reference-only. Keep the actual original pack boundaries,
 * metadata and IDs without making the study catalogue contain a million rows. */
export async function prepareReference(root: string, registry: string[], master?: ContentPack) {
  const base: ContentPack = master ?? JSON.parse(gunzipSync(await readFile('data/vocabulary.json.gz')).toString('utf8'));
  const dir = join(root, 'packs');
  await mkdir(dir, { recursive: true });
  const catalog: ReferenceCatalog = { packs: {}, sources: {} };
  const directory: ReferenceDirectory = {
    stats: { words: 0, senses: 0, packs: 0 }, files: [], pages: [], baseline: [],
  };
  const baseline = new Set(base.vocabulary?.map(w => w.id));
  const buckets = Array.from({ length: 256 }, () => ({ word: [] as string[], sense: [] as string[] }));
  function indexId(kind: ReferenceKind, id: string, file: number) {
    const key = id.slice(kind.length + 1);
    invariant(id.startsWith(kind + ':') && /^[a-f0-9]{24}$/.test(key) && file <= 0xfff, 'Unsupported reference key: ' + id);
    buckets[parseInt(key.slice(0, 2), 16)][kind].push(key.slice(2, 8) + file.toString(16).padStart(3, '0'));
  }
  function indexWord(word: Word, file: number, current: boolean) {
    indexId('word', word.id, file);
    for (const sense of word.senses) indexId('sense', sense.id, file);
    if (current) {
      directory.stats.words++;
      directory.stats.senses += word.senses.length;
    }
  }
  async function write(file: string, content: unknown) {
    const text = JSON.stringify(content);
    invariant(Buffer.byteLength(text) <= 1024 * 1024, 'Oversized reference page: ' + file);
    await writeFile(join(dir, file), text);
    registry.push(`  '${file}': require('./packs/${file}'),`);
  }

  let previous = '';
  for await (const pack of expansionPacks()) {
    const words = pack.vocabulary;
    invariant(words?.length && !pack.passages?.length && !pack.questions?.length, 'Expected dictionary content.');
    for (const dep of pack.requires) {
      const version = dep.packId === base.packId ? base.packVersion : catalog.packs[dep.packId]?.version;
      invariant(version >= dep.minVersion, 'Missing dictionary dependency: ' + dep.packId);
    }
    invariant(!catalog.packs[pack.packId], 'Duplicate reference pack ' + pack.packId);
    const n = directory.files.length;
    const file = 'ref-source-' + n + '.pack';
    for (const source of pack.sources) {
      catalog.sources[source.id] ??= {};
      catalog.sources[source.id][source.revision] = { revision: source.revision, file, hash: hash(source) };
    }
    for (const word of words) {
      const key = referenceKey(word.headword);
      invariant(key >= previous, 'Reference words must be in dictionary order: ' + word.id);
      previous = key;
      baseline.delete(word.id);
      indexWord(word, n, true);
    }
    catalog.packs[pack.packId] = { version: pack.packVersion, versions: { [pack.packVersion]: hash(pack) } };
    directory.files.push(file);
    directory.pages.push({ first: referenceKey(words[0].headword), last: previous, count: words.length });
    directory.stats.packs++;
    await write(file, pack);
  }

  // Reuse the initial shards. They contain rev 1, even for words updated in
  // expansion packs. Only the small set of unchanged names needs a search key.
  for (const pack of splitPack(base, 'vocab:initial')) {
    const digest = hash(pack);
    const file = digest + '.json';
    if (!registry.some(line => line.includes("'" + file + "':"))) {
      // Also support preparing into an empty directory for standalone checks.
      await writeFile(join(dir, digest + '.pack'), JSON.stringify(pack));
      registry.push(`  '${file}': require('./packs/${digest}.pack'),`);
    }
    const n = directory.files.push(file) - 1;
    pack.vocabulary?.forEach((word, i) => {
      const current = baseline.has(word.id);
      if (current) directory.baseline.push([referenceKey(word.headword), n, i]);
      indexWord(word, n, current);
    });
  }
  directory.baseline.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  await write('ref-directory.pack', directory);
  await write('ref-catalog.pack', catalog);
  for (const [i, bucket] of buckets.entries()) {
    await write('ref-ids-' + i.toString(16).padStart(2, '0') + '.pack', {
      word: bucket.word.sort().join(''), sense: bucket.sense.sort().join(''),
    });
  }
  return directory.stats;
}
