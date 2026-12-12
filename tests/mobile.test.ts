import { test } from 'node:test';
import assert from 'node:assert/strict';
import fixture from '../examples/base.pack.json' with { type: 'json' };
import everyday from '../data/context-everyday.pack.json' with { type: 'json' };
import { courseLessons, lastRun, missedQuestionIds, phraseQueue, senseTargets } from '../mobile/lessons.ts';
import { StudyEngine } from '../mobile/engine.ts';
import type { BundleAccess, BundleIndex, JsonIO } from '../mobile/engine.ts';
import { encodeResource } from '../mobile/storage/compressed-resources.ts';
import { emptyCatalog, hash, planImport } from '../src/catalog.ts';
import { emptyUserState } from '../src/notebook.ts';
import { dueReviews, newSensesToday, scheduleReview, studiedToday } from '../src/learning.ts';
import type { Attempt, ContentPack, Note, Target, UserState } from '../src/types.ts';
import { sessionSummary } from '../src/practice-session.ts';
import { learningProgress, meaningOf } from '../src/word-learning.ts';

const NOW = '2026-11-15T10:00:00Z';
const questionTarget: Target = { kind: 'question', id: 'example:comprehension', revision: 1 };
const senseTarget: Target = { kind: 'sense', id: 'example:contingent-dependent', revision: 1 };

class MemoryIO implements JsonIO {
  files = new Map<string, string>();
  failNextWrite = false;
  writes: string[] = [];
  async read(path: string) {
    return this.files.get(path) ?? null;
  }
  async write(path: string, text: string) {
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error('Simulated disk full');
    }
    this.writes.push(path);
    this.files.set(path, text);
  }
}

class BinaryIO extends MemoryIO {
  binary = new Map<string, Uint8Array>();
  async readBytes(path: string) {
    return this.binary.get(path) ?? null;
  }
  async writeBytes(path: string, bytes: Uint8Array) {
    this.binary.set(path, bytes);
  }
}

test('backup reads complete before a later user write is committed', async () => {
  const { value, io } = await engine();
  await value.import(questionRevision());
  let releaseRead!: () => void;
  let enteredRead!: () => void;
  const blocked = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enteredRead = resolve;
  });
  const read = io.read.bind(io);
  io.read = async (path) => {
    if (path.startsWith('packs/')) {
      enteredRead();
      await blocked;
    }
    return read(path);
  };
  const before = structuredClone(value.user);
  const backup = value.backup();
  await entered;
  const laterWrite = value.note(note('note:after-backup'));
  releaseRead();
  assert.deepEqual((await backup).user, before);
  await laterWrite;
  assert.equal(value.user.notes.at(-1)?.id, 'note:after-backup');
});

function basePack(): ContentPack {
  return structuredClone(fixture) as ContentPack;
}
function bundle(pack = basePack()): BundleAccess {
  const imported = planImport(emptyCatalog(), pack);
  const index: BundleIndex = {
    catalog: imported.catalog,
    words: (pack.vocabulary ?? []).map((word) => ({
      id: word.id,
      headword: word.headword,
      tags: word.tags,
      ready: word.senses.filter((s) => s.status === 'ready').map((s) => s.id),
    })),
    questions: (pack.questions ?? []).map((q) => ({
      id: q.id,
      title: q.title,
      type: q.type,
      tags: q.tags,
    })),
  };
  return {
    index: async () => structuredClone(index),
    pack: async (file) => (file === imported.digest + '.json' ? structuredClone(pack) : null),
  };
}
async function engine(io = new MemoryIO(), bundled = bundle()) {
  const value = new StudyEngine(io, bundled);
  await value.initialize();
  return { value, io, bundled };
}
function note(id = 'note:first', target: Target | null = questionTarget): Note {
  return {
    id,
    title: 'Conditions',
    body: 'A condition must be met first.',
    tags: ['grammar'],
    ...(target ? { target } : {}),
    createdAt: NOW,
    updatedAt: NOW,
  };
}
function attempt(id = 'attempt:first', target = questionTarget, correct = false): Attempt {
  return {
    id,
    target,
    kind: target.kind === 'sense' ? 'spelling' : 'question',
    answer: target.kind === 'sense' ? 'contigent' : ['option:1'],
    score: correct ? 1 : 0,
    maxScore: 1,
    createdAt: NOW,
  };
}

test('an imported article retains gap order, progress, results and the separate question bank preference', async () => {
  const { value, io, bundled } = await engine();
  await value.import(everyday);
  const first = await value.startPractice(1, [questionTarget.id]);
  await value.submitPractice(first);
  const [lesson] = courseLessons(value.questions, value.words);
  const ids = lesson.cloze;
  assert.equal(ids.length, 4);
  const id = await value.startPractice(4, ids, 'passage');
  const q = (await value.question(ids[1]))!;
  assert.equal(q.interaction.kind, 'text');
  const field = q.interaction.fields[0];
  const answer = { [field.id]: field.accepted[0] };
  await value.savePracticeAnswer(id, 1, answer);
  const reopened = (await engine(io, bundled)).value;
  const draft = reopened.user.practiceSessions!.at(-1)!;
  assert.deepEqual(draft.items.map(i => i.question.id), ids);
  assert.deepEqual(draft.items[1].answer, answer);
  assert.equal(lastRun(reopened.user.practiceSessions!, ids), undefined);
  await reopened.submitPractice(id);
  const graded = lastRun(reopened.user.practiceSessions!, ids)!;
  assert.equal(sessionSummary(graded).correct, 1);
  const missed = missedQuestionIds(graded);
  assert.deepEqual(missed, [ids[0], ids[2], ids[3]]);
  const retry = await reopened.retryMissed(id);
  await assert.rejects(reopened.retryMissed(id), /unfinished/);
  const resumed = (await engine(io, bundled)).value;
  const items = resumed.user.practiceSessions!.at(-1)!.items;
  assert.deepEqual(items.map(i => i.question.id), missed);
  assert.ok(items.every(i => i.answer === null && !i.attemptId && i.score === undefined));
  for (const item of items) {
    const text = item.passage!.paragraphs.map(p => p.text).join(' ');
    assert.match(text, /check in at the visitor centre/);
    assert.deepEqual(text.match(/\[\[\d+\]\]/g), ['[[1]]', '[[3]]', '[[4]]']);
  }
  await resumed.submitPractice(retry);
  assert.deepEqual(lastRun(resumed.user.practiceSessions!, ids), graded);
  assert.equal(resumed.user.practiceSize, 1);
});

