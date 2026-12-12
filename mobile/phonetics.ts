import phrases from '../data/phrase-pronunciation.json' with { type: 'json' };
import pronunciation from '../data/pronunciation.json' with { type: 'json' };

const entries: Readonly<Record<string, string>> = { ...pronunciation.entries, ...phrases };
const aliases = new Map([['n', 'noun'], ['v', 'verb'], ['adj', 'adjective'], ['adv', 'adverb'],
  ['a', 'adjective'], ['s', 'adjective'], ['r', 'adverb'], ['prep', 'preposition']]);

export function normalizedPartOfSpeech(partOfSpeech: string) {
  const pos = partOfSpeech.trim().toLowerCase().replace(/\.$/, '');
  return aliases.get(pos) ?? pos;
}

/** Match the displayed sense exactly. Missing and ambiguous entries stay silent. */
export function phonetic(headword: string, partOfSpeech: string): string | undefined {
  const key = headword.trim() + ':' + normalizedPartOfSpeech(partOfSpeech);
  return Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
}
