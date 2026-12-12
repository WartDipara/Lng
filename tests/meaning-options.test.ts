import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Sense, Word } from '../src/types.ts';
import { meaningCandidate, meaningOptions, type MeaningCandidate } from '../mobile/meaning-options.ts';

function entry(headword: string, definition: string, synonyms: string[] = []) {
  const sense: Sense = {
    id: 'sense:' + headword, partOfSpeech: 'verb', sourceIds: [], definition, simpleDefinition: definition,
    synonyms, synonymNote: null, examples: [], collocations: [], status: 'ready',
  };
  const word: Word = {
    id: 'word:' + headword, headword, revision: 1, tags: ['TOPIC:daily'], variants: [],
    sourceIds: [], senses: [sense], cefr: 'A2', status: 'ready',
  };
  return { word, sense };
}

const { word, sense } = entry('accept', 'To agree to receive something that someone offers you.', ['take']);
const safe = [
  entry('breathe', 'To take air into your lungs and let it out again.'),
  entry('discuss', 'To talk about a subject with someone.'),
  entry('leave', 'To go away from a place or person.'),
  entry('grin', 'To smile broadly, often showing your teeth.'),
  entry('charge', 'To ask someone to pay a particular price.'),
];

test('offline choices have one answer, a stable order per seed and no fixed answer position', () => {
  const original = structuredClone(safe);
  const positions = new Set<number>();
  for (let seed = 0; seed < 32; seed++) {
    const choices = meaningOptions(word, sense, safe, seed);
    assert.deepEqual(choices, meaningOptions(word, sense, safe, seed));
    assert.equal(choices.length, 4);
    assert.equal(choices.filter(c => c.correct).length, 1);
    assert.equal(choices.find(c => c.correct)?.text, sense.simpleDefinition);
    assert.equal(choices.find(c => c.correct)?.id, sense.id);
    assert.equal(new Set(choices.map(c => c.id)).size, 4);
    positions.add(choices.findIndex(c => c.correct));
  }
  assert.equal(positions.size, 4);
  assert.deepEqual(safe, original);
});

test('other senses, synonyms, inflections and definitions revealing an answer are not distractors', () => {
  const otherSense = entry('admit', 'To let someone join an organisation.', ['allow']).sense;
  const target = { ...word, variants: ['accepté'], senses: [sense, otherSense] };
  const targetSense = { ...sense, exampleForms: ['accepted'] };
  const candidates: MeaningCandidate[] = [
    entry('admit', 'To let a visitor enter.'),
    entry('allow', 'To let something happen.'),
    entry('take', 'To get an item or a present.'),
    entry('welcome', 'To greet someone who has arrived.', ['Accept']),
    entry('receive', 'To get something from someone.', ['TAKE']),
    entry('accepted', 'To agree with an offer.'),
    entry('except', 'To be ACCEPTED by a group.'),
    entry('accepté', 'To hold something.'),
    entry('recognise', 'To Accept a statement about someone.'),
    entry('bring', 'To BRING an item to a new place.'),
    entry('approve', 'To let someone join an organisation!'),
    entry('agree', 'To say yes to an offer.'),
    entry('give', 'To agree to receive something that someone offers you'),
  ];
  assert.deepEqual(meaningOptions(target, targetSense, candidates, 'seed'), []);
});

test('small pools provide fewer cards and omit ambiguous, long, unreviewed or inappropriate items', () => {
  const duplicate = entry('depart', 'To go away from a place or person!');
  const invalid = [
    entry('retell', 'Too long for this card. '.repeat(6)),
    entry('reject', 'To refuse an offer.'),
    entry('object', 'A thing that can be seen.'),
    entry('insult', 'To speak rudely to someone.'),
  ];
  invalid[1].sense.status = 'reference';
  invalid[2].sense.partOfSpeech = 'noun';
  invalid[3].word.tags.push('REGISTER:strong-language');
  const picks = meaningOptions(word, sense, [...invalid, safe[2], safe[2], duplicate], 'small');
  assert.equal(picks.length, 2);
  assert.ok(picks.filter(c => !c.correct).every(c => /go away/.test(c.text)));
  assert.deepEqual(meaningOptions(word, sense, invalid, 0), []);
  assert.deepEqual(meaningOptions(word, { ...sense, simpleDefinition: 'To accept a gift.' }, safe, 1), []);
  assert.deepEqual(meaningOptions(word, { ...sense, status: 'reference' }, safe, 2), []);
});

test('the compact index keeps synonyms from parallel reference senses without including all senses', () => {
  const left = entry('initially', 'At the beginning, before something changed.');
  const right = entry('originally', 'At first, before something changed.');
  for (const item of [left, right]) {
    item.sense.partOfSpeech = 'adverb';
    item.word.senses.push({ ...item.sense, id: item.sense.id + '-reference', status: 'reference', synonyms: ['at first'] });
  }
  const candidate = meaningCandidate(right.word, right.sense);
  assert.equal('senses' in candidate.word, false);
  assert.deepEqual(candidate.sense.synonyms, ['at first']);
  assert.deepEqual(meaningOptions(left.word, left.sense, [candidate], 'test'), []);
});
