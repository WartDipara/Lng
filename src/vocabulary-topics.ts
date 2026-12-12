import definitions from '../data/vocabulary-topics.json' with { type: 'json' };

export const vocabularyTopics = definitions.topics.map(({ id, label, group, description }) => ({ id, label, group, description }));
const topicLabels = new Map(vocabularyTopics.map(topic => [topic.id, topic.label]));
export function wordTopics(tags: string[]) {
  return tags.filter(tag => tag.startsWith('TOPIC:')).map(tag => tag.slice(6)).filter(topic => topicLabels.has(topic));
}
const seeds = new Map(definitions.topics.map(t => [t.id, new Set(t.seeds.split('|'))]));
/** Prefer the word's explicit subject over broad frequency-list memberships. */
export function displayTopics(headword: string, tags: string[]) {
  const all = wordTopics(tags);
  const direct = all.filter(topic => seeds.get(topic)?.has(headword.toLowerCase()));
  return direct.length ? direct : all;
}
export function topicLabel(topic: string) { return topicLabels.get(topic) ?? topic; }
/** Applied to new imports too; historical records remain accessible by ID. */
export function isLearningHeadword(headword: string) {
  return !/\d/.test(headword) && /^[A-Za-zÀ-ÖØ-öø-ÿ]+(?:[ '\-][A-Za-zÀ-ÖØ-öø-ÿ]+)*$/.test(headword);
}