test('tiles stay assisted through backup and cannot advance the recall interval', async () => {
  const { value } = await engine();
  await value.import(everyday);
  const [target] = senseTargets(value, value.words.filter(w => w.headword === 'run out of'));
  await value.wordTest({ id: 'attempt:tiles', target, text: 'run out of', method: 'tiles', assisted: false, createdAt: NOW });
  const restored = (await engine()).value;
  await restored.restore(await value.backup());
  assert.deepEqual(restored.user.attempts[0].answer, { text: 'run out of', method: 'tiles', outcome: 'assisted' });
  const [review] = restored.user.reviews;
  assert.equal(review.repetitions, 0);
  assert.equal(Date.parse(review.dueAt) - Date.parse(NOW), 600_000);
  await restored.wordTest({ id: 'attempt:independent', target, text: 'run out of', assisted: false, createdAt: review.dueAt });
  assert.equal(restored.user.reviews[0].intervalDays, 1);
});

test('phrase practice prioritises due, unseen, then oldest attempts at the current revision', () => {
  const targets = ['recent', 'new', 'old', 'due'].map(id => ({ ...senseTarget, id: 'phrase:' + id }));
  const state = scheduleReview(emptyUserState(), targets[3], 'Again', new Date(Date.parse(NOW) - 700_000));
  state.attempts = [attempt('a:1', targets[0]), attempt('a:2', { ...targets[1], revision: 2 }),
    { ...attempt('a:3', targets[2]), createdAt: '2026-10-01T10:00:00Z' }];
  assert.deepEqual(phraseQueue(targets, state, Date.parse(NOW)), [targets[3], targets[1], targets[2], targets[0]]);
});

test('meaning selection saves the chosen definition, not a spelling failure, across restart', async () => {
  const { value, io, bundled } = await engine();
  const input = { id: 'attempt:meaning', target: senseTarget, choiceId: 'different:sense', choice: 'A different meaning.', createdAt: NOW };
  await value.meaningTest(input);
  await value.meaningTest(input);
  assert.equal(value.user.attempts.length, 1);
  assert.equal(value.user.attempts[0].kind, 'recall');
  assert.equal(value.user.attempts[0].score, 0);
  assert.deepEqual(value.user.mistakes[0].attemptIds, [input.id]);
  assert.deepEqual(value.user.attempts[0].answer, { choice: input.choice, choiceId: input.choiceId });
  const reopened = new StudyEngine(io, bundled);
  await reopened.initialize();
  assert.deepEqual(reopened.user, value.user);
  const restored = (await engine()).value;
  await restored.restore(await reopened.backup());
  assert.deepEqual(restored.user, value.user);
});

test('recognition and immediate copying never count as unaided spelling or two new words', async () => {
  const { value } = await engine();
  await value.meaningTest({ id: 'attempt:match', target: senseTarget, choiceId: senseTarget.id, choice: 'Dependent on something.', createdAt: NOW });
  assert.equal(value.user.attempts[0].score, 1);
  assert.equal(value.user.mistakes.length, 0);
  const first = value.user.reviews[0];
  assert.equal(Date.parse(first.dueAt) - Date.parse(NOW), 600_000);
  assert.equal(first.repetitions, 0);
  await value.wordTest({ id: 'attempt:copy', target: senseTarget, text: 'contingent', assisted: true, createdAt: NOW });
  assert.deepEqual(value.user.reviews, [first]);
  assert.equal(newSensesToday(value.user, new Date(NOW)), 1);
  await value.wordTest({ id: 'attempt:recall', target: senseTarget, text: 'contingent', assisted: false, createdAt: first.dueAt });
  assert.equal(value.user.reviews[0].intervalDays, 1);
});

test('an explicit reveal is recorded separately and a failed commit is safe to retry', async () => {
  const { value, io } = await engine();
  const input = { id: 'attempt:reveal', target: senseTarget, choiceId: null, choice: null, createdAt: NOW };
  io.failNextWrite = true;
  await assert.rejects(value.meaningTest(input));
  assert.equal(value.user.attempts.length, 0);
  await value.meaningTest(input);
  assert.equal(value.user.mistakes.length, 1);
  assert.equal(value.user.attempts[0].kind, 'recall');
  assert.deepEqual(value.user.attempts[0].answer, { choice: null, choiceId: null });
});

test('automatic word outcomes and schedules survive restart and backup restore', async () => {
  const { value, io, bundled } = await engine();
  const input = {
    id: 'attempt:auto',
    target: senseTarget,
    text: 'contingent',
    assisted: false,
    createdAt: NOW,
  };
  await value.wordTest(input);
  await value.wordTest(input);
  assert.equal(value.user.attempts.length, 1);
  assert.equal(value.user.reviews[0].intervalDays, 1);
  const reopened = new StudyEngine(io, bundled);
  await reopened.initialize();
  assert.deepEqual(reopened.user, value.user);
  const restored = (await engine()).value;
  await restored.restore(await reopened.backup());
  assert.deepEqual(restored.user.attempts[0].answer, { text: 'contingent', outcome: 'recalled' });
  assert.deepEqual(restored.user.reviews, value.user.reviews);
});
function questionRevision(revision = 2): ContentPack {
  const q = structuredClone(basePack().questions![0]);
  q.revision = revision;
  q.explanation += ` Revision ${revision}: check the stated condition.`;
  return {
    schemaVersion: 1,
    packId: `updates:q${revision}`,
    packVersion: 1,
    createdAt: NOW,
    requires: [{ packId: 'example:base', minVersion: 1 }],
    sources: [],
    questions: [q],
  };
}

test('backup omits bundled alias bytes when an update advances the same package ID', async () => {
  const original = bundle();
  // A sharded distribution registers its master identity without shipping its monolithic file.
  const sharded: BundleAccess = { index: original.index, pack: async () => null };
  const { value } = await engine(new MemoryIO(), sharded);
  const update = questionRevision();
  update.packId = 'example:base';
  update.packVersion = 2;
  update.requires = [];
  await value.import(update);
  const backup = await value.backup();
  assert.deepEqual(
    backup.packs.map((p) => p.packVersion),
    [2],
  );
  const restored = await engine(new MemoryIO(), sharded);
  await restored.value.restore(backup);
  assert.equal((await restored.value.question(update.questions![0].id))?.revision, 2);
});

test('mobile initializes bundled content offline and persists notes across a fresh engine', async () => {
  const { value, io, bundled } = await engine();
  assert.equal(value.words.length, 1);
  assert.equal(value.questions.length, 22);
  assert.equal((await value.word('example:contingent'))?.headword, 'contingent');
  assert.deepEqual(value.user, { ...emptyUserState(), profile: value.user.profile });
  assert.ok(value.user.profile?.id.startsWith('learner:'));
  await value.note(note());
  const restarted = await engine(io, bundled);
  assert.deepEqual(restarted.value.user.notes, [note()]);
  assert.equal(restarted.value.recovered, false);
});

test('optional undefined fields do not invalidate an otherwise valid snapshot on disk', async () => {
  const { value, io, bundled } = await engine();
  const standalone = note('note:without-target', null);
  await value.note({ ...standalone, target: undefined });
  const restarted = (await engine(io, bundled)).value;
  assert.equal(restarted.recovered, false);
  assert.deepEqual(restarted.user.notes, [standalone]);
});

