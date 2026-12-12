import type { WordRow } from './engine.ts';

function key(value: string) {
  return value.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[‐‑–]/g, '-').replace(/\s+/g, ' ');
}
const indexes = new WeakMap<WordRow[], string[]>();

/** Keep the course order within each rank, and apply the limit after ranking. */
export function searchWords(words: WordRow[], query: string, tag = '', readyOnly = false, limit = 100, topic = '') {
  if (limit <= 0) return [];
  const needle = key(query);
  let names = indexes.get(words);
  if (!names) {
    names = words.map(w => key(w.headword));
    indexes.set(words, names);
  }
  const exact: WordRow[] = [], prefix: WordRow[] = [], other: WordRow[] = [];
  const seen = new Set<string>();
  const topicTag = 'TOPIC:' + topic;
  for (let i = 0; i < words.length; i++) {
    const w = words[i], name = names[i];
    if (readyOnly && !w.ready.length || tag && !w.tags.includes(tag) || topic && !w.tags.includes(topicTag)) continue;
    const at = needle ? name.indexOf(needle) : 0;
    if (at < 0 || seen.has(name)) continue;
    seen.add(name);
    if (name === needle) exact.push(w);
    else if (at === 0) prefix.push(w);
    else other.push(w);
    if (!needle && prefix.length >= limit) break;
  }
  if (!needle) return prefix;
  return [...exact, ...prefix, ...other].slice(0, limit);
}
