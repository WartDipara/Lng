import type { Question } from './types.ts';

// This course uses its answer as the legacy title. Keep the source pack and
// saved sessions intact. Show the actual gap instead of disclosing a solution.
export function vocabularyCloze(q: Question) {
  return q.id.startsWith('course:q-vocab-') && q.type === 'multiple-choice-cloze';
}
export function questionTitle(q: Question) {
  return vocabularyCloze(q) ? q.prompt.split('\n')[0] : q.title.replace(/^Ai /, 'AI ');
}

// Shuffle only independent vocabulary choices. Other questions may refer to
// option letters, require a natural order, or contain "all of the above".
export function shownInteraction(q: Question, seed: string) {
  const i = q.interaction;
  if (!vocabularyCloze(q) || i.kind !== 'choice') return i;
  let state = 2166136261;
  for (const ch of seed + ':' + q.id) state = Math.imul(state ^ ch.charCodeAt(0), 16777619);
  const options = [...i.options];
  for (let end = options.length - 1; end > 0; end--) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    const j = Math.floor((state >>> 0) / 4294967296 * (end + 1));
    [options[end], options[j]] = [options[j], options[end]];
  }
  return { ...i, options };
}