test('number entries disappear from Words while old notes and sense targets remain intact', async () => {
  const pack = basePack();
  const word = structuredClone(pack.vocabulary![0]);
  word.id = 'example:numeric'; word.headword = '101st';
  word.senses = word.senses.map(s => ({ ...s, id: 'example:numeric-sense' }));
  pack.vocabulary!.push(word);
  const { value, io, bundled } = await engine(new MemoryIO(), bundle(pack));
  const target: Target = { kind: 'sense', id: word.senses[0].id, revision: 1 };
  await value.note(note('note:old-numeric', target));
  const before = structuredClone(value.user);
  const reopened = await engine(io, bundled);
  assert.equal(reopened.value.searchWords('101st').length, 0);
  assert.equal(reopened.value.targetExists(target), true);
  assert.equal((await reopened.value.sense(target.id, 1))?.word.headword, '101st');
  assert.deepEqual(reopened.value.user, before);
});

test('new bundled topic revision preserves imported historical revisions and all user records', async () => {
  const original = basePack();
  const { value, io } = await engine(new MemoryIO(), bundle(original));
  const edited = structuredClone(original.vocabulary![0]);
  edited.revision = 2; edited.tags = ['TOPIC:business'];
  const increment: ContentPack = { schemaVersion: 1, packId: 'example:word-update', packVersion: 1, createdAt: NOW,
    requires: [{ packId: original.packId, minVersion: 1 }], sources: [], vocabulary: [edited] };
  await value.import(increment);
  const target: Target = { kind: 'sense', id: senseTarget.id, revision: 2 };
  await value.note(note('note:old-word-revision', target));
  await value.attempt(attempt('attempt:old-word-revision', target), 'Again');
  const before = structuredClone(value.user);
  const current = structuredClone(edited); current.revision = 3; current.tags = ['TOPIC:academic'];
  const replacement = { ...increment, packVersion: 2, vocabulary: [current] };
  const oldBundle = bundle(original);
  const base = await oldBundle.index(); const changed = planImport(base.catalog, replacement);
  const upgraded: BundleAccess = {
    index: async () => ({ ...base, catalog: changed.catalog, words: [{ id: current.id, headword: current.headword, tags: current.tags, ready: current.senses.map(s => s.id) }] }),
    pack: async file => file === changed.digest + '.json' ? replacement : oldBundle.pack(file),
  };
  const reopened = await engine(io, upgraded);
  assert.equal((await reopened.value.word(current.id))?.revision, 3);
  assert.equal(reopened.value.catalog.packs[increment.packId].version, 2);
  assert.equal(Object.keys(reopened.value.catalog.packs[increment.packId].versions).length, 2);
  assert.equal((await reopened.value.sense(senseTarget.id, 2))?.word.revision, 2);
  assert.equal((await reopened.value.sense(senseTarget.id, 1))?.word.revision, 1);
  assert.equal(reopened.value.searchWords('', '', false, Infinity, 'academic').length, 1);
  assert.equal(reopened.value.searchWords('', '', false, Infinity, 'business').length, 0);
  assert.deepEqual(reopened.value.user, before);
});

test('dictionary search handles case and filters without per-entry locale services', async () => {
  const { value } = await engine();
  const original = String.prototype.toLocaleLowerCase;
  String.prototype.toLocaleLowerCase = function () {
    throw new Error('Per-entry locale conversion blocks Android search');
  };
  try {
    assert.equal(value.searchWords('  CONTINGENT  ')[0].headword, 'contingent');
    assert.equal(value.searchWords('contingent', 'not-a-tag').length, 0);
    assert.equal(value.searchWords('no-such-headword').length, 0);
  } finally {
    String.prototype.toLocaleLowerCase = original;
  }
});

test('practice drafts resume, submit atomically once, and retain identity through restore', async () => {
  const { value, io, bundled } = await engine();
  const sessionId = await value.startPractice(
    2,
    value.questions.map((q) => q.id),
  );
  await assert.rejects(
    value.startPractice(
      1,
      value.questions.map((q) => q.id),
    ),
    /unfinished/,
  );
  const item = value.user.practiceSessions![0].items[0];
  const i = item.question.interaction;
  const answer =
    i.kind === 'choice'
      ? i.correctIds
      : i.kind === 'ordering'
        ? i.correctOrder
        : i.kind === 'text'
          ? Object.fromEntries(i.fields.map((f) => [f.id, f.accepted[0]]))
          : Object.fromEntries(i.pairs.map((p) => [p.promptId, p.optionId]));
  await value.savePracticeAnswer(sessionId, 0, answer);
  assert.equal(value.user.attempts.length, 0);
  const restarted = (await engine(io, bundled)).value;
  assert.deepEqual(restarted.user.practiceSessions, value.user.practiceSessions);
  const before = structuredClone(restarted.user);
  io.failNextWrite = true;
  await assert.rejects(restarted.submitPractice(sessionId), /disk full/);
  assert.deepEqual(restarted.user, before);
  await restarted.submitPractice(sessionId);
  const submitted = structuredClone(restarted.user);
  await restarted.submitPractice(sessionId);
  assert.deepEqual(restarted.user, submitted);
  assert.deepEqual(sessionSummary(submitted.practiceSessions![0]), {
    total: 2,
    correct: 1,
    incorrect: 0,
    unanswered: 1,
    accuracy: 50,
  });
  await assert.rejects(restarted.savePracticeAnswer(sessionId, 0, []), /cannot be edited/);
  const restored = (await engine()).value;
  await restored.restore(await restarted.backup());
  assert.deepEqual(restored.user, restarted.user);
});

test('old saves gain a persistent identity without changing notes or attempts', async () => {
  const { value, io, bundled } = await engine();
  await value.note(note());
  await value.updateUser((user) => {
    const next = { ...user };
    delete next.profile;
    return next;
  });
  const old = structuredClone(value.user);
  const migrated = (await engine(io, bundled)).value;
  assert.ok(migrated.user.profile?.id);
  assert.deepEqual({ ...migrated.user, profile: undefined }, { ...old, profile: undefined });
  const again = (await engine(io, bundled)).value;
  assert.deepEqual(again.user, migrated.user);
});

test('typing a draft journals only the active answers and recovers the last complete edit', async () => {
  const { value, io, bundled } = await engine();
  const session = await value.startPractice(value.questions.length, value.questions.map(q => q.id));
  const initialPath = io.writes.at(-1)!;
  const initial = io.files.get(initialPath)!;
  await value.savePracticeAnswer(session, 0, ['option:1']);
  const compact = io.files.get(io.writes.at(-1)!)!;
  assert.ok(compact.length < initial.length / 10);
  assert.equal(io.files.get(initialPath), initial);
  io.failNextWrite = true;
  await assert.rejects(value.savePracticeAnswer(session, 0, ['option:2']), /disk full/);
  assert.deepEqual(value.user.practiceSessions![0].items[0].answer, ['option:1']);
  await value.savePracticeAnswer(session, 0, ['option:3']);
  io.files.set(io.writes.at(-1)!, '{');
  const restarted = (await engine(io, bundled)).value;
  assert.equal(restarted.recovered, true);
  assert.deepEqual(restarted.user.practiceSessions![0].items[0].answer, ['option:1']);
  await restarted.note(note());
  await restarted.savePracticeAnswer(session, 0, ['option:4']);
  const checkpoint = await restarted.backup();
  await restarted.savePracticeAnswer(session, 0, ['option:5']);
  await restarted.restore(checkpoint);
  const restored = (await engine(io, bundled)).value;
  assert.deepEqual(restored.user, checkpoint.user);
  assert.deepEqual(restored.user.practiceSessions![0].items[0].answer, ['option:4']);
});

