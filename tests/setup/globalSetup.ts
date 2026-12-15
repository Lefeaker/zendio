import { isNodeOnlyUnit } from './unitEnvironment';

// Platform services must be ready before importing product tests.
if (!isNodeOnlyUnit()) {
  await import('./productSetup');
}
