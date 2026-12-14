import { ChromeMessagingRepository } from './ChromeMessagingRepository';
import { ChromeOptionsRepository } from './ChromeOptionsRepository';
import { ChromeYamlRepository } from './ChromeYamlRepository';
import { ChromeClipRepository } from './ChromeClipRepository';
import { ChromeVideoRepository } from './ChromeVideoRepository';
import { ChromeReaderRepository } from './ChromeReaderRepository';
import { ChromeNavigationRepository } from './ChromeNavigationRepository';
import { OptionsMutationClient } from './OptionsMutationClient';
import { UnavailableOptionsRepository } from './UnavailableOptionsRepository';

import type { MessagingService } from '../../platform/interfaces/messaging';
import type { RuntimeService } from '../../platform/interfaces/runtime';
import type { StorageService } from '../../platform/interfaces/storage';
import type { TabsService } from '../../platform/interfaces/tabs';

import type {
  IMessagingRepository,
  IOptionsRepository,
  INavigationRepository
} from '../../shared/repositories';

export interface RepositoryPlatformServices {
  storage: StorageService;
  messaging: MessagingService;
  tabs: TabsService;
  runtime: RuntimeService;
  optionsRepository?: IOptionsRepository;
}

export function createRepositoryFactories(
  services: RepositoryPlatformServices | undefined,
  options: () => IOptionsRepository,
  messaging: () => IMessagingRepository,
  fallback: { messaging: () => IMessagingRepository; navigation: () => INavigationRepository }
) {
  return {
    options: services
      ? () =>
          services.optionsRepository ??
          new OptionsMutationClient(
            new ChromeOptionsRepository(services.storage),
            services.messaging
          )
      : () => new UnavailableOptionsRepository(),
    messaging: services
      ? () => new ChromeMessagingRepository(services.messaging)
      : fallback.messaging,
    yaml: () => new ChromeYamlRepository(options()),
    clip: () => new ChromeClipRepository(options(), messaging()),
    video: () => new ChromeVideoRepository(options(), messaging()),
    reader: () => new ChromeReaderRepository(options(), messaging()),
    navigation: services
      ? () => new ChromeNavigationRepository(services.tabs, services.runtime)
      : fallback.navigation
  };
}
