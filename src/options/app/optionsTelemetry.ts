import type { AnalyticsSection } from '@shared/analytics';
export const PANEL_SECTION_MAP: Record<string, AnalyticsSection> = {
  overview: 'overview',
  storage: 'storage',
  output: 'templates',
  'capture-sources': 'advanced',
  'capture-behavior': 'advanced',
  maintenance: 'advanced'
};
export const ACTION_SECTION_MAP: Record<string, AnalyticsSection> = {
  'maintenance:diagnose': 'advanced',
  'output:applyPreset': 'templates',
  'highlight:setTheme': 'reader',
  'selection-trigger:setMode': 'advanced',
  'modifier:setKey': 'advanced',
  'routing:add': 'storage',
  'routing:remove': 'storage',
  'storage:addVault': 'storage',
  'storage:removeVault': 'storage',
  'storage:cancelLocalFolderDelete': 'storage',
  'storage:deleteLocalFolder': 'storage',
  'domain:add': 'templates',
  'domain:remove': 'templates'
};
export const TRACKED_SYNCHRONOUS_ACTIONS = new Set(Object.keys(ACTION_SECTION_MAP));
