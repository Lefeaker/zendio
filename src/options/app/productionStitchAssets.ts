import { previewContent } from '@options/stitch/content';
import { getFooterMeta, getFooterView, getSettingsView } from '@options/stitch/schema/registry';

export { previewContent, getFooterMeta, getFooterView, getSettingsView };
// The shell always needs both the settings views and their persistence factory on first mount.
export { createProductionStitchPersistence } from './productionStitchPersistence';
