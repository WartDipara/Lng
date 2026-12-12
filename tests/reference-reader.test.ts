import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceReader, type ReferenceBucket, type ReferenceDirectory } from '../mobile/storage/reference.ts';

function fixture() {
  const row = (headword: string, id: string, revision = 2) => ({
    headword, id: 'word:' + id.padEnd(24, '0'), revision,
    senses: [{ id: 'sense:' + id.padEnd(24, '1') }],
  });
  // The first two word IDs and their corresponding sense IDs deliberately
  // share 32 initial bits. An index match alone must never return a result.
  const ant = row('ant', 'cf1234561'), axe = row('axe', 'cf1234562');
  const air = row('air', 'cf223456'), bath = row('bath', 'cf323456');
  const oldAnt = row('ant', 'cf1234561', 1), arm = row('arm', 'cf423456', 1);
  const xray = row('X-ray', 'cf523456', 1);
  const dir: ReferenceDirectory = {
    stats: { packs: 2, words: 6, senses: 6 },
    files: ['first', 'second', 'base'],
    pages: [{ first: 'air', last: 'axe', count: 3 }, { first: 'bath', last: 'bath', count: 1 }],
    baseline: [['arm', 2, 1], ['x-ray', 2, 2]],
  };
  const codes = '123456000123456000123456002223456000323456001423456002523456002';
  const bucket: ReferenceBucket = { word: codes, sense: codes };
  const data = [dir, bucket, { vocabulary: [air, ant, axe] }, { vocabulary: [bath] },
    { vocabulary: [oldAnt, arm, xray] }, { packs: {}, sources: {} }];
  const assets = { 'ref-directory.pack': 0, 'ref-ids-cf.pack': 1, first: 2, second: 3, base: 4, 'ref-catalog.pack': 5 };
  const calls: number[] = [];
  const read = async (asset: number) => { calls.push(asset); return data[asset]; };
  return { read, assets, dir, calls, ant, axe, oldAnt, arm, xray };
}

test('reference lookup is lazy, coalesces reads, and resolves full word and sense IDs across revisions', async () => {
  const { read, assets, calls, ant, axe, oldAnt } = fixture();
  const reader = referenceReader(read, assets);
  assert.deepEqual(calls, []);
  assert.equal(await reader.word('not:a-word'), null);
  assert.equal(await reader.sense(axe.id), null);
  assert.deepEqual(calls, []);
  await reader.catalog();
  assert.deepEqual(calls, [5]);
  const [one, two] = await Promise.all([reader.word(ant.id), reader.sense(axe.senses[0].id)]);
  assert.deepEqual(one, ant);
  assert.deepEqual(two, axe);
  assert.deepEqual(calls, [5, 1, 0, 2]);
  assert.deepEqual(await reader.word(ant.id, 1), oldAnt);
  assert.deepEqual(await reader.entry('sense', ant.senses[0].id, 1), { word: oldAnt, file: 'base' });
  assert.equal(await reader.word(ant.id, 3), null);
  assert.equal(await reader.word(ant.id.slice(0, -1) + '9'), null);
});

test('prefix search merges original and expanded spellings in order with exact pagination', async () => {
  const { read, assets, calls, arm, xray } = fixture();
  const reader = referenceReader(read, assets);
  assert.deepEqual(await reader.search('z'), []);
  assert.deepEqual(calls, [0]);
  assert.deepEqual(await reader.search(' X‑RAy '), [xray]);
  assert.deepEqual(await reader.search('AR'), [arm]);
  assert.deepEqual((await reader.search('A')).map(w => w.headword), ['air', 'ant', 'arm', 'axe']);
  const all = await reader.search('', 20);
  assert.deepEqual(all.map(w => w.headword), ['air', 'ant', 'arm', 'axe', 'bath', 'X-ray']);
  for (let i = 0; i <= all.length; i++) {
    assert.deepEqual(await reader.search('', 2, i), all.slice(i, i + 2));
  }
  assert.deepEqual(await reader.search('a', 1, 3), all.slice(3, 4));
  assert.deepEqual(await reader.search('a', 0), []);
  assert.deepEqual(await reader.search('a', 2, -1), []);
});

test('reference lookups recover from transient I/O and fail explicitly on missing content', async () => {
  const { read, assets, dir } = fixture();
  let once = true;
  const reader = referenceReader(async asset => {
    if (once) { once = false; throw new Error('offline disk unavailable'); }
    return read(asset);
  }, assets);
  await assert.rejects(reader.stats(), /offline disk unavailable/);
  assert.deepEqual(await reader.stats(), dir.stats);
  const broken = referenceReader(read, { 'ref-directory.pack': 0 });
  await assert.rejects(broken.search('ant'), /Missing offline reference/);
});
