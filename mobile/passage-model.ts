import { grade } from '../src/grading.ts';
import { itemStatus } from '../src/practice-session.ts';
import type { Passage, PracticeItem, Question } from '../src/types.ts';

export type Gap = {
  index?: number;
  response: string;
  correction?: string;
  status?: 'correct' | 'incorrect' | 'blank';
};
export type Cloze = { current: number; paragraph: number; gaps: Map<number, Gap> };

function gapNumber(question: Question) {
  const { interaction } = question;
  if (!question.tags.includes('MODE:cloze') ||
      !(interaction.kind === 'choice' && !interaction.multiple ||
        interaction.kind === 'text' && interaction.fields.length === 1)) return;
  const order = question.tags.find(tag => /^ORDER:[1-9]\d{0,3}$/.test(tag));
  if (order) return Number(order.slice(6));
}

/** Draft models contain no solution or correctness flags, even for inactive gaps. */
export function gapView(question: Question, answer: unknown, submitted: boolean, index?: number): Gap {
  const i = question.interaction;
  const field = i.kind === 'text' ? i.fields[0] : undefined;
  const raw = field && answer && typeof answer === 'object' ?
    (answer as Record<string, unknown>)[field.id] : undefined;
  const response = i.kind === 'choice' && Array.isArray(answer)
    ? i.options.find(o => o.id === answer[0])?.text ?? ''
    : typeof raw === 'string' ? raw.trim().replace(/\s+/gu, ' ') : '';
  const gap: Gap = { index, response };
  if (submitted) {
    gap.status = !response ? 'blank' : grade(question, answer).score === 1 ? 'correct' : 'incorrect';
    if (gap.status !== 'correct') gap.correction = i.kind === 'choice'
      ? i.options.find(o => o.id === i.correctIds[0])?.text : field?.accepted[0];
  }
  return gap;
}

/** A retry has its own frozen worksheet. Restore only words the learner got
 * right on this exact passage, leaving the original and its scores intact. */
export function retryItems(items: readonly PracticeItem[]): PracticeItem[] {
  const missed = items.filter(item => itemStatus(item) !== 'correct');
  return missed.map(({ question, passage }) => {
    const copy = structuredClone({ question, ...(passage && { passage }), answer: null });
    if (!copy.passage || !gapNumber(question)) return copy;
    const known = new Map<number, string>();
    const blanks = new Set<number>();
    for (const item of items) {
      const q = item.question;
      const n = gapNumber(q);
      if (!n || q.passageId !== copy.passage.id || q.passageRevision !== copy.passage.revision) continue;
      if (itemStatus(item) !== 'correct') blanks.add(n);
      else known.set(n, gapView(q, item.answer, false).response);
    }
    for (const p of copy.passage.paragraphs) {
      p.text = p.text.replace(/\[\[([1-9]\d{0,3})\]\]/g, (marker, n) =>
        blanks.has(Number(n)) ? marker : known.get(Number(n)) || marker);
    }
    return copy;
  });
}

/** Numbered slots belong to a passage revision, not to shuffled practice indices. */
export function passageGaps(passage: Passage, question: Question, answer: unknown,
  submitted: boolean, items: readonly PracticeItem[] = []): Cloze | undefined {
  const current = gapNumber(question);
  if (!current || passage.id !== question.passageId || passage.revision !== question.passageRevision) return;
  const paragraph = passage.paragraphs.findIndex(p => p.text.includes('[[' + current + ']]'));
  if (paragraph < 0) return;
  const available = new Map<number, Gap>();
  items.forEach((item, index) => {
    const q = item.question;
    if (q.passageId !== passage.id || q.passageRevision !== passage.revision) return;
    const num = gapNumber(q);
    if (num && num !== current) available.set(num, gapView(q, item.answer, submitted, index));
  });
  // The current answer may be newer than the persisted practice item.
  available.set(current, gapView(question, answer, submitted));
  const gaps = new Map<number, Gap>();
  for (const p of passage.paragraphs) {
    for (const marker of p.text.matchAll(/\[\[([1-9]\d{0,3})\]\]/g)) {
      const number = Number(marker[1]);
      const gap = available.get(number);
      if (gap) gaps.set(number, gap);
    }
  }
  return { current, paragraph, gaps };
}

export function evidenceFor(question: Question, submitted: boolean) {
  const i = question.interaction;
  const notGiven = submitted && question.type.endsWith('not-given') && i.kind === 'choice' &&
    i.options.some(o => i.correctIds.includes(o.id) && /^not\s+given$/i.test(o.text.trim()));
  // Older packs attach the nearest related paragraph even to Not Given.
  // Related text is not proof of a fact that the passage never states.
  return { notGiven, ids: submitted && !notGiven ? question.evidenceParagraphIds : [] };
}
