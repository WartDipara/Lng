import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { questionTitle, shownInteraction, vocabularyCloze } from '../src/question-display.ts';
import { completeAnswer } from '../src/practice-session.ts';
import { emptyUserState, checkSpelling } from '../src/notebook.ts';
import type { ContentPack, Word, Sense } from '../src/types.ts';
import type { StudyEngine, WordRow } from '../mobile/engine.ts';
import { displayTopics } from '../src/vocabulary-topics.ts';
import { searchWords } from '../mobile/word-search.ts';
import { maskClue, spellingDiff } from '../mobile/spelling.ts';
import { studyPlan } from '../mobile/study-plan.ts';

const row = (headword: string, tags: string[] = [], ready = true): WordRow =>
  ({ id: headword, headword, tags, ready: ready ? [headword + '-sense'] : [] });
const questions = (JSON.parse(readFileSync(new URL('../data/starter.pack.json', import.meta.url), 'utf8')) as ContentPack).questions!;

test('search ranks exact, prefix and substring before limiting, and deduplicates after filtering', () => {
  const rows = [row('pineapple'), row('applesauce'), row('apple', [], false), row('apple', ['TOPIC:food']), row("don’t"), row('check-in')];
  assert.deepEqual(searchWords(rows, ' APPLE ', '', false, 2), [rows[2], rows[1]]);
  assert.deepEqual(searchWords(rows, 'apple', '', true, 1, 'food'), [rows[3]]);
  assert.deepEqual(searchWords(rows, "don't"), [rows[4]]);
  assert.deepEqual(searchWords(rows, 'check‑in'), [rows[5]]);
  assert.deepEqual(searchWords(rows, '', '', false, 0), []);
});

test('clues mask full words including inflections without accepting them as spellings', () => {
  const word = { headword: 'go', variants: [] } as unknown as Word;
  const sense = { exampleForms: ['went', 'going'] } as Sense;
  assert.equal(maskClue('GO, went, going. A goal and a mango.', word, sense), '_____, _____, _____. A goal and a mango.');
  assert.equal(checkSpelling('went', [word.headword, ...word.variants]), false);
});

test('spelling feedback marks only missing, extra and substituted characters', () => {
  const missed = (a: string, b: string) => spellingDiff(a, b).filter(p => p.missed).map(p => p.letter).join('');
  assert.equal(missed('aple', 'apple'), 'p');
  assert.equal(missed('apple', 'appple'), 'p');
  assert.equal(missed('Apple', 'apple'), '');
  assert.equal(missed('cat', 'cut'), 'u');
});

test('subject labels privilege explicitly classified topics over incidental word list membership', () => {
  assert.deepEqual(displayTopics('apple', ['TOPIC:academic', 'TOPIC:business', 'TOPIC:fitness', 'TOPIC:food']), ['food']);
  assert.deepEqual(displayTopics('tree', ['TOPIC:daily']), ['daily']);
});

test('plan respects topic settings, favours daily cards and never exceeds the daily budget', () => {
  const user = emptyUserState();
  user.settings.dailyNewLimit = 1;
  const words = [row('archive', ['TOPIC:work']), row('basic', ['TOPIC:daily'])];
  const vocabulary = Object.fromEntries(words.map(w => [w.id, { 2: { revision: 2, senseIds: w.ready } }]));
  const engine = { words, questions: [], user, catalog: { entities: { vocabulary } } } as unknown as StudyEngine;
  assert.deepEqual(studyPlan(engine).next, [{ kind: 'sense', id: 'basic-sense', revision: 2 }]);
  words.push(row('morning', ['TOPIC:daily', 'TOPIC:spoken']));
  vocabulary.morning = { 2: { revision: 2, senseIds: ['morning-sense'] } };
  assert.equal(studyPlan(engine).next[0].id, 'morning-sense');
  user.settings.selectedTags = ['TOPIC:work'];
  assert.deepEqual(studyPlan(engine).next, [{ kind: 'sense', id: 'archive-sense', revision: 2 }]);
  user.settings.dailyNewLimit = 0;
  assert.deepEqual(studyPlan(engine).next, []);
});

test('vocabulary quiz titles hide answers, shuffle stays stable on resume and preserves option IDs', () => {
  const quiz = questions.filter(vocabularyCloze);
  assert.equal(quiz.length, 40);
  let varied = 0;
  for (const q of quiz) {
    const original = structuredClone(q);
    const i = shownInteraction(q, 'resume');
    assert.deepEqual(i, shownInteraction(q, 'resume'));
    assert.ok(i.kind === 'choice' && q.interaction.kind === 'choice');
    const answer = i.options.find(o => o.id === i.correctIds[0])!.text;
    assert.ok(!questionTitle(q).toLowerCase().includes(answer.toLowerCase()));
    assert.deepEqual(i.options.map(o => o.id).sort(), q.interaction.options.map(o => o.id).sort());
    if (JSON.stringify(i) !== JSON.stringify(shownInteraction(q, 'new'))) varied++;
    assert.deepEqual(q, original);
  }
  assert.ok(varied > quiz.length / 2);
});
test('choosing only one of two answers remains visibly incomplete', () => {
  const q = questions.find(q => q.interaction.kind === 'choice' && q.interaction.multiple)!;
  const i = q.interaction;
  assert.ok(i.kind === 'choice');
  assert.equal(completeAnswer(q, [i.correctIds[0]]), false);
  assert.equal(completeAnswer(q, i.correctIds), true);
  assert.equal(completeAnswer(q, [i.correctIds[0], i.correctIds[0]]), false);
});
