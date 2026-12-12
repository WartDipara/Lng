import { latest } from '../src/catalog.ts';
import { itemStatus } from '../src/practice-session.ts';
import type { PracticeSession, Target, UserState } from '../src/types.ts';
import type { QuestionRow, StudyEngine, WordRow } from './engine.ts';

export type LessonMode = 'reading' | 'cloze';
export interface Lesson {
  id: string; title: string; level: string;
  reading: string[]; cloze: string[]; phrases: WordRow[];
}
export function tag(tags: readonly string[], name: string) {
  return tags.find(t => t.startsWith(name + ':'))?.slice(name.length + 1).trim() ?? '';
}
export function multiword(headword: string) {
  return /\S\s+\S/u.test(headword.trim());
}

export function courseLessons(questions: QuestionRow[], words: WordRow[]) {
  const lessons = new Map<string, Lesson>();
  const order = new Map<string, number>();
  for (const q of questions) {
    const key = tag(q.tags, 'LESSON');
    // Group older articles by passage without modifying their immutable content.
    if (!key && (!q.passageId || !q.passageTitle)) continue;
    const id = key || 'article:' + q.passageId;
    const mode = key && tag(q.tags, 'MODE') === 'cloze' ? 'cloze' : 'reading';
    let lesson = lessons.get(id);
    if (!lesson) {
      lesson = { id, title: tag(q.tags, 'TITLE') || q.passageTitle || q.title,
        level: tag(q.tags, 'LEVEL'), reading: [], cloze: [], phrases: [] };
      lessons.set(id, lesson);
    }
    lesson[mode].push(q.id);
    order.set(q.id, Number(tag(q.tags, 'ORDER')) || 0);
  }
  for (const w of words) {
    if (w.ready.length && multiword(w.headword)) lessons.get(tag(w.tags, 'LESSON'))?.phrases.push(w);
  }
  for (const lesson of lessons.values()) {
    for (const mode of ['reading', 'cloze'] as const) {
      lesson[mode].sort((a, b) => order.get(a)! - order.get(b)!);
    }
  }
  return [...lessons.values()].sort((a, b) => (a.level || 'Z').localeCompare(b.level || 'Z'));
}

export function sameSet(session: PracticeSession, ids: string[]) {
  return ids.length === session.items.length && ids.every((id, i) => id === session.items[i].question.id);
}

export function lessonForSession(lessons: Lesson[], session: PracticeSession) {
  for (const lesson of lessons) {
    for (const mode of ['reading', 'cloze'] as const) {
      if (sameSet(session, lesson[mode])) return { lesson, mode };
    }
  }
}

export function lastRun(sessions: PracticeSession[], ids: string[]) {
  if (!ids.length) return;
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessions[i].submittedAt && sameSet(sessions[i], ids)) return sessions[i];
  }
}

export function senseTargets(engine: StudyEngine, words: WordRow[]): Target[] {
  const targets: Target[] = [];
  for (const word of words) {
    const entry = latest(engine.catalog.entities.vocabulary[word.id]);
    if (!entry) continue;
    for (const id of word.ready) targets.push({ id, kind: 'sense', revision: entry.revision });
  }
  return targets;
}

// Direct study starts with due cards, then unseen meanings, then the oldest
// attempts. Reopening a batch of five should not just repeat the first five.
export function phraseQueue(targets: Target[], user: UserState, now = Date.now()) {
  const byId = new Map(targets.map(t => [t.id, t]));
  const due = new Map(user.reviews.filter(r => r.target.kind === 'sense' &&
    byId.get(r.target.id)?.revision === r.target.revision && Date.parse(r.dueAt) <= now)
    .map(r => [r.target.id, Date.parse(r.dueAt)]));
  const seen = new Map<string, number>();
  for (const a of user.attempts) {
    if (a.target.kind === 'sense' && byId.get(a.target.id)?.revision === a.target.revision) {
      seen.set(a.target.id, Math.max(seen.get(a.target.id) ?? 0, Date.parse(a.createdAt)));
    }
  }
  const rank = (id: string) => due.has(id) ? 0 : seen.has(id) ? 2 : 1;
  const when = (id: string) => due.get(id) ?? seen.get(id) ?? 0;
  return [...byId.values()].sort((a, b) => rank(a.id) - rank(b.id) || when(a.id) - when(b.id));
}

export function missedQuestionIds(session: PracticeSession) {
  return session.items.filter(i => itemStatus(i) !== 'correct').map(i => i.question.id);
}