test('a backup includes preceding study writes and a later edit survives a concurrent restore', async () => {
  const { value, io, bundled } = await engine();
  const studying = value.wordTest({ id: 'attempt:queued', target: senseTarget, text: 'contingent', assisted: false, createdAt: NOW });
  const saved = await value.backup();
  await studying;
  assert.equal(saved.user.attempts[0].id, 'attempt:queued');
  saved.packs.push(questionRevision());
  const restoring = value.restore(saved);
  const later = value.note(note('note:after-restore'));
  await Promise.all([restoring, later]);
  const restarted = (await engine(io, bundled)).value;
  assert.equal(restarted.user.notes[0].id, 'note:after-restore');
  assert.equal((await restarted.question(questionTarget.id))?.revision, 2);
});

test('draft recovery follows the valid user checkpoint even when the two newest slots belong to different saves', async () => {
  const { value, io, bundled } = await engine();
  const session = await value.startPractice(1, [questionTarget.id]);
  await value.savePracticeAnswer(session, 0, ['option:1']);
  await value.note(note('note:checkpoint'));
  const damaged = io.writes.at(-1)!;
  await value.savePracticeAnswer(session, 0, ['option:2']);
  io.files.set(damaged, 'truncated');
  const recovered = (await engine(io, bundled)).value;
  assert.equal(recovered.recovered, true);
  assert.deepEqual(recovered.user.practiceSessions![0].items[0].answer, ['option:1']);
  await recovered.note(note('note:after-recovery'));
  const restarted = (await engine(io, bundled)).value;
  assert.deepEqual(restarted.user.practiceSessions![0].items[0].answer, ['option:1']);
});

test('an old backup restores missing historical revisions without replacing newer content', async () => {
  const old = (await engine()).value;
  const previous = questionRevision(2);
  previous.packId = 'updates:history';
  previous.questions![0].title = 'Two';
  await old.import(previous);
  await old.note(note('note:revision-two', { ...questionTarget, revision: 2 }));
  const saved = await old.backup();
  const current = questionRevision(3);
  current.packId = previous.packId;
  current.packVersion = 2;
  current.questions![0].title = 'Three';
  const base = bundle();
  const index = await base.index();
  const updated = planImport(index.catalog, current);
  index.catalog = updated.catalog;
  index.questions.find(q => q.id === questionTarget.id)!.title = 'Three';
  const upgraded = {
    index: async () => index,
    pack: async (file: string) => file === updated.digest + '.json' ? current : base.pack(file),
  };
  const { value, io } = await engine(new MemoryIO(), upgraded);
  await assert.rejects(value.import(previous), /older pack/);
  await value.restore(saved);
  const restarted = (await engine(io, upgraded)).value;
  assert.equal((await restarted.question(questionTarget.id, 2))?.title, 'Two');
  assert.equal((await restarted.question(questionTarget.id))?.title, 'Three');
  assert.equal(restarted.questions.find(q => q.id === questionTarget.id)?.title, 'Three');
  assert.equal(restarted.catalog.packs[current.packId].version, 2);
  assert.equal(restarted.targetExists(restarted.user.notes[0].target!), true);
  assert.deepEqual((await restarted.backup()).packs, [previous]);
});

test('restoring an already registered package recovers a previously skipped historical revision', async () => {
  const old = (await engine()).value;
  const previous = questionRevision(2);
  await old.import(previous);
  await old.note(note('note:historical', { ...questionTarget, revision: 2 }));
  const saved = await old.backup();
  const { value, io, bundled } = await engine();
  await value.import(questionRevision(3));
  assert.equal((await value.import(previous)).skipped, 1);
  assert.equal(await value.question(questionTarget.id, 2), null);
  await value.restore(saved);
  const reopened = (await engine(io, bundled)).value;
  assert.equal((await reopened.question(questionTarget.id))?.revision, 3);
  assert.equal((await reopened.question(questionTarget.id, 2))?.revision, 2);
  assert.equal(reopened.targetExists(reopened.user.notes[0].target!), true);
});

test('restore refuses absent notebook targets and publishes no partial catalog on a write failure', async () => {
  const { value, io, bundled } = await engine();
  await value.note(note('note:original'));
  const saved = await value.backup();
  saved.user.notes[0].target = { ...questionTarget, revision: 9 };
  saved.packs = [questionRevision(2), questionRevision(3)];
  const before = io.writes.length;
  await assert.rejects(value.restore(saved), /missing content/);
  assert.equal(io.writes.length, before);
  saved.user.notes[0].target = { ...questionTarget, revision: 2 };
  const write = io.write.bind(io);
  let files = 0;
  io.write = async (path, content) => {
    if (path.startsWith('packs/') && ++files === 2) throw new Error('disk full');
    return write(path, content);
  };
  await assert.rejects(value.restore(saved), /disk full/);
  const reopened = (await engine(io, bundled)).value;
  assert.equal((await reopened.question(questionTarget.id))?.revision, 1);
  assert.deepEqual(reopened.user.notes, [note('note:original')]);
  await reopened.restore(saved);
  assert.equal((await reopened.question(questionTarget.id))?.revision, 3);
  assert.deepEqual(reopened.user.notes, saved.user.notes);
});

test('concurrent bundled lookups bypass a damaged local duplicate and read the asset once', async () => {
  const io = new MemoryIO();
  const shipped = bundle();
  const index = await shipped.index();
  const file = index.catalog.entities.questions[questionTarget.id][1].file;
  io.files.set('packs/' + file, '{');
  const read = io.read.bind(io);
  let packReads = 0, assetReads = 0;
  io.read = async path => {
    if (path.startsWith('packs/')) packReads++;
    return read(path);
  };
  const { value } = await engine(io, {
    index: async () => index,
    pack: async key => { assetReads++; return shipped.pack(key); },
  });
  const [question, word] = await Promise.all([value.question(questionTarget.id), value.word('example:contingent')]);
  assert.equal(question?.revision, 1);
  assert.equal(word?.headword, 'contingent');
  assert.equal(assetReads, 1);
  assert.equal(packReads, 0);
  await value.import(questionRevision());
  assert.equal((await value.question(questionTarget.id))?.revision, 2);
  assert.equal(packReads, 1);
});

