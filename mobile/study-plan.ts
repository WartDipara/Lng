import type { StudyEngine } from './engine.ts';
import { latest } from '../src/catalog.ts';
import { dueReviews, newSensesToday, sameLocalDay } from '../src/learning.ts';
import type { Target } from '../src/types.ts';

/** Build once per view, instead of scanning every word for each review target. */
export function scopeFilter(engine: StudyEngine) {
  const tags = new Set(engine.user.settings.selectedTags);
  if (!tags.size) return (_: Target) => true;
  const questions = new Set(engine.questions.filter(q => q.tags.some(t => tags.has(t))).map(q => q.id));
  const senses = new Set<string>();
  for (const word of engine.words) {
    if (!word.tags.some(t => tags.has(t))) continue;
    for (const entry of Object.values(engine.catalog.entities.vocabulary[word.id] ?? {})) {
      for (const id of entry.senseIds ?? []) senses.add(id);
    }
  }
  return (target: Target) => (target.kind === 'question' ? questions : senses).has(target.id);
}

export function studyPlan(engine: StudyEngine, now = new Date()) {
  const user = engine.user;
  const learned = newSensesToday(user, now);
  const limit = user.settings.dailyNewLimit;
  const remaining = Math.max(0, limit - learned);
  const matches = scopeFilter(engine);
  const due = dueReviews(user, now).filter(r => engine.targetExists(r.target) && matches(r.target)).map(r => r.target);
  const seen = new Set(user.attempts.filter(a => a.target.kind === 'sense').map(a => a.target.id));
  const next: Target[] = [];
  if (remaining) {
    // Give frequent conversational words priority, then finish the everyday
    // list. Keep the existing order inside each tier so restarting is stable.
    const everyday = [], spoken = [], other = [];
    for (const w of engine.words) {
      if (!w.ready.length) continue;
      if (!w.tags.includes('TOPIC:daily')) other.push(w);
      else if (w.tags.includes('TOPIC:spoken')) spoken.push(w);
      else everyday.push(w);
    }
    for (const word of [...spoken, ...everyday, ...other]) {
      const entry = latest(engine.catalog.entities.vocabulary[word.id]);
      if (!entry) continue;
      for (const id of word.ready) {
        if (next.length >= remaining) break;
        const target: Target = { kind: 'sense', id, revision: entry.revision };
        if (!seen.has(id) && matches(target)) next.push(target);
      }
      if (next.length >= remaining) break;
    }
  }
  const answered = user.attempts.filter(a => a.kind === 'question' && sameLocalDay(a.createdAt, now)).length;
  return { limit, learned, next, due, answered };
}
