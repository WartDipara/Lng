import type { Sense, Word } from '../src/types.ts';

/** The compact candidate rows are sufficient for constructing choices. The
 * full target entry lets us exclude its other senses from the alternatives. */
export type MeaningCandidate = {
  word: Pick<Word, 'headword' | 'tags' | 'variants'> & Partial<Pick<Word, 'cefr'>>;
  sense: Pick<Sense, 'id' | 'partOfSpeech' | 'simpleDefinition' | 'synonyms' | 'status' | 'exampleForms'>;
};
export type MeaningOption = { id: string; partOfSpeech: string; text: string; correct: boolean };

/** Keep references to matching synonyms, even if the short teaching sense has
 * none of its own. E.g. initially and originally both mean "at first". */
export function meaningCandidate(word: Word, sense: Sense): MeaningCandidate {
  const { id, partOfSpeech, status } = sense;
  const aliases = new Set(sense.synonyms);
  for (const other of word.senses) {
    if (other.partOfSpeech === partOfSpeech) for (const name of other.synonyms) aliases.add(name);
  }
  return {
    word: { headword: word.headword, tags: word.tags, variants: word.variants, cefr: word.cefr },
    sense: { id, partOfSpeech, status, simpleDefinition: sense.simpleDefinition ?? sense.definition,
      synonyms: [...aliases], ...(sense.exampleForms && { exampleForms: sense.exampleForms }) },
  };
}

function normalize(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function forms({ word, sense }: MeaningCandidate) {
  return [word.headword, ...word.variants, ...(sense.exampleForms ?? [])].map(normalize).filter(Boolean);
}

function mentions(text: string, terms: readonly string[]) {
  const padded = ' ' + text + ' ';
  return terms.some(term => padded.includes(' ' + term + ' '));
}

function describe(candidate: MeaningCandidate, correct: boolean) {
  const { word, sense } = candidate;
  const text = sense.simpleDefinition?.trim().replace(/\s+/g, ' ');
  if (word.tags.includes('REGISTER:strong-language') || sense.status !== 'ready' ||
      !text || text.length > 110) return;
  const definition = normalize(text);
  const names = forms(candidate);
  if (!definition || mentions(definition, names)) return;
  return { names, definition, choice: { id: sense.id, partOfSpeech: sense.partOfSpeech, text, correct } };
}

/** A fresh seed per session gives a new set without changing it on re-render. */
function randomFor(seed: string) {
  let x = 2166136261;
  for (let i = 0; i < seed.length; i++) x = Math.imul(x ^ seed.charCodeAt(i), 16777619);
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  };
}

/** Return an empty list for reveal-only study if there is no safe match.
 * Never abbreviate a definition: its final clause may distinguish its sense. */
export function meaningOptions(word: Word, sense: Sense, candidates: readonly MeaningCandidate[], seed: string | number): MeaningOption[] {
  const target = describe({ word, sense: { ...sense, simpleDefinition: sense.simpleDefinition ?? sense.definition } }, true);
  if (!target) return [];
  const answer = target.choice;
  const random = randomFor(seed + ':' + sense.id);
  const part = normalize(sense.partOfSpeech);
  const exclude = new Set([...target.names, ...sense.synonyms.map(normalize)]);
  const ids = new Set([sense.id]);
  const definitions = new Set([target.definition]);
  for (const s of word.senses) {
    ids.add(s.id);
    for (const t of [...s.synonyms, ...(s.exampleForms ?? [])]) exclude.add(normalize(t));
    if (s.definition) definitions.add(normalize(s.definition));
    if (s.simpleDefinition) definitions.add(normalize(s.simpleDefinition));
  }
  const topics = new Set(word.tags.filter(tag => tag.startsWith('TOPIC:')));
  const pool = [];
  for (const row of candidates) {
    if (ids.has(row.sense.id) || normalize(row.sense.partOfSpeech) !== part) continue;
    const candidate = describe(row, false);
    if (!candidate) continue;
    const { names, definition: text, choice } = candidate;
    const aliases = [...names, ...row.sense.synonyms.map(normalize)];
    if (aliases.some(t => exclude.has(t)) || mentions(text, target.names) ||
        mentions(target.definition, names) || definitions.has(text)) continue;
    const distance = Math.abs(choice.text.length - answer.text.length);
    const otherLevel = word.cefr && row.word.cefr && row.word.cefr !== word.cefr;
    const sameTopic = row.word.tags.some(t => topics.has(t));
    const rank = distance + (otherLevel ? 30 : 0) + (sameTopic ? 0 : 15) + random() * 30;
    pool.push({ rank, choice, aliases, text });
  }
  const result = [answer];
  let length = answer.text.length;
  for (const { choice, aliases, text } of pool.sort((a, b) => a.rank - b.rank)) {
    if (length + choice.text.length > 280 || ids.has(choice.id) || definitions.has(text) || aliases.some(t => exclude.has(t))) continue;
    result.push(choice);
    length += choice.text.length;
    definitions.add(text);
    ids.add(choice.id);
    for (const alias of aliases) exclude.add(alias);
    if (result.length === 4) break;
  }
  if (result.length === 1) return [];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