test('an unreadable asset falls back to a verified local copy and preserves the original error if missing', async () => {
  const { value, io } = await engine(new MemoryIO(), {
    index: bundle().index,
    pack: async () => { throw new Error('Asset read timed out'); },
  });
  const path = 'packs/' + value.catalog.entities.questions[questionTarget.id][1].file;
  await assert.rejects(value.question(questionTarget.id), /Asset read timed out/);
  io.files.set(path, '{');
  await assert.rejects(value.question(questionTarget.id), /damaged/);
  io.files.set(path, JSON.stringify(questionRevision()));
  await assert.rejects(value.question(questionTarget.id), /damaged/);
  io.files.set(path, JSON.stringify(basePack()));
  assert.equal((await value.question(questionTarget.id))?.revision, 1);
});

test('a reimport repairs a damaged package without duplicating it or changing user progress', async () => {
  const { value, io, bundled } = await engine();
  const pack = questionRevision();
  await value.import(pack);
  await value.note(note('note:repair', { ...questionTarget, revision: 2 }));
  const file = 'packs/' + value.catalog.entities.questions[questionTarget.id][2].file;
  io.files.set(file, '{}');
  const reopened = (await engine(io, bundled)).value;
  await assert.rejects(reopened.question(questionTarget.id), /damaged/);
  assert.equal((await reopened.import(pack)).duplicate, true);
  assert.equal((await reopened.question(questionTarget.id))?.revision, 2);
  assert.deepEqual(reopened.user, value.user);
  assert.equal((await reopened.backup()).packs.length, 1);
});

test('v1.3.1 gzip imports and older plain JSON coexist and survive a backup round trip', async () => {
  const legacy = await engine();
  const first = questionRevision(2);
  const second = questionRevision(3);
  await legacy.value.importMany([first, second]);
  await legacy.value.note(note('note:pinned', { ...questionTarget, revision: 2 }));
  const io = new BinaryIO();
  io.files = new Map(legacy.io.files);
  const file = 'packs/' + hash(second) + '.json';
  const encoded = encodeResource(second);
  assert.ok(io.files.delete(file));
  io.files.set(file + '.meta.json', JSON.stringify(encoded.descriptor));
  io.binary.set(file + '.gz', encoded.bytes);
  const { value } = await engine(io);
  assert.equal((await value.question(questionTarget.id))?.revision, 3);
  assert.equal((await value.question(questionTarget.id, 2))?.revision, 2);
  const backup = await value.backup();
  assert.deepEqual(backup.packs, [first, second]);
  const restoredIO = new BinaryIO();
  await (await engine(restoredIO)).value.restore(backup);
  for (const pack of backup.packs) {
    const path = 'packs/' + hash(pack) + '.json';
    assert.ok(restoredIO.files.has(path + '.meta.json'));
    assert.ok(restoredIO.binary.has(path + '.gz'));
    assert.equal(restoredIO.files.has(path), false);
  }
  const restarted = (await engine(restoredIO)).value;
  assert.deepEqual(restarted.user, legacy.value.user);
  assert.deepEqual((await restarted.backup()).packs, backup.packs);
});

test('gzip imports reject swapped content, repair from the original and accept a valid JSON fallback', async () => {
  const io = new BinaryIO();
  const { value } = await engine(io);
  const pack = questionRevision();
  const path = 'packs/' + hash(pack) + '.json';
  await value.import(pack);
  await value.note(note('note:restore', { ...questionTarget, revision: 2 }));
  // The swapped bytes match their own descriptor, but not the catalog digest.
  const swapped = encodeResource(questionRevision(3));
  io.files.set(path + '.meta.json', JSON.stringify(swapped.descriptor));
  io.binary.set(path + '.gz', swapped.bytes);
  const reopened = (await engine(io)).value;
  await assert.rejects(reopened.question(questionTarget.id), /damaged/);
  assert.equal((await reopened.import(pack)).duplicate, true);
  assert.equal((await reopened.question(questionTarget.id))?.revision, 2);
  assert.deepEqual(reopened.user, value.user);
  const writes = io.writes.length;
  assert.equal((await reopened.import(pack)).duplicate, true);
  assert.equal(io.writes.length, writes);
  io.binary.delete(path + '.gz');
  io.files.set(path, JSON.stringify(pack));
  assert.deepEqual((await (await engine(io)).value.backup()).packs, [pack]);
});

test('interruption between gzip and descriptor writes never publishes a broken revision', async () => {
  const io = new BinaryIO();
  const { value } = await engine(io);
  await value.note(note());
  const pack = questionRevision();
  io.failNextWrite = true;
  await assert.rejects(value.import(pack), /disk full/);
  assert.equal(io.binary.size, 1);
  assert.equal((await value.question(questionTarget.id))?.revision, 1);
  const reopened = (await engine(io)).value;
  assert.deepEqual(reopened.user, value.user);
  assert.deepEqual((await reopened.backup()).packs, []);
  await reopened.import(pack);
  assert.equal((await reopened.question(questionTarget.id))?.revision, 2);
});

test('restore uses the validated backup even if the preview changes while waiting', async () => {
  const original = (await engine()).value;
  await original.import(questionRevision());
  await original.note(note());
  const preview = await original.backup();
  const restored = (await engine()).value;
  const writing = restored.restore(preview);
  preview.packs.length = 0;
  preview.user.notes.length = 0;
  await writing;
  assert.deepEqual(restored.user, original.user);
  assert.equal((await restored.question(questionTarget.id))?.revision, 2);
});

test('a multi-file import publishes one catalog only after the final package is saved', async () => {
  const { value, io, bundled } = await engine();
  const first = questionRevision(2);
  const second = questionRevision(3);
  second.requires.push({ packId: first.packId, minVersion: 1 });
  const start = io.writes.length;
  await assert.rejects(value.importMany([second, first]), /Missing dependency/);
  assert.equal(io.writes.length, start);
  const write = io.write.bind(io);
  let files = 0;
  io.write = async (path, content) => {
    if (path.startsWith('packs/') && ++files === 2) throw new Error('write interrupted');
    return write(path, content);
  };
  await value.note(note());
  await assert.rejects(value.importMany([first, second]), /write interrupted/);
  assert.equal((await value.question(questionTarget.id))?.revision, 1);
  const recovered = (await engine(io, bundled)).value;
  assert.equal((await recovered.question(questionTarget.id))?.revision, 1);
  assert.equal((await recovered.importMany([first, second])).updated, 2);
  const reopened = (await engine(io, bundled)).value;
  assert.equal((await reopened.question(questionTarget.id))?.revision, 3);
  assert.equal((await reopened.question(questionTarget.id, 2))?.revision, 2);
  assert.deepEqual(reopened.user.notes, [note()]);
  assert.equal((await reopened.importMany([first, second])).duplicate, true);
  assert.equal(io.writes.filter(path => path.startsWith('content-')).length, 1);
});

