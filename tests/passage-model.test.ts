import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { evidenceFor, gapView, passageGaps, retryItems } from '../mobile/passage-model.ts';
import type { ContentPack, Passage, Question } from '../src/types.ts';

const passage: Passage = {
  id: 'sample:library', revision: 2, sourceIds: [], title: 'A new rota',
  paragraphs: [{ id: 'sample:a', text: 'I [[1]] a colleague.' }, { id: 'sample:b', text: 'We [[2]] the count.' }],
};
const one: Question = {
  id: 'sample:q1', revision: 1, sourceIds: [], type: 'multiple-choice-cloze', origin: 'original',
  title: 'Shifts', prompt: 'I ___ a colleague.', instructions: 'Choose one answer.',
  passageId: passage.id, passageRevision: passage.revision, interaction: {
    kind: 'choice', multiple: false, correctIds: ['sample:a'],
    options: [{ id: 'sample:a', text: 'fill in for' }, { id: 'sample:b', text: 'turn up' }],
  }, evidenceParagraphIds: ['sample:a'], senseIds: [], explanation: 'I cover a shift.',
  tags: ['ORDER:1', 'MODE:cloze'],
};
const two: Question = {
  ...one, id: 'sample:q2', type: 'open-cloze', prompt: 'We {{sample:field}} the count.',
  interaction: { kind: 'text', fields: [{ id: 'sample:field', prompt: 'Gap 2', accepted: ['keep track of', 'monitor'],
    caseSensitive: false, maxWords: 3 }] },
  tags: ['MODE:cloze', 'ORDER:2'],
};

test('gap numbers use the passage revision and real session index, without disclosing answer keys', () => {
  const items = [
    { question: two, answer: { 'sample:field': 'outdated draft' } },
    { question: one, answer: ['sample:b'] },
    { question: { ...one, id: 'sample:else', passageRevision: 1 }, answer: ['sample:a'] },
    { question: { ...one, id: 'sample:other', passageId: 'sample:other-text' }, answer: ['sample:a'] },
  ];
  const view = passageGaps(passage, two, { 'sample:field': 'ans' }, false, items)!;
  assert.equal(view.current, 2);
  assert.equal(view.paragraph, 1);
  assert.deepEqual([...view.gaps], [
    [1, { index: 1, response: 'turn up' }],
    [2, { index: undefined, response: 'ans' }],
  ]);
  assert.deepEqual([...passageGaps(passage, one, null, false)!.gaps.keys()], [1]);
});

test('submitted blanks and mistakes show corrections, while accepted variants survive', () => {
  const items = [{ question: two, answer: { 'sample:field': ' MONITOR ' } }];
  const review = passageGaps(passage, one, ['sample:b'], true, items)!;
  assert.equal(review.gaps.get(1)?.correction, 'fill in for');
  assert.equal(review.gaps.get(1)?.status, 'incorrect');
  assert.deepEqual(review.gaps.get(2), { index: 0, response: 'MONITOR', status: 'correct' });
  assert.deepEqual(gapView(two, null, true), { index: undefined, response: '', correction: 'keep track of', status: 'blank' });
});

test('retry worksheets retain correct context without revealing missing, wrong or cross-revision gaps', () => {
  const correct = { question: one, answer: ['sample:a'], score: 1, maxScore: 1, passage };
  const wrong = { question: two, answer: { 'sample:field': 'guess' }, score: 0, maxScore: 1, passage };
  const [retry] = retryItems([correct, wrong]);
  assert.equal(retry.passage!.paragraphs[0].text, 'I fill in for a colleague.');
  assert.equal(retry.passage!.paragraphs[1].text, 'We [[2]] the count.');
  assert.equal(retry.answer, null);
  assert.equal(passage.paragraphs[0].text, 'I [[1]] a colleague.');
  assert.deepEqual(retryItems([{ ...correct, question: { ...one, passageRevision: 1 } }, wrong])[0].passage, passage);
  assert.deepEqual(retryItems([correct]), []);
});

test('other interactions and missing markers safely fall back to the original prompt', () => {
  assert.equal(passageGaps(passage, { ...one, tags: ['ORDER:1', 'MODE:reading'] }, null, false), undefined);
  assert.equal(passageGaps(passage, { ...one, tags: ['ORDER:3', 'MODE:cloze'] }, null, false), undefined);
  assert.equal(passageGaps({ ...passage, revision: 3 }, one, null, false), undefined);
});

test('related paragraphs cannot prove Not Given or reveal answers during a live exercise', () => {
  const starter = JSON.parse(readFileSync(new URL('../data/starter.pack.json', import.meta.url), 'utf8')) as ContentPack;
  const q = (id: string) => starter.questions!.find(x => x.id === 'course:q-' + id)!;
  for (const id of ['trial-unknown', 'repair-unknown-view']) {
    const current = q(id);
    assert.deepEqual(evidenceFor(current, false), { ids: [], notGiven: false });
    assert.deepEqual(evidenceFor(current, true), { ids: [], notGiven: true });
  }
  assert.deepEqual(evidenceFor(q('trial-fact'), true).ids, ['course:trial-p1', 'course:trial-p3']);
});

test('all bundled article gaps survive shuffled sets, blind review and post-submit corrections', () => {
  for (const filename of ['context-everyday', 'context-academic']) {
    const pack = JSON.parse(readFileSync(new URL('../data/' + filename + '.pack.json', import.meta.url), 'utf8')) as ContentPack;
    const shuffled = pack.questions!.map(question => ({ question, answer: null })).reverse();
    const clozeItems = shuffled.filter(({ question }) => question.tags.includes('MODE:cloze'));
    assert.ok(clozeItems.length);
    for (const { question } of clozeItems) {
      const article = pack.passages!.find(p => p.id === question.passageId)!;
      const draft = passageGaps(article, question, null, false, shuffled)!;
      const review = passageGaps(article, question, null, true, shuffled)!;
      assert.ok(article.paragraphs[draft.paragraph].text.includes('[[' + draft.current + ']]'), question.id);
      assert.equal(draft.gaps.size, clozeItems.filter(item => item.question.passageId === article.id).length);
      for (const [number, gap] of draft.gaps) {
        assert.equal(gap.status, undefined);
        assert.equal(gap.correction, undefined);
        const q = number === draft.current ? question : shuffled[gap.index!].question;
        assert.ok(q.tags.includes('ORDER:' + number) && q.passageId === article.id);
        const correction = review.gaps.get(number)!.correction;
        assert.ok(correction);
        const i = q.interaction;
        const answer = i.kind === 'choice' ? [i.options.find(o => o.text === correction)!.id] :
          i.kind === 'text' ? { [i.fields[0].id]: correction } : null;
        assert.equal(gapView(q, answer, true).status, 'correct', q.id);
      }
    }
  }
});
