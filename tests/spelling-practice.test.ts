import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ContentPack, Target } from '../src/types.ts';
import { emptyUserState, saveNote } from '../src/notebook.ts';
import { recordWordTest } from '../src/word-progress.ts';
import { phonetic } from '../mobile/phonetics.ts';
import { spellingClue, starredNote, toggleStar } from '../mobile/spelling.ts';

const pack = JSON.parse(readFileSync(new URL('../examples/vacancy.json', import.meta.url), 'utf8')) as ContentPack;
const word = pack.vocabulary![0];
const sense = word.senses[0];
const target: Target = { kind: 'sense', id: sense.id, revision: word.revision };
const now = '2026-12-12T09:30:00.000Z';

test('spelling presents a masked clue, with US IPA available on request', () => {
  assert.deepEqual(spellingClue(word, sense), { pos: 'n.', text: 'A job that someone can apply for.' });
  assert.equal(spellingClue(word, { ...sense, simpleDefinition: 'A vacancy for a teacher.' }).text, 'A _____ for a teacher.');
  assert.equal(phonetic('vacancy', 'n.'), '/ˈveɪ.kən.si/');
  assert.notEqual(phonetic('update', 'verb'), phonetic('update', 'noun'));
  assert.equal(phonetic('read', 'verb'), undefined);
});

test('star is searchable by tag, specific to this sense, and never deletes edited notes', () => {
  const note = toggleStar(undefined, target, word, sense, 'star:one', now)!;
  const state = saveNote(emptyUserState(), note);
  assert.deepEqual(starredNote(state.notes, target), note);
  assert.equal(starredNote(state.notes, { ...target, id: word.senses[1].id }), undefined);
  assert.equal(starredNote([{ ...note, id: 'note:custom' }], target), undefined);
  assert.equal(toggleStar(note, target, word, sense, '', now), null);
  const edited = { ...note, body: 'My own example', tags: ['starred', 'jobs'] };
  const remaining = toggleStar(edited, target, word, sense, '', now)!;
  assert.deepEqual(remaining.tags, ['jobs']);
  assert.equal(remaining.body, edited.body);
  assert.equal(starredNote([remaining], target), undefined);
});

test('using a hint or retrying a correction never counts as unaided recall', () => {
  const base = { id: 'attempt:1', target, createdAt: now, accepted: ['vacancy'], assisted: false };
  const miss = recordWordTest(emptyUserState(), { ...base, text: 'jjj' });
  assert.equal(miss.outcome, 'incorrect');
  const retry = recordWordTest(miss.state, { ...base, id: 'attempt:2', text: 'vacancy', assisted: true });
  assert.equal(retry.outcome, 'assisted');
  assert.deepEqual(retry.state.reviews, miss.state.reviews);
  assert.equal(retry.state.mistakes.length, 1);
  assert.deepEqual(retry.state.mistakes[0].attemptIds, ['attempt:1']);
});
