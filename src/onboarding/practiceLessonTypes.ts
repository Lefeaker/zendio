import type { LearningReceipt } from '../shared/learningProgress';
import type { PracticeHint } from './practiceCoachView';
export type PracticeLesson = 'fragment' | 'reader' | 'video' | 'vault';
export interface PracticeGuidance {
  step: PracticeStep;
  hint?: PracticeHint;
  milestones: string[];
}

export interface PracticeStep {
  title: string;
  text: string;
  phase:
    | 'select'
    | 'capture'
    | 'reading'
    | 'ready'
    | 'navigate'
    | 'video'
    | 'saving'
    | 'saved'
    | 'error';
  index?: number;
  disabled?: boolean;
  receipt?: LearningReceipt;
  shortcut?: string;
}
