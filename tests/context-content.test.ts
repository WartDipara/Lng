import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { emptyCatalog, planImport } from '../src/catalog.ts';
import { grade } from '../src/grading.ts';
import type { ContentPack } from '../src/types.ts';
import { highlightParts } from '../mobile/highlight.ts';
import { courseLessons, tag } from '../mobile/lessons.ts';
import { exampleTerms } from '../mobile/spelling.ts';
import { phraseExample, tileBank } from '../mobile/phrase-builder.ts';

const read = (name: string): ContentPack =>
  JSON.parse(readFileSync(new URL('../data/' + name + '.pack.json', import.meta.url), 'utf8'));
const packs = ['context-everyday', 'context-academic'].map(read);

test('phrase tiles preserve repetitions without serving the answer in order', () => {
  const phrases = [...packs.flatMap(p => p.vocabulary!.map(w => w.headword)), 'day by day', 'so so'];
  for (const phrase of phrases) {
    for (const seed of [0, 0.15, 0.42, 0.78, 0.999]) {
      const words = phrase.split(' ');
      const tiles = tileBank(phrase, () => seed);
      assert.equal(tiles.length, words.length + 2);
      assert.ok(!tiles.some((_, i) => words.every((t, j) => tiles[i + j] === t)), phrase);
      assert.deepEqual(tiles.filter(t => words.includes(t)).sort(), words.sort());
    }
  }
});

test('all lesson phrases have usable masked clues and skip examples requiring a different tense', () => {
  for (const w of packs.flatMap(p => p.vocabulary!)) {
    const sense = w.senses[0];
    const text = phraseExample(w, sense);
    assert.ok(text && text.includes('_____'), w.headword);
    assert.ok(!text.toLowerCase().includes(w.headword), w.headword);
  }
  const w = packs[0].vocabulary!.find(w => w.headword === 'pick up')!;
  const s = { ...w.senses[0], examples: ['They picked up their keys.'], exampleForms: ['picked up'] };
  assert.equal(phraseExample(w, s), undefined);
  s.examples.push('Could you pick up the keys?');
  assert.equal(phraseExample(w, s), 'Could you _____ the keys?');
});

test('context packs import independently, coexist with the starter and replay unchanged', () => {
  let catalog = planImport(emptyCatalog(), read('starter')).catalog;
  for (const pack of packs) {
    assert.ok(planImport(emptyCatalog(), pack).changed);
    const result = planImport(catalog, pack);
    assert.ok(result.changed);
    assert.equal(result.counts.updated + result.counts.skipped, 0);
    catalog = result.catalog;
  }
  for (const pack of packs) assert.equal(planImport(catalog, pack).catalog, catalog);
});

test('each lesson pairs its phrases with one ordered reading and one numbered cloze', () => {
  const questions = packs.flatMap(p => p.questions!);
  const words = packs.flatMap(p => p.vocabulary!);
  const passages = new Map(packs.flatMap(p => p.passages!).map(p => [p.id, p]));
  const byId = new Map(questions.map(q => [q.id, q]));
  const cards = new Map(words.flatMap(word => word.senses.map(sense => [sense.id, { word, sense }] as const)));
  const lessons = courseLessons([...questions].reverse(), words.map(w => ({
    ...w, ready: w.senses.filter(s => s.status === 'ready').map(s => s.id),
  })));
  assert.ok(lessons.length);
  assert.equal(lessons.flatMap(l => l.phrases).length, words.length);
  assert.equal(lessons.flatMap(l => [...l.reading, ...l.cloze]).length, questions.length);
  assert.equal(new Set(words.map(w => w.headword.toLowerCase())).size, words.length);
  for (const lesson of lessons) {
    const senses = lesson.phrases.flatMap(w => w.ready).sort();
    const numbers = senses.map((_, i) => i + 1);
    assert.ok(senses.length && lesson.title && lesson.level, lesson.id);
    const articles = new Set<string>();
    for (const mode of ['reading', 'cloze'] as const) {
      const set = lesson[mode].map(id => byId.get(id)!);
      assert.deepEqual(set.map(q => Number(tag(q.tags, 'ORDER'))), numbers, lesson.id);
      assert.deepEqual(set.flatMap(q => q.senseIds).sort(), senses, lesson.id);
      const passage = passages.get(set[0].passageId!)!;
      articles.add(passage.id);
      const slots = passage.paragraphs.flatMap(p => [...p.text.matchAll(/\[\[(\d+)\]\]/g)].map(m => Number(m[1])));
      assert.deepEqual(slots, mode === 'reading' ? [] : numbers, passage.id);
      for (const [index, q] of set.entries()) {
        assert.equal(tag(q.tags, 'TITLE'), lesson.title, q.id);
        assert.equal(tag(q.tags, 'LEVEL'), lesson.level, q.id);
        assert.equal(tag(q.tags, 'MODE'), mode, q.id);
        assert.equal(q.passageId, passage.id, q.id);
        assert.equal(q.senseIds.length, 1, q.id);
        const { word, sense } = cards.get(q.senseIds[0])!;
        const hasPhrase = (text: string) => highlightParts(text, exampleTerms(word, sense)).some(p => p.highlighted);
        const evidence = passage.paragraphs.filter(p => q.evidenceParagraphIds.includes(p.id)).map(p => p.text);
        if (mode === 'reading') {
          assert.ok(sense.examples.every(hasPhrase), word.headword);
          assert.ok(evidence.some(hasPhrase), q.id);
        } else {
          const gap = '[[' + (index + 1) + ']]';
          const i = q.interaction;
          assert.ok(i.kind === 'choice' || i.kind === 'text', q.id);
          const answer = i.kind === 'choice' ? i.options.find(o => i.correctIds.includes(o.id))!.text : i.fields[0].accepted[0];
          const sentence = q.prompt.replace(i.kind === 'choice' ? '___' : '{{' + i.fields[0].id + '}}', gap);
          assert.ok(sentence.includes(gap) && evidence.some(text => text.includes(sentence)), q.id);
          assert.ok(!hasPhrase(sentence) && hasPhrase(sentence.replace(gap, answer)), q.id);
        }
      }
    }
    assert.equal(articles.size, 2, lesson.id);
  }
});

for (const pack of packs) test(pack.packId + ' grades distractors, word limits and accepted spellings', () => {
  for (const q of pack.questions!) {
    const i = q.interaction;
    assert.equal(grade(q, null).score, 0, q.id);
    if (i.kind === 'choice') {
      assert.equal(i.correctIds.length, 1, q.id);
      assert.equal(new Set(i.options.map(o => o.text.trim().toLowerCase())).size, i.options.length, q.id);
      for (const option of i.options) {
        assert.ok(q.optionExplanations?.[option.id]?.trim(), q.id);
        assert.equal(grade(q, [option.id]).score, Number(i.correctIds.includes(option.id)), q.id);
      }
    } else {
      assert.equal(i.kind, 'text', q.id);
      assert.equal(i.fields.length, 1, q.id);
      const field = i.fields[0];
      const limit = q.instructions.match(/\b(ONE|TWO|THREE) WORDS?\b/i)?.[1].toUpperCase();
      assert.ok(limit && limit === ['ONE', 'TWO', 'THREE'][field.maxWords - 1], q.id);
      for (const value of field.accepted) {
        const answer = field.caseSensitive ? value : value.toUpperCase();
        assert.equal(grade(q, { [field.id]: ' ' + answer + ' ' }).score, 1, q.id);
      }
      assert.equal(grade(q, { [field.id]: 'extra '.repeat(field.maxWords + 1) }).score, 0, q.id);
    }
  }
});
