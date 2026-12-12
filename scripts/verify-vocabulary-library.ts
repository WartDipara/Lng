/** Verify the on-demand reference dictionary against all upstream JSON lines
 * and the baseline shards already checked by verify:mobile. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hash } from '../src/catalog.ts';
import type { ContentPack, Word } from '../src/types.ts';
import { expansionPacks } from './prepare-reference.ts';
import { referenceCandidates, referenceKey, referenceReader, referenceWidth,
  type ReferenceBucket, type ReferenceDirectory, type ReferenceKind } from '../mobile/storage/reference.ts';

const root = process.env.MOBILE_ASSET_OUTPUT ?? 'mobile/assets';
const registry = await readFile(join(root, 'registry.ts'), 'utf8');
const paths: string[] = [];
const assets: Record<string, number> = {};
for (const [, key, path] of registry.matchAll(/'([^']+)': require\('(.+?\.pack)'\)/g)) {
  assert(!Object.hasOwn(assets, key), 'Duplicate asset key: ' + key);
  assets[key] = paths.push(path) - 1;
}
let largestPage = 0;
async function read(asset: number) {
  const bytes = await readFile(join(root, paths[asset]));
  if (paths[asset].startsWith('./packs/ref-')) {
    assert(bytes.length <= 1024 * 1024, 'Oversize reference asset: ' + paths[asset]);
    largestPage = Math.max(largestPage, bytes.length);
  }
  return JSON.parse(bytes.toString('utf8'));
}

const calls: string[] = [];
const reader = referenceReader(asset => { calls.push(paths[asset]); return read(asset); }, assets);
assert.equal(calls.length, 0);
const catalog = await reader.catalog();
assert.deepEqual(calls, ['./packs/ref-catalog.pack']);
const stats = await reader.stats();
assert.equal(calls.length, 2);
const directory: ReferenceDirectory = await read(assets['ref-directory.pack']);
const buckets: ReferenceBucket[] = [];
let indexRecords = 0;
for (let b = 0; b < 256; b++) {
  const bucket: ReferenceBucket = await read(assets['ref-ids-' + b.toString(16).padStart(2, '0') + '.pack']);
  buckets.push(bucket);
  for (const text of [bucket.word, bucket.sense]) {
    assert.equal(text.length % referenceWidth, 0);
    indexRecords += text.length / referenceWidth;
    for (let i = referenceWidth; i < text.length; i += referenceWidth) {
      assert(text.slice(i - referenceWidth, i) <= text.slice(i, i + referenceWidth), 'Unsorted ID bucket');
    }
  }
}
let checked = 0;
function verifyId(kind: ReferenceKind, id: string, n: number) {
  const key = id.slice(kind.length + 1);
  const bucket = buckets[parseInt(key.slice(0, 2), 16)][kind];
  assert(referenceCandidates(bucket, key.slice(2, 8)).includes(n), 'Unresolvable ID: ' + id);
  checked++;
}
let n = 0, words = 0, senses = 0;
const seen = new Set<string>();
function verifyWord(w: Word) {
  verifyId('word', w.id, n);
  for (const sense of w.senses) verifyId('sense', sense.id, n);
}
for await (const pack of expansionPacks()) {
  const file = directory.files[n];
  const source: ContentPack = await read(assets[file]);
  assert.equal(JSON.stringify(source) === JSON.stringify(pack), true, 'Changed reference page: ' + file);
  assert.equal(catalog.packs[pack.packId]?.versions[pack.packVersion], hash(pack));
  for (const origin of pack.sources) {
    const entry = catalog.sources[origin.id][origin.revision];
    assert.equal(entry.hash, hash(origin));
    assert.equal(entry.file, file);
  }
  const rows = pack.vocabulary!;
  assert.deepEqual(directory.pages[n], {
    first: referenceKey(rows[0].headword), last: referenceKey(rows[rows.length - 1].headword), count: rows.length,
  });
  for (const word of rows) {
    assert(!seen.has(word.id), 'More than one current version of ' + word.id);
    seen.add(word.id);
    verifyWord(word);
    words++;
    senses += word.senses.length;
  }
  n++;
}
assert.equal(n, stats.packs);
assert.equal(n, Object.keys(catalog.packs).length);
const baseline: ReferenceDirectory['baseline'] = [];
for (; n < directory.files.length; n++) {
  const page: ContentPack = await read(assets[directory.files[n]]);
  page.vocabulary!.forEach((w, row) => {
    verifyWord(w);
    if (seen.has(w.id)) return;
    baseline.push([referenceKey(w.headword), n, row]);
    words++;
    senses += w.senses.length;
  });
}
baseline.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
assert.deepEqual(directory.baseline, baseline);
assert.equal(checked, indexRecords);
assert.equal(stats.words, words);
assert.equal(stats.senses, senses);
const expected = JSON.parse(await readFile('data/collection-report.json', 'utf8'));
assert.equal(words, expected.headwords);
assert.equal(senses, expected.senses);

const timings = [];
for (const query of ['apple', 'A-bombs', 'abactinally', 'zymurgy', 'zzzzzznotaword']) {
  const before = calls.length;
  const at = performance.now();
  const matches = await reader.search(query, 12);
  timings.push({ query, ms: Math.round(performance.now() - at), pages: calls.length - before });
  if (query.startsWith('zzzzzz')) {
    assert.equal(matches.length, 0);
    continue;
  }
  const found = matches.find(row => row.headword === query);
  assert(found, 'No exact result for ' + query);
  assert.deepEqual(await reader.word(found.id), found);
  for (const sense of found.senses.slice(0, 1)) assert.deepEqual(await reader.sense(sense.id, found.revision), found);
  if (query === 'apple') {
    assert.equal((await reader.word(found.id, 1))?.revision, 1);
    assert.equal((await reader.word(found.id, 2))?.revision, 2);
  }
}
const slice = await reader.search('a', 2050);
assert.deepEqual(await reader.search('a', 20, 2020), slice.slice(2020, 2040));
console.log(JSON.stringify({ ...stats, idPointers: checked, baselineOnly: baseline.length, largestPage, timings }));
