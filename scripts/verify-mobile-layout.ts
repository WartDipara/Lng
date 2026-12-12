/** After prepare:mobile, verify the decoded offline data against the pack
 *  fingerprints, including every historical revision and direct card lookup. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { loadIndex } from '../mobile/storage/index-loader.ts';
import { loadPack } from '../mobile/storage/revision-store.ts';
import { hash, latest } from '../src/catalog.ts';
import { meaningCandidate, meaningOptions, type MeaningCandidate } from '../mobile/meaning-options.ts';
import { normalizedPartOfSpeech, phonetic } from '../mobile/phonetics.ts';

const root = process.env.MOBILE_ASSET_OUTPUT ?? 'mobile/assets';
const registry = await readFile(join(root, 'registry.ts'), 'utf8');
// Metro assigns opaque module numbers. For this offline check use the order
// of the generated require() calls, without evaluating any React Native code.
const paths = [...registry.matchAll(/require\('(.+?\.pack)'\)/g)].map(m => m[1]);
const shards = paths.flatMap((p, i) => p.startsWith('./index-') ? [i] : []);
const assets = Object.fromEntries([...registry.matchAll(/'([^']+)': require\('(.+?\.pack)'\)/g)].map(m => [m[1], paths.indexOf(m[2])]));
assert.ok(shards.length && Object.keys(assets).length, 'Run npm run prepare:mobile before verifying content.');
const read = async (id: number) => JSON.parse(await readFile(join(root, paths[id]), 'utf8'));
const index = await loadIndex(read, paths.indexOf('./library.pack'), shards, undefined, assets);
assert.ok(index.archive && index.lookupWord, 'Expected indexed dictionary and archive.');
let rawBytes = 0, deflateBytes = 0, startupBytes = 0;
for (const path of paths) {
  const data = await readFile(join(root, path));
  rawBytes += data.length;
  deflateBytes += deflateRawSync(data).length;
  if (!path.startsWith('./packs/')) startupBytes += data.length;
  if (path.startsWith('./packs/words-')) assert.ok(data.length <= 384 * 1024, 'Oversized word block ' + path);
}
let archivedWords = 0, archivedMeanings = 0, directLookups = 0;
const pool: MeaningCandidate[] = JSON.parse(await readFile(join(root, 'meaning-pool.json'), 'utf8'));
const summaries = new Map(pool.map(option => [option.sense.id, option]));
assert.equal(summaries.size, pool.length, 'Repeated meaning in offline question pool');
const sounds = new Set(await readdir('modules/offline-speech/native/src/main/assets/words'));
const seenReady = new Set<string>();
let selectable = 0, transcribed = 0;
const logical = Object.keys(assets).filter(name => name.endsWith('.json') && !paths[assets[name]].startsWith('./packs/ref-'));
for (const file of logical) {
  const pack = await loadPack(read, assets, file);
  assert.ok(pack);
  assert.equal(hash(pack) + '.json', file, 'Changed logical content in ' + file);
  assert.equal(index.catalog.packs[pack.packId].versions[pack.packVersion] + '.json', file);
  for (const word of pack.vocabulary ?? []) {
    const entry = index.catalog.entities.vocabulary[word.id]?.[word.revision];
    if (entry) {
      assert.equal(entry.hash, hash(word));
      assert.deepEqual(entry.senseIds, word.senses.map(s => s.id));
      assert.deepEqual(entry.sourceIds, word.sourceIds);
      if (entry === latest(index.catalog.entities.vocabulary[word.id])) {
        for (const sense of word.senses.filter(s => s.status === 'ready')) {
          // A logical package can reuse an unchanged word across many revisions.
          if (seenReady.has(sense.id)) continue;
          seenReady.add(sense.id);
          assert.deepEqual(summaries.get(sense.id), meaningCandidate(word, sense), 'Stale choice for ' + word.headword);
          if (phonetic(word.headword, sense.partOfSpeech)) transcribed++;
          const audio = word.headword.trim().toLowerCase() + '.' + normalizedPartOfSpeech(sense.partOfSpeech) + '.mp3';
          assert.ok(sounds.has(audio), 'Missing offline audio for ' + audio + '. Run scripts/render_pronunciations.py.');
          const choices = meaningOptions(word, sense, pool, 'offline-check');
          if (!choices.length) continue;
          selectable++;
          assert.ok(choices.length >= 2 && choices.length <= 4);
          assert.equal(new Set(choices.map(c => c.text)).size, choices.length);
          assert.deepEqual(choices.filter(c => c.correct).map(c => c.id), [sense.id]);
        }
      }
    } else {
      assert.equal(index.archive.file('word', word.id, word.revision), file);
      for (const sense of word.senses) assert.equal(index.archive.file('sense', sense.id, word.revision), file);
      archivedWords++;
      archivedMeanings += word.senses.length;
    }
  }
}
const directFiles = new Set(Object.entries(index.catalog.packs)
  .filter(([id]) => id.startsWith('vocab:learner-v')).flatMap(([, p]) => Object.values(p.versions).map(d => d + '.json')));
for (const row of index.words) {
  for (const entry of Object.values(index.catalog.entities.vocabulary[row.id])) {
    assert.ok(Object.hasOwn(assets, entry.file), 'Unresolvable file: ' + entry.file);
    if (!directFiles.has(entry.file)) continue;
    const word = await index.lookupWord(row.id, entry.revision);
    assert.ok(word, 'Missing direct lookup: ' + row.id);
    assert.equal(hash(word), entry.hash);
    directLookups++;
  }
}
assert.ok(directLookups && archivedWords && archivedMeanings);
const ready = seenReady.size;
assert.equal(ready, pool.length, 'Offline question pool and active cards do not agree');
console.log(JSON.stringify({ logicalPacks: logical.length, wordRows: index.words.length, directLookups,
  ready, selectable, transcribed, archivedWords, archivedMeanings, indexShards: shards.length, startupBytes, rawBytes, deflateBytes }));