test('submitted set snapshots remain readable after content updates', async () => {
  const { value } = await engine();
  const sid = await value.startPractice(1, [questionTarget.id]);
  const snapshot = structuredClone(value.user.practiceSessions![0].items[0].question);
  await value.import(questionRevision());
  assert.equal((await value.question(questionTarget.id))?.revision, 2);
  assert.deepEqual(value.user.practiceSessions![0].items[0].question, snapshot);
  await value.submitPractice(sid);
  assert.deepEqual(sessionSummary(value.user.practiceSessions![0]), {
    total: 1,
    correct: 0,
    incorrect: 0,
    unanswered: 1,
    accuracy: 0,
  });
  assert.equal(value.user.attempts.length, 0);
});

test('mobile wrong answers and notes stay pinned to old revisions after import and restart', async () => {
  const { value, io, bundled } = await engine();
  await value.attempt(attempt(), 'Again');
  await value.note(note());
  const beforeUser = structuredClone(value.user);
  const result = await value.import(questionRevision());
  assert.equal(result.updated, 1);
  assert.deepEqual(value.user, beforeUser);
  const restarted = (await engine(io, bundled)).value;
  assert.equal((await restarted.question(questionTarget.id))?.revision, 2);
  assert.equal((await restarted.question(questionTarget.id, 1))?.revision, 1);
  assert.equal(
    (await restarted.question(questionTarget.id, 1))?.explanation,
    basePack().questions![0].explanation,
  );
  assert.deepEqual(restarted.user.mistakes[0].target, questionTarget);
  assert.deepEqual(restarted.user.notes[0].target, questionTarget);
  assert.deepEqual(restarted.user.attempts[0].target, questionTarget);
  assert.equal(restarted.targetExists(questionTarget), true);
  assert.equal(restarted.targetExists({ ...questionTarget, revision: 2 }), true);
  assert.equal(restarted.targetExists({ ...questionTarget, revision: 3 }), false);
});

test('mobile recovers the previous user slot if the newest slot is truncated', async () => {
  const { value, io, bundled } = await engine();
  await value.note(note('note:first')); // sequence 2; identity was saved first
  await value.note(note('note:second')); // sequence 3, slot 1
  io.files.set('user-1.json', '{"sequence":3,"checksum":');
  const restarted = (await engine(io, bundled)).value;
  assert.equal(restarted.recovered, true);
  assert.deepEqual(
    restarted.user.notes.map((n) => n.id),
    ['note:first'],
  );
  await restarted.note(note('note:recovered'));
  const healthy = (await engine(io, bundled)).value;
  assert.equal(healthy.recovered, false);
  assert.deepEqual(
    healthy.user.notes.map((n) => n.id),
    ['note:first', 'note:recovered'],
  );
});

test('mobile refuses to silently reset user data when both slots are corrupt', async () => {
  const { value, io, bundled } = await engine();
  await value.note(note());
  io.files.set('user-0.json', 'bad');
  io.files.set('user-1.json', 'also bad');
  const writes = io.writes.length;
  await assert.rejects(engine(io, bundled), /Both user snapshots are damaged/);
  assert.equal(io.writes.length, writes);
});

test('mobile user-write failure leaves in-memory and persisted state unchanged', async () => {
  const { value, io, bundled } = await engine();
  await value.note(note());
  const before = structuredClone(value.user);
  io.failNextWrite = true;
  await assert.rejects(value.attempt(attempt(), 'Again'), /disk full/);
  assert.deepEqual(value.user, before);
  assert.deepEqual((await engine(io, bundled)).value.user, before);
  // The serialized write queue remains usable after a failed transaction.
  await value.attempt(attempt(), 'Again');
  assert.equal(value.user.attempts.length, 1);
});

test('mobile duplicate attempt IDs do not reschedule a review or multiply mistakes', async () => {
  const { value } = await engine();
  const first = attempt();
  await value.attempt(first, 'Again');
  const before = structuredClone(value.user);
  await value.attempt(first, 'Easy');
  assert.deepEqual(value.user, before);
  await assert.rejects(value.attempt({ ...first, score: 1 }, 'Good'), /conflict/);
  assert.deepEqual(value.user, before);
});

test('mobile backup restores imported packages, notebook, mistakes and scheduling', async () => {
  const original = (await engine()).value;
  await original.import(questionRevision());
  await original.note(note());
  await original.note(note('note:standalone', null));
  await original.attempt(attempt(), 'Again');
  const backup = await original.backup();
  assert.equal(backup.packs.length, 1);
  assert.equal(backup.packs[0].packId, 'updates:q2');
  const { value: restored, io, bundled } = await engine();
  await restored.restore(backup);
  assert.deepEqual(restored.user, original.user);
  assert.equal((await restored.question(questionTarget.id))?.revision, 2);
  assert.equal((await restored.question(questionTarget.id, 1))?.revision, 1);
  const restarted = (await engine(io, bundled)).value;
  assert.deepEqual(restarted.user, original.user);
  assert.equal((await restarted.question(questionTarget.id))?.revision, 2);
  assert.equal((await restarted.import(questionRevision())).duplicate, true);
});

test('mobile validates a backup before committing imported content or replacing notes', async () => {
  const { value, io } = await engine();
  await value.note(note());
  const savedUser = structuredClone(value.user);
  const savedCatalog = structuredClone(value.catalog);
  const malformed = await value.backup();
  malformed.packs = [questionRevision()];
  malformed.packs[0].questions![0].passageId = 'missing:passage';
  const writes = io.writes.length;
  await assert.rejects(value.restore(malformed), /missing passage/);
  assert.deepEqual(value.user, savedUser);
  assert.deepEqual(value.catalog, savedCatalog);
  assert.equal(io.writes.length, writes);
});

test('mobile content slot recovery keeps the last complete question revision', async () => {
  const { value, io, bundled } = await engine();
  await value.import(questionRevision(2));
  await value.import(questionRevision(3));
  io.files.set('content-0.json', '{"sequence":2');
  const restarted = (await engine(io, bundled)).value;
  assert.equal(restarted.recovered, true);
  assert.equal((await restarted.question(questionTarget.id))?.revision, 2);
  assert.equal((await restarted.question(questionTarget.id, 1))?.revision, 1);
  assert.equal(restarted.targetExists({ ...questionTarget, revision: 3 }), false);
});

test('mobile backup restores interleaved package-version dependencies', async () => {
  const original = (await engine()).value;
  const first = questionRevision(2);
  first.packId = 'updates:series';
  await original.import(first);
  const dependent = questionRevision(2);
  dependent.packId = 'updates:dependent';
  dependent.questions![0].id = 'updates:extra-question';
  dependent.requires = [{ packId: first.packId, minVersion: 1 }];
  await original.import(dependent);
  const nextVersion = questionRevision(3);
  nextVersion.packId = first.packId;
  nextVersion.packVersion = 2;
  nextVersion.requires = [{ packId: dependent.packId, minVersion: 1 }];
  await original.import(nextVersion);
  const backup = await original.backup();
  const restored = (await engine()).value;
  await restored.restore(backup);
  assert.equal((await restored.question(questionTarget.id))?.revision, 3);
  assert.equal((await restored.question('updates:extra-question'))?.revision, 2);
});

