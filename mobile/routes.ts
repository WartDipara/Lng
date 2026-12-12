import type { Note, Target } from '../src/types.ts';
import type { StudyEngine } from './engine.ts';
export type MainTab = 'today' | 'words' | 'practice' | 'notebook' | 'profile';
export type Route = { name: MainTab | 'library' | 'mistakes' | 'reviews' | 'updates' }
  | { name: 'word'; id: string; revision?: number; senseId?: string; study?: boolean; introduce?: boolean; assemble?: boolean; guided?: boolean }
  | { name: 'question'; id: string; revision?: number }
  | { name: 'practice-session'; id: string }
  | { name: 'note'; note?: Note; target?: Target };
export type StartStudy = (targets: Target[], exercise?: 'assemble' | 'recall' | 'guided') => void;
export interface ScreenProps {
  engine: StudyEngine; refresh: () => void; navigate: (route: Route) => void;
  notify: (text: string) => void; announce: (text: string) => void; openTarget: (target: Target) => Promise<void>;
}
