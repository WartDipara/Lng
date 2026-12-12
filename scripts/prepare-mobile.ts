import { meaningCandidate } from '../mobile/meaning-options.ts';
import { prepareReference } from './prepare-reference.ts';
import { questionTitle } from '../src/question-display.ts';
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { hash, emptyCatalog, kinds, planImport } from '../src/catalog.ts';
import { validatePack } from '../src/validation.ts';
import type { ContentPack, ContentEntity, Word, Passage } from '../src/types.ts';
import type { BundleIndex } from '../mobile/engine.ts';
import { gunzipSync } from 'node:zlib';
import { splitPack } from '../src/split.ts';
import { packArchive, packIndex, packWord } from './mobile-layout.ts';
import type { LinkedPack } from '../mobile/storage/revision-store.ts';

const root = process.env.MOBILE_ASSET_OUTPUT ?? 'mobile/assets';
await mkdir(join(root, 'packs'), { recursive: true });
// Commit one compressed source; regenerate all native assets from it on every build.
const masterText = gunzipSync(await readFile('data/vocabulary.json.gz')).toString('utf8');
const master: ContentPack = JSON.parse(masterText);
if (!process.env.MOBILE_ASSET_OUTPUT) await writeFile('data/vocabulary.json', masterText);
const index: BundleIndex = { catalog: emptyCatalog(), words: [], questions: [] };
index.notices = [];
for (const name of await readdir('data/notices')) if (/license/i.test(name) || name === 'wordlist-README.md') index.notices.push({ title: name, text: await readFile(join('data/notices', name), 'utf8') });
const registry: string[] = [];
for (const pack of splitPack(master, 'vocab:initial')) {
  validatePack(pack);
  const digest = hash(pack);
  const assetName = `${digest}.pack`;
  await writeFile(join(root, 'packs', assetName), JSON.stringify(pack));
  registry.push(`  '${digest}.json': require('./packs/${assetName}'),`);
  index.catalog.packs[pack.packId] = { version: pack.packVersion, versions: { [pack.packVersion]: digest } };
  for (const kind of kinds) for (const entity of (pack[kind] ?? []) as ContentEntity[]) {
    index.catalog.entities[kind][entity.id] = { [entity.revision]: { revision: entity.revision, hash: hash(entity), file: digest + '.json',
      ...('sourceIds' in entity ? { sourceIds: entity.sourceIds } : {}),
      ...(kind === 'vocabulary' ? { senseIds: (entity as Word).senses.map(s => s.id) } : {}),
      ...(kind === 'passages' ? { paragraphIds: (entity as Passage).paragraphs.map(p => p.id) } : {}),
    } };
  }
  // Keep the original content resolvable for saved notes/attempts. It is an
  // archive, not the vocabulary shown to learners in Words or new study queues.
  index.words.push(...(pack.vocabulary ?? []).map(w => ({ id: w.id, headword: w.headword, tags: w.tags, ready: [], hidden: true })));
}
const starter: ContentPack = JSON.parse(await readFile('data/starter.pack.json', 'utf8'));
// The shards are a distribution of the exact master. Register its identity too,
// so updates authored against vocabulary.json work without reinstalling that 86 MB file.
for (const kind of kinds) {
  const entities = (master[kind] ?? []) as ContentEntity[];
  if (entities.length !== Object.keys(index.catalog.entities[kind]).length) throw new Error('Shards do not match the master entity count');
  for (const entity of entities) if (index.catalog.entities[kind][entity.id]?.[entity.revision]?.hash !== hash(entity)) throw new Error(`Shard mismatch: ${entity.id}`);
}
index.catalog.packs[master.packId] = { version: master.packVersion, versions: { [master.packVersion]: hash(master) } };
// The audited learner collection upgrades stable word IDs while preserving the
// original revisions above. Future snapshots retain their own history as well.
const historicalFiles = await readdir('data/learner-history').catch((error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return []; throw error;
});
const learnerFiles = [...historicalFiles.sort((a, b) => Number(a.match(/\d+/)?.[0]) - Number(b.match(/\d+/)?.[0])).map(name => `data/learner-history/${name}`), 'data/learner-vocabulary.pack.json.gz'];
const wordRows = new Map(index.words.map(word => [word.id, word]));
// Keep the original shard fingerprints as logical package identities. Store
// each word revision once, sharing identical meanings across its history.
// Build a small lazy-loaded pool for meaning questions. Never decode hundreds
// of dictionary blocks on the phone to find three alternative definitions.
const cards = new Map<string, Word>();
function collectCards(words: readonly Word[]) {
  for (const word of words) {
    if (word.senses.some(s => s.status === 'ready')) cards.set(word.id, word);
    else cards.delete(word.id);
  }
}
const history = new Map<string, Word[]>();
const descriptors: { digest: string; header: ContentPack; words: [string, number][] }[] = [];
for (const file of learnerFiles) {
  const learner: ContentPack = JSON.parse(gunzipSync(await readFile(file)).toString('utf8'));
  collectCards(learner.vocabulary ?? []);
  const imported = planImport(index.catalog, learner);
  if (!imported.changed) throw new Error('Duplicate learner snapshot: ' + file);
  index.catalog = imported.catalog;
  for (const pack of splitPack(learner, `vocab:learner-v${learner.packVersion}`, 500)) {
    const digest = hash(pack);
    index.catalog.packs[pack.packId] = { version: pack.packVersion, versions: { [pack.packVersion]: digest } };
    for (const kind of kinds) for (const entity of pack[kind] ?? []) {
      const entry = index.catalog.entities[kind][entity.id][entity.revision];
      if (!entry) throw new Error('Missing learner entity revision: ' + entity.id);
      if (entry.file === imported.digest + '.json') {
        entry.file = digest + '.json';
        if (kind === 'vocabulary') {
          if (!history.has(entity.id)) history.set(entity.id, []);
          history.get(entity.id)!.push(entity as Word);
        }
      }
    }
    descriptors.push({ digest, header: { ...pack, vocabulary: [] }, words: (pack.vocabulary ?? []).map(w => [w.id, w.revision]) });
  }
  for (const word of learner.vocabulary ?? []) wordRows.set(word.id, { id: word.id, headword: word.headword, tags: word.tags, ready: word.senses.filter(s => s.status === 'ready').map(s => s.id) });
}
const locations = new Map<string, [string, number, number]>();
const maxBytes = 2 * 1024 * 1024;
const wordBlockLimit = 384 * 1024;
let block = 0, size = 2;
let rows: string[] = [];
async function flush() {
  if (!rows.length) return;
  const file = `words-${block++}.pack`;
  await writeFile(join(root, 'packs', file), '[' + rows.join(',') + ']');
  registry.push(`  '${file}': require('./packs/${file}'),`);
  rows = [];
  size = 2;
}
for (const id of [...history.keys()].sort((a, b) => {
  const left = wordRows.get(a)!.headword;
  const right = wordRows.get(b)!.headword;
  return left < right ? -1 : left > right ? 1 : 0;
})) {
  const row = JSON.stringify(packWord(history.get(id)!));
  const bytes = Buffer.byteLength(row) + 1;
  if (size + bytes > wordBlockLimit) await flush();
  if (bytes + 2 > wordBlockLimit) throw new Error('Dictionary record too large: ' + id);
  locations.set(id, [`words-${block}.pack`, rows.length, history.get(id)![0].revision]);
  rows.push(row);
  size += bytes;
}
await flush();
history.clear();
for (const { digest, header, words } of descriptors) {
  const descriptor: LinkedPack = { layout: 'word-history-v1', pack: header, blocks: [] };
  for (const [id, revision] of words) {
    const [file, row] = locations.get(id)!;
    let current = descriptor.blocks.at(-1);
    if (current?.file !== file) {
      current = { file, refs: [] };
      descriptor.blocks.push(current);
    }
    current.refs.push([row, revision]);
  }
  await writeFile(join(root, 'packs', digest + '.pack'), JSON.stringify(descriptor));
  registry.push(`  '${digest}.json': require('./packs/${digest}.pack'),`);
}
index.words = [...wordRows.values()];
const courses = [starter];
for (const name of ['everyday', 'academic']) {
  courses.push(JSON.parse(await readFile('data/context-' + name + '.pack.json', 'utf8')));
}
for (const course of courses) {
  collectCards(course.vocabulary ?? []);
  const { catalog, digest } = planImport(index.catalog, course);
  index.catalog = catalog;
  await writeFile(join(root, 'packs', digest + '.pack'), JSON.stringify(course));
  registry.push(`  '${digest}.json': require('./packs/${digest}.pack'),`);
  for (const word of course.vocabulary ?? []) {
    const tags = course === starter ? [...word.tags, 'TOPIC:academic'] : word.tags;
    index.words.push({ id: word.id, headword: word.headword, tags,
      ready: word.senses.filter(s => s.status === 'ready').map(s => s.id) });
  }
  for (const q of course.questions ?? []) {
    const passageTitle = course.passages?.find(p => p.id === q.passageId)?.title;
    index.questions.push({ id: q.id, title: questionTitle(q), type: q.type, tags: q.tags,
      ...(q.passageId && { passageId: q.passageId, passageTitle }) });
  }
}
const meaningPool = [...cards.values()].flatMap(word => word.senses
  .filter(s => s.status === 'ready')
  .map(sense => meaningCandidate(word, sense)));