test('mobile target checks distinguish target kind, unknown revisions and historical senses', async () => {
  const { value } = await engine();
  assert.equal(value.targetExists(senseTarget), true);
  assert.equal(value.targetExists({ ...senseTarget, revision: 9 }), false);
  assert.equal(value.targetExists({ ...questionTarget, kind: 'sense' }), false);
  assert.equal(value.targetExists({ ...senseTarget, kind: 'question' }), false);
  const word = structuredClone(basePack().vocabulary![0]);
  word.revision = 2;
  word.senses = [{ ...word.senses[0], id: 'example:replacement-sense' }];
  await value.import({
    schemaVersion: 1,
    packId: 'updates:word2',
    packVersion: 1,
    createdAt: NOW,
    requires: [{ packId: 'example:base', minVersion: 1 }],
    sources: [],
    vocabulary: [word],
  });
  assert.equal(value.targetExists(senseTarget), true);
  assert.equal(value.targetExists({ ...senseTarget, revision: 2 }), false);
  assert.equal((await value.sense(senseTarget.id, 1))?.word.revision, 1);
  assert.equal(await value.sense(senseTarget.id, 2), null);
  await assert.rejects(
    value.attempt(attempt('attempt:unknown', { ...questionTarget, revision: 9 }), 'Good'),
    /unavailable/,
  );
});

test('reference vocabulary remains searchable but is excluded from ready-only learning', async () => {
  const pack = basePack();
  const reference = structuredClone(pack.vocabulary![0]);
  reference.id = 'reference:abstruse';
  reference.headword = 'abstruse';
  reference.status = 'reference';
  reference.tags = ['GRE'];
  reference.senses[0].id = 'reference:abstruse-sense';
  reference.senses[0].status = 'reference';
  reference.senses[0].simpleDefinition = null;
  reference.senses[0].definition = 'Difficult to understand.';
  pack.vocabulary!.push(reference);
  const { value } = await engine(new MemoryIO(), bundle(pack));
  assert.equal(value.searchWords('ABSTRUSE').length, 1);
  assert.equal(value.searchWords('abstruse', '', true).length, 0);
  assert.equal(value.searchWords('', 'GRE').length, 1);
  assert.equal(value.searchWords('', '', true).length, 1);
  assert.equal((await value.sense('reference:abstruse-sense'))?.sense.status, 'reference');
});

test('SM-2 Again schedules ten minutes and Good schedules one then six days', () => {
  const now = new Date(NOW);
  let state = scheduleReview(emptyUserState(), senseTarget, 'Again', now);
  assert.equal(Date.parse(state.reviews[0].dueAt) - now.getTime(), 600000);
  assert.equal(state.reviews[0].repetitions, 0);
  state = scheduleReview(state, senseTarget, 'Good', now);
  assert.equal(state.reviews[0].intervalDays, 1);
  assert.equal(state.reviews[0].repetitions, 1);
  state = scheduleReview(state, senseTarget, 'Good', now);
  assert.equal(state.reviews[0].intervalDays, 6);
  assert.equal(state.reviews[0].repetitions, 2);
  assert.equal(dueReviews(state, now).length, 0);
  assert.equal(dueReviews(state, new Date(state.reviews[0].dueAt)).length, 1);
});

test('SM-2 Hard and Easy remain distinct and Again resets mature repetitions', () => {
  const now = new Date(NOW);
  const hard = scheduleReview(emptyUserState(), senseTarget, 'Hard', now);
  const easy = scheduleReview(emptyUserState(), senseTarget, 'Easy', now);
  assert.equal(hard.reviews[0].intervalDays, 1);
  assert.equal(easy.reviews[0].intervalDays, 4);
  assert.ok(hard.reviews[0].ease < easy.reviews[0].ease);
  const mature = scheduleReview(
    scheduleReview(emptyUserState(), senseTarget, 'Good', now),
    senseTarget,
    'Good',
    now,
  );
  assert.ok(
    scheduleReview(mature, senseTarget, 'Easy', now).reviews[0].intervalDays >
      scheduleReview(mature, senseTarget, 'Hard', now).reviews[0].intervalDays,
  );
  let forgotten = scheduleReview(mature, senseTarget, 'Again', now);
  for (let i = 0; i < 10; i++) forgotten = scheduleReview(forgotten, senseTarget, 'Again', now);
  assert.equal(forgotten.reviews[0].repetitions, 0);
  assert.equal(forgotten.reviews[0].ease, 1.3);
  assert.equal(forgotten.reviews[0].intervalDays, 10 / 1440);
});

test('daily word counts distinguish new senses from repeated reviews and questions', () => {
  // Local-day helpers are checked with a local Date so the host time zone cannot change the expectation.
  const today = new Date(2026, 10, 15, 12);
  const yesterday = new Date(2026, 10, 14, 12);
  const state: UserState = emptyUserState();
  state.attempts = [
    { ...attempt('attempt:old', senseTarget), createdAt: yesterday.toISOString() },
    { ...attempt('attempt:review', senseTarget), createdAt: today.toISOString() },
    {
      ...attempt('attempt:new', { ...senseTarget, id: 'sense:new' }),
      createdAt: today.toISOString(),
    },
    {
      ...attempt('attempt:repeat', { ...senseTarget, id: 'sense:new' }),
      createdAt: today.toISOString(),
    },
    { ...attempt('attempt:question'), createdAt: today.toISOString() },
  ];
  assert.equal(studiedToday(state, today), 2);
  assert.equal(newSensesToday(state, today), 1);
});

test('build-sorted bundled words and catalog are reused on cold start without copying', async () => {
  const bundled = bundle();
  const index = await bundled.index();
  index.wordsSorted = true;
  const value = new StudyEngine(new MemoryIO(), { index: async () => index, pack: bundled.pack });
  const progress: { phase: string; completed: number; total: number }[] = [];
  await value.initialize((item) => progress.push(item));
  assert.equal(value.words, index.words);
  assert.equal(value.catalog, index.catalog);
  assert.equal(progress.at(-1)?.phase, 'Ready');
  assert.ok(
    progress.some(
      (item) => item.phase === 'Preparing meanings' && item.completed === index.words.length,
    ),
  );
});

