import type { Word, Sense } from '../src/types.ts';
import { highlightParts } from './highlight.ts';
import { maskClue } from './spelling.ts';

export function phraseExample(word: Word, sense: Sense) {
  // A dictionary form must fit the sentence. A past-tense example would
  // otherwise invite an answer the spelling exercise cannot accept.
  for (const example of sense.examples) {
    if (highlightParts(example, [word.headword]).some(p => p.highlighted)) return maskClue(example, word, sense);
  }
}

export function tileBank(headword: string, random = Math.random) {
  const tokens = headword.trim().split(/\s+/u);
  const alternatives = ['with', 'from', 'on', 'to', 'of', 'out', 'at', 'in', 'for', 'up', 'by']
    .filter(t => !tokens.some(word => word.toLowerCase() === t));
  const tiles = [...tokens];
  for (let n = 0; n < 2 && alternatives.length; n++) {
    tiles.push(...alternatives.splice(Math.floor(random() * alternatives.length), 1));
  }
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  const run = tiles.findIndex((_, i) => tokens.every((token, j) => tiles[i + j] === token));
  if (run >= 0 && tokens.length > 1) {
    // Break up a chance in-order run without losing duplicate words.
    const distractor = tiles.findIndex(t => !tokens.includes(t));
    if (distractor >= 0) {
      const [extra] = tiles.splice(distractor, 1);
      tiles.splice(distractor < run ? run : run + 1, 0, extra);
    }
  }
  return tiles;
}