await writeFile(join(root, 'meaning-pool.json'), JSON.stringify(meaningPool));
// Sort once on the build machine, not every time a phone opens the app.
const collator = new Intl.Collator('en');
index.words.sort((a, b) => Number(b.ready.length > 0) - Number(a.ready.length > 0) || collator.compare(a.headword, b.headword));
index.wordsSorted = true;
const active = index.words.filter(word => !word.hidden);
const archived = index.words.filter(word => word.hidden);
const archive = packArchive(archived, index.catalog.entities.vocabulary);
const shards: string[] = [];
async function writeIndex(part: unknown) {
  const name = `index-${shards.length}.pack`;
  const text = JSON.stringify(part);
  if (Buffer.byteLength(text) > maxBytes) throw new Error('Index shard exceeds the native memory budget');
  await writeFile(join(root, name), text);
  shards.push(`require('./${name}')`);
}
for (let offset = 0; offset < active.length; offset += 1000) {
  await writeIndex(packIndex(active.slice(offset, offset + 1000), index.catalog.entities.vocabulary, locations));
}
for (const part of archive.parts) await writeIndex(part);
const learningResources = registry.length;
await prepareReference(root, registry, master);
index.words = [];
index.catalog.entities.vocabulary = {};
await writeFile(join(root, 'library.pack'), JSON.stringify({ ...index, archiveFiles: archive.files }));
await writeFile(join(root, 'registry.ts'), `// Generated by npm run prepare:mobile. All assets ship inside the native app.\nexport const libraryAsset = require('./library.pack');\nexport const libraryShards: number[] = [${shards.join(',\n')}];\nexport const packAssets: Record<string, number> = {\n${registry.join('\n')}\n};\n`);
// Old snapshots must not linger in the generated project between local builds.
// Limit cleanup to known generated names in the default, ignored output tree.
if (!process.env.MOBILE_ASSET_OUTPUT) {
  const live = new Set(registry.map(line => line.match(/require\('\.\/packs\/([^']+)'\)/)![1]));
  for (const name of await readdir(join(root, 'packs'))) {
    if (/^(?:[a-f0-9]{64}|words-\d+)\.pack$/.test(name) && !live.has(name)) await unlink(join(root, 'packs', name));
  }
  for (const name of await readdir(root)) {
    const oldIndex = /^index-(\d+)\.pack$/.exec(name);
    if (oldIndex && Number(oldIndex[1]) >= shards.length) await unlink(join(root, name));
  }
}
console.log(JSON.stringify({ words: active.length, archivedWordTargets: archived.length, questions: index.questions.length, packages: learningResources - block, historyBlocks: block, indexShards: shards.length, referenceResources: registry.length - learningResources }));
