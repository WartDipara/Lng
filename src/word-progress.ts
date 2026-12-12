import type { Attempt, Target, UserState } from './types.ts';
import { checkSpelling, recordAttempt } from './notebook.ts';
import { introduceReview, scheduleReview, targetKey } from './learning.ts';

/** Recognition is a separate activity from typing. A new word still needs
 * an unaided spelling review, even after a correct choice. */
export function recordMeaningTest(state: UserState, input: {
  id: string; target: Target; correctId: string; choiceId: string | null; choice: string | null; createdAt: string;
}) {
  const correct = input.choiceId === input.correctId;
  const recorded = recordAttempt(state, {
    id: input.id, target: input.target, kind: 'recall', score: Number(correct), maxScore: 1,
    createdAt: input.createdAt, answer: { choiceId: input.choiceId, choice: input.choice },
  });
  if (recorded === state || state.reviews.some(r => targetKey(r.target) === targetKey(input.target))) return recorded;
  return introduceReview(recorded, input.target, new Date(input.createdAt));
}

export type WordOutcome = 'recalled' | 'assisted' | 'incorrect' | 'revealed';

/** Only a successful, unaided, due test advances the spaced review schedule. */
export function recordWordTest(state: UserState, input: {
  id: string; target: Target; text: string; accepted: string[];
  assisted: boolean; method?: 'tiles'; revealed?: boolean; createdAt: string;
}): { state: UserState; outcome: WordOutcome } {
  const correct = !input.revealed && checkSpelling(input.text, input.accepted);
  const outcome: WordOutcome = input.revealed ? 'revealed' : !correct ? 'incorrect' : input.assisted || input.method === 'tiles' ? 'assisted' : 'recalled';
  const attempt: Attempt = {
    id: input.id, target: input.target, kind: 'spelling',
    answer: { text: input.text, outcome, ...(input.method && { method: input.method }) }, score: Number(correct), maxScore: 1, createdAt: input.createdAt,
  };
  const recorded = recordAttempt(state, attempt);
  if (recorded === state) return { state, outcome };
  const old = state.reviews.find(review => targetKey(review.target) === targetKey(input.target));
  // Early practice and immediate corrections cannot inflate the review interval.
  if ((outcome === 'recalled' || outcome === 'assisted') && old && Date.parse(old.dueAt) > Date.parse(input.createdAt)) {
    return { state: recorded, outcome };
  }
  return { state: scheduleReview(recorded, input.target, outcome === 'recalled' ? 'Good' : 'Again', new Date(input.createdAt)), outcome };
}
