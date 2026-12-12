import type { Note, Sense, Target, Word } from '../src/types.ts';
import { highlightParts } from './highlight.ts';

export function exampleTerms(word: Word, sense: Sense) {
  return [word.headword, ...word.variants, ...sense.exampleForms ?? []];
}
export function maskClue(text: string, word: Word, sense: Sense) {
  return highlightParts(text, exampleTerms(word, sense)).map(p => p.highlighted ? '_____' : p.text).join('');
}

/** Mark the correct letters that were missed, including insertions in the middle. */
export function spellingDiff(typed: string, correct: string) {
  const a = Array.from(typed.trim().toLowerCase());
  const b = Array.from(correct);
  if (a.length > 180 || b.length > 180) return b.map(letter => ({ letter, missed: true }));
  const cost = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = 0; i <= a.length; i++) cost[i][0] = i;
  for (let j = 0; j <= b.length; j++) cost[0][j] = j;
  const equal = (i: number, j: number) => a[i - 1] === b[j - 1].toLowerCase();
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    cost[i][j] = Math.min(cost[i-1][j]+1, cost[i][j-1]+1, cost[i-1][j-1]+Number(!equal(i, j)));
  }
  const result: { letter: string; missed: boolean }[] = [];
  let i = a.length, j = b.length;
  while (j) {
    if (i && cost[i][j] === cost[i-1][j-1] + Number(!equal(i, j))) {
      result.push({ letter: b[j-1], missed: !equal(i, j) }); i--; j--;
    } else if (i && cost[i][j] === cost[i-1][j] + 1) i--;
    else { result.push({ letter: b[j-1], missed: true }); j--; }
  }
  return result.reverse();
}

const shortForms = new Map([
  ['verb', 'v.'], ['noun', 'n.'], ['adjective', 'adj.'], ['adverb', 'adv.'],
  ['preposition', 'prep.'], ['pronoun', 'pron.'], ['conjunction', 'conj.'],
  ['interjection', 'interj.'], ['determiner', 'det.'], ['numeral', 'num.'],
]);
export function spellingClue(word: Word, sense: Sense) {
  const pos = shortForms.get(sense.partOfSpeech) ?? sense.partOfSpeech;
  const clue = sense.simpleDefinition || sense.definition || sense.examples[0] || 'Listen and spell the word.';
  return { pos, text: maskClue(clue, word, sense) };
}

// Stars are regular, searchable notebook entries. Removing a star must never
// delete a learner's edited text, or touch another note about this meaning.
export function starredNote(notes: readonly Note[], target: Target) {
  return notes.find(n => n.id.startsWith('star:') && n.target?.kind === target.kind &&
    n.target.id === target.id && n.target.revision === target.revision && n.tags.includes('starred'));
}

export function toggleStar(note: Note | undefined, target: Target, word: Word, sense: Sense,
  newId: string, now: string): Note | null {
  const title = word.headword;
  const body = spellingClue(word, sense).pos + ' ' + (sense.simpleDefinition || sense.definition || '');
  if (!note) return { id: newId, target, title, body, tags: ['starred'], createdAt: now, updatedAt: now };
  if (note.title === title && note.body === body && note.createdAt === note.updatedAt && note.tags.length === 1) return null;
  return { ...note, tags: note.tags.filter(t => t !== 'starred'), updatedAt: now };
}