test('sorted index imports merge replacements and additions while keeping ready words first', async () => {
  const pack = basePack();
  const reference = (name: string) => {
    const word = structuredClone(pack.vocabulary![0]);
    word.id = `reference:${name}`;
    word.headword = name;
    word.status = 'reference';
    word.senses[0].id = `reference:${name}-sense`;
    word.senses[0].status = 'reference';
    word.senses[0].simpleDefinition = null;
    return word;
  };
  const alpha = reference('alpha');
  const zulu = reference('zulu');
  pack.vocabulary!.push(alpha, zulu);
  const bundled = bundle(pack);
  const index = await bundled.index();
  index.wordsSorted = true;
  const value = (await engine(new MemoryIO(), { index: async () => index, pack: bundled.pack }))
    .value;
  const beta = structuredClone(zulu);
  beta.revision = 2;
  beta.headword = 'beta';
  const extra = reference('aardvark');
  await value.import({
    schemaVersion: 1,
    packId: 'updates:sorted-words',
    packVersion: 1,
    createdAt: NOW,
    requires: [{ packId: 'example:base', minVersion: 1 }],
    sources: [],
    vocabulary: [beta, extra],
  });
  assert.deepEqual(
    value.words.map((word) => word.headword),
    ['contingent', 'aardvark', 'alpha', 'beta'],
  );
  assert.equal(value.words.filter((word) => word.id === zulu.id).length, 1);
  assert.equal((await value.word(zulu.id))?.headword, 'beta');
  assert.equal((await value.word(zulu.id, 1))?.headword, 'zulu');
});

test('large meaning indexes yield between batches and report actual completed counts', async () => {
  const bundled = bundle();
  const index = await bundled.index();
  index.wordsSorted = true;
  const template = Object.values(index.catalog.entities.vocabulary)[0];
  for (let number = 0; number < 4100; number++) {
    const wordId = `synthetic:word-${number}`;
    index.words.push({
      id: wordId,
      headword: `word${String(number).padStart(4, '0')}`,
      tags: [],
      ready: [],
    });
    const revisions = structuredClone(template);
    revisions[1].senseIds = [`synthetic:sense-${number}`];
    index.catalog.entities.vocabulary[wordId] = revisions;
  }
  let timerRan = false;
  const progress: number[] = [];
  const value = new StudyEngine(new MemoryIO(), { index: async () => index, pack: bundled.pack });
  await value.initialize((item) => {
    if (item.phase === 'Preparing meanings') {
      progress.push(item.completed);
      if (item.completed === 2000)
        setTimeout(() => {
          timerRan = true;
        }, 0);
      if (item.completed === 4000) assert.equal(timerRan, true);
    }
  });
  assert.deepEqual(progress, [2000, 4000, 4101]);
  assert.equal(
    value.targetExists({ kind: 'sense', id: 'synthetic:sense-4099', revision: 1 }),
    true,
  );
});

test('a fresh draft restores editable answers without overriding a checked question', async () => {
  const { value, io } = await engine();
  const id = await value.startPractice(2, [questionTarget.id, 'example:error-identification'], 'passage');
  const answers = value.user.practiceSessions![0].items.map(({ question }) => {
    assert.equal(question.interaction.kind, 'choice');
    return question.interaction.correctIds;
  });
  await value.savePracticeAnswer(id, 0, answers[0]);
  await value.checkPracticeItem(id, 0);
  await value.savePracticeAnswer(id, 1, answers[1]);
  const path = io.writes.at(-1)!;
  const journal = JSON.parse(io.files.get(path)!);
  journal.data.answers[0] = [];
  journal.checksum = hash(journal.data);
  io.files.set(path, JSON.stringify(journal));
  const restarted = (await engine(io)).value;
  assert.deepEqual(restarted.user.practiceSessions![0].items.map(item => item.answer), answers);
  await restarted.submitPractice(id);
  assert.equal(restarted.user.attempts.length, 2);
  assert.equal(sessionSummary(restarted.user.practiceSessions![0]).correct, 2);
});

test('a four-stage learning round resumes across restarts and backup restore', async () => {
  const { value, io, bundled } = await engine();
  await value.import(everyday);
  const [target] = senseTargets(value, value.words.filter(row => row.headword === 'run out of'));
  const { word, sense } = (await value.sense(target.id, target.revision))!;
  const answer = meaningOf(sense);
  const options = await value.learningChoices(word, sense.id);
  assert.ok(options.includes(answer));
  assert.equal(new Set(options).size, 4);
  const step = { id: 'step:first', target, stage: 'choice' as const, response: answer, createdAt: NOW };
  await value.learningStep(step);
  const restarted = (await engine(io, bundled)).value;
  await restarted.learningStep(step);
  assert.equal(restarted.user.attempts.length, 1);
  for (const stage of ['recognize', 'recall'] as const) {
    assert.equal(learningProgress(restarted.user, target), stage);
    await restarted.learningStep({ id: 'step:' + stage, target, stage, response: true, createdAt: NOW });
  }
  assert.equal(restarted.user.reviews.length, 0);
  const restored = (await engine()).value;
  await restored.restore(await restarted.backup());
  assert.equal(learningProgress(restored.user, target), 'spell');
  await restored.learningStep({
    id: 'step:last', target, stage: 'spell', response: word.headword, createdAt: NOW,
  });
  assert.equal(learningProgress(restored.user, target), 'complete');
  assert.equal(restored.user.reviews.length, 1);
  assert.equal(restored.user.attempts.length, 4);
});

test('single-question feedback is durable, locked, and not graded twice at round completion', async () => {
  const { value, io, bundled } = await engine();
  const sessionId = await value.startPractice(
    2,
    value.questions.map((q) => q.id),
  );
  const interaction = value.user.practiceSessions![0].items[0].question.interaction;
  const answer =
    interaction.kind === 'choice'
      ? interaction.correctIds
      : interaction.kind === 'ordering'
        ? interaction.correctOrder
        : interaction.kind === 'text'
          ? Object.fromEntries(interaction.fields.map((f) => [f.id, f.accepted[0]]))
          : Object.fromEntries(interaction.pairs.map((p) => [p.promptId, p.optionId]));
  await assert.rejects(value.checkPracticeItem(sessionId, 0), /Finish your answer/);
  await value.savePracticeAnswer(sessionId, 0, answer);
  const before = structuredClone(value.user);
  io.failNextWrite = true;
  await assert.rejects(value.checkPracticeItem(sessionId, 0), /disk full/);
  assert.deepEqual(value.user, before);
  await value.checkPracticeItem(sessionId, 0);
  assert.equal(value.user.attempts.length, 1);
  assert.equal(value.user.practiceSessions![0].submittedAt, undefined);
  const restarted = (await engine(io, bundled)).value;
  assert.deepEqual(restarted.user, value.user);
  await restarted.checkPracticeItem(sessionId, 0);
  await assert.rejects(restarted.savePracticeAnswer(sessionId, 0, []), /cannot be edited/);
  const restored = (await engine()).value;
  await restored.restore(await restarted.backup());
  assert.deepEqual(restored.user, restarted.user);
  const attempt = structuredClone(restarted.user.attempts[0]);
  await restarted.submitPractice(sessionId);
  assert.equal(restarted.user.attempts.length, 1);
  assert.deepEqual(restarted.user.attempts[0], attempt);
});
