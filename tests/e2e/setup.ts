import { getPlatformServices } from '../../src/platform';
import { configureI18nStorage } from '../../src/i18n';
import { mergeOptions } from '../../src/shared/config/optionsMerger';
import { createTestPlatformHarness } from '../utils/platformTestHarness';
import { repositoryContainer } from '../../src/shared/di/serviceRegistry';
import { DI_TOKENS } from '../../src/shared/di/tokens';
import type { StoredOptions } from '../../src/shared/types/options';
import { MockNavigationRepository, type MockOptionsRepository } from '../utils/repositories';
import { registerTestRepositories } from '../setup/testRepositories';

repositoryContainer.reset();
registerTestRepositories();
repositoryContainer.registerSingleton(
  DI_TOKENS.INavigationRepository,
  () => new MockNavigationRepository()
);

const harness = createTestPlatformHarness();

harness.reset();
harness.configure();

const services = getPlatformServices();
const storage = services.storage;
configureI18nStorage(storage.sync);

// Preload common option fixtures for e2e tests.
const options: StoredOptions = {
  aiChat: { includeTimestamps: true, userName: 'E2E User' },
  deepResearch: { pureMode: true },
  video: { floatingPromptEnabled: true },
  fragmentClipper: {
    useFootnoteFormat: true,
    captureContext: true,
    contextLength: 200,
    contextMode: 'chars',
    selectionTriggerMode: 'direct',
    selectionModifierKeys: []
  },
  readingSession: {
    exportMode: 'highlights',
    highlightTheme: 'gradient'
  }
};
void storage.sync.set('options', options);

const optionsRepository = repositoryContainer.resolve<MockOptionsRepository>(
  DI_TOKENS.IOptionsRepository
);
optionsRepository.setMockData(mergeOptions(options));

void storage.local.set('usage_stats', {
  aiChatSaves: 0,
  fragmentSaves: 0,
  articleSaves: 0,
  lastUpdatedISO: new Date().toISOString(),
  history: []
});

export { harness as e2ePlatformHarness };
