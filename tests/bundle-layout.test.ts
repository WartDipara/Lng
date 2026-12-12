import { test } from 'node:test';
import assert from 'node:assert/strict';
import fixture from '../examples/base.pack.json' with { type: 'json' };
import { StudyEngine, type BundleAccess, type WordRow } from '../mobile/engine.ts';
import { loadIndex } from '../mobile/storage/index-loader.ts';
import { loadPack, type LinkedPack } from '../mobile/storage/revision-store.ts';
import { packArchive, packIndex, packWord } from '../scripts/mobile-layout.ts';
import { emptyCatalog, hash, planImport } from '../src/catalog.ts';
import type { ContentPack } from '../src/types.ts';

const original = structuredClone(fixture) as ContentPack;
const word = original.vocabulary![0];
word.id = 'word:000000000000000000000000';
word.senses[0].id = 'sense:ffffffffffffffffffffffff';
const target = { kind: 'sense' as const, id: word.senses[0].id, revision: 1 };
const row: WordRow = { id: word.id, headword: word.headword, tags: word.tags, ready: [] };
original.questions = [];
original.passages = [];
const snapshot = planImport(emptyCatalog(), original);
const archive = packArchive([row], snapshot.catalog.entities.vocabulary);
const metadata = { catalog: { ...snapshot.catalog, entities: { ...snapshot.catalog.entities, vocabulary: {} } },
  archiveFiles: archive.files, questions: [], words: [], wordsSorted: true };
const revisions: ContentPack = { ...original, packId: 'course:updated', sources: [], vocabulary: [{ ...word, revision: 2, tags: ['revised'] }] };

function library() {
  const assets = [metadata, ...archive.parts];
  let reads = 0;
  const bundle: BundleAccess = {
    index: () => loadIndex(async n => structuredClone(assets[n]), 0, archive.parts.map((_, i) => i + 1)),
    async pack(file) {
      reads++;
      return file === snapshot.digest + '.json' ? structuredClone(original) : null;
    },
  };
  const files = new Map<string, string>();
  const open = async () => {
    const engine = new StudyEngine({
      async read(path) { return files.get(path) ?? null; },
      async write(path, text) { files.set(path, text); },
    }, bundle);
    await engine.initialize();
    return engine;
  };
  return { open, reads: () => reads };
}

test('an archived note resolves after restart and backup restore without decoding the old dictionary on startup', async () => {
  const lib = library();
  const engine = await lib.open();
  assert.equal(engine.words.length, 0);
  assert.equal(engine.targetExists(target), true);
  assert.equal(engine.targetExists({ ...target, revision: 2 }), false);
  assert.equal(engine.targetExists({ ...target, id: 'sense:fffffffffffffffffffffffe' }), false);
  assert.equal(lib.reads(), 0);
  await engine.note({ id: 'note:legacy', title: 'Word', body: 'Old card', tags: [], target,
    createdAt: original.createdAt, updatedAt: original.createdAt });
  const before = await lib.open();
  assert.equal(lib.reads(), 0);
  assert.deepEqual((await before.sense(target.id, 1))?.word, word);
  assert.deepEqual(await before.word(word.id), word);
  assert.equal(lib.reads(), 1);
  const restored = await library().open();
  await restored.restore(await before.backup());
  assert.deepEqual(restored.user.notes[0].target, target);
  await restored.import(revisions);
  assert.deepEqual(await restored.word(word.id), revisions.vocabulary![0]);
  assert.deepEqual((await restored.sense(target.id, 1))?.word, word);
});

test('import validates archived word fingerprints and owners and accepts links to hidden senses', async () => {
  const lib = library();
  const engine = await lib.open();
  await assert.rejects(engine.import({ ...revisions, vocabulary: [{ ...word, headword: 'other' }] }), /revision conflict/i);
  await assert.rejects(engine.import({ ...revisions, vocabulary: [{ ...word, id: 'new:duplicate' }] }), /belongs to another word/i);
  const question = structuredClone((fixture as ContentPack).questions!.find(q => !q.passageId)!);
  question.senseIds = [target.id];
  await engine.import({ ...revisions, packId: 'course:linked', vocabulary: [], questions: [question] });
  assert.deepEqual(await engine.question(question.id), question);
  assert.equal(engine.words.length, 0);
  await engine.import(revisions);
  const reopened = await lib.open();
  assert.equal(reopened.words.length, 1);
  assert.deepEqual(await reopened.word(word.id, 1), word);
  assert.deepEqual((await reopened.sense(target.id))?.word, revisions.vocabulary![0]);
});

test('logical shard reconstruction preserves a corrected meaning, its old definition, and exact hashes', async () => {
  const revised = structuredClone(revisions);
  revised.vocabulary![0].senses[0].definition = 'An amended explanation.';
  const stored = packWord([word, revised.vocabulary![0]]);
  const descriptor = (pack: ContentPack, rev: number): LinkedPack => ({
    layout: 'word-history-v1', pack: { ...pack, vocabulary: [] }, blocks: [{ file: 'block', refs: [[0, rev]] }],
  });
  const data = [descriptor(original, 1), descriptor(revised, 2), [stored]];
  const assets = { first: 0, second: 1, block: 2 };
  const read = async (n: number) => structuredClone(data[n]);
  assert.equal(hash(await loadPack(read, assets, 'first')), hash(original));
  assert.equal(hash(await loadPack(read, assets, 'second')), hash(revised));
  await assert.rejects(loadPack(read, { first: 0 }, 'first'), /missing/);
  const updated = planImport(snapshot.catalog, revised).catalog;
  const part = packIndex([row], updated.entities.vocabulary);
  const index = await loadIndex(async n => n ? part : { catalog: emptyCatalog(), words: [], questions: [] }, 0, [1]);
  assert.deepEqual(index.catalog.entities.vocabulary, updated.entities.vocabulary);
});

test('a card loads one shared history block, retries failures, and routes user revisions to their own file', async () => {
  const part = packIndex([row], snapshot.catalog.entities.vocabulary, new Map([[word.id, ['block', 0, 1]]]));
  let reads = 0;
  async function read(asset: number) {
    if (asset === 0) return { catalog: { ...snapshot.catalog, entities: { ...snapshot.catalog.entities, vocabulary: {} } }, words: [], questions: [] };
    if (asset === 1) return part;
    reads++;
    if (reads === 1) throw new Error('read interrupted');
    return [packWord([word])];
  }
  const files = new Map<string, string>();
  const engine = new StudyEngine({
    async read(path) { return files.get(path) ?? null; },
    async write(path, text) { files.set(path, text); },
  }, {
    index: () => loadIndex(read, 0, [1], undefined, { block: 2 }),
    pack: async () => { throw new Error('Unexpected full shard load'); },
  });
  await engine.initialize();
  assert.equal(reads, 0);
  await assert.rejects(engine.word(word.id), /read interrupted/);
  const pair = await Promise.all([engine.word(word.id), engine.word(word.id)]);
  assert.deepEqual(pair, [word, word]);
  assert.equal(reads, 2);
  await engine.import(revisions);
  assert.deepEqual(await engine.word(word.id), revisions.vocabulary![0]);
  assert.deepEqual(await engine.word(word.id, 1), word);
  assert.equal(reads, 2);
});
