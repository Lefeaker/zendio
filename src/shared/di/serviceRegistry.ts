import type {
  IMessagingRepository,
  IOptionsRepository,
  IYamlRepository,
  IClipRepository,
  IVideoRepository,
  IReaderRepository,
  INavigationRepository
} from '../repositories';
import { DI_TOKENS } from './tokens';
import {
  createRepositoryFactories,
  type RepositoryPlatformServices
} from '../../infrastructure/repositories/repositoryFactories';
export type { RepositoryPlatformServices };
export {
  DefaultServiceRegistry,
  ScopedServiceRegistry,
  createServiceRegistry,
  createScopedRegistry,
  type ServiceRegistry
} from './registry';
type Constructor<T> = new () => T;

class RepositoryServiceContainer {
  private singletons = new Map<symbol, unknown>();
  private factories = new Map<symbol, () => unknown>();

  registerSingleton<T>(token: symbol, factory: () => T): void {
    this.factories.set(token, () => {
      if (!this.singletons.has(token)) {
        this.singletons.set(token, factory());
      }
      return this.singletons.get(token) as T;
    });
    this.singletons.delete(token);
  }

  resolve<T>(token: symbol): T {
    const factory = this.factories.get(token);
    if (!factory) {
      throw new Error(`[RepositoryContainer] Service not registered for token: ${String(token)}`);
    }
    return factory() as T;
  }

  has(token: symbol): boolean {
    return this.factories.has(token);
  }

  reset(): void {
    this.singletons.clear();
    this.factories.clear();
  }
}

export const repositoryContainer = new RepositoryServiceContainer();
export const container = repositoryContainer;

function createFallbackMessagingRepository(): IMessagingRepository {
  return {
    async send<T>(message: Parameters<IMessagingRepository['send']>[0]) {
      if (
        message?.type === 'clip' ||
        message?.type === 'readingClip' ||
        message?.type === 'videoClip'
      ) {
        return { success: true } as T;
      }
      return undefined as T;
    },
    onMessage() {
      return () => {};
    }
  };
}

function createFallbackNavigationRepository(): INavigationRepository {
  return {
    async openVault() {},
    async openOptions() {},
    async openExternalLink() {}
  };
}

function registerRepositorySingletons(implementations: {
  options: () => IOptionsRepository;
  messaging: () => IMessagingRepository;
  yaml: () => IYamlRepository;
  clip: () => IClipRepository;
  video: () => IVideoRepository;
  reader: () => IReaderRepository;
  navigation: () => INavigationRepository;
}): void {
  repositoryContainer.registerSingleton(DI_TOKENS.IOptionsRepository, implementations.options);
  repositoryContainer.registerSingleton(DI_TOKENS.IMessagingRepository, implementations.messaging);
  repositoryContainer.registerSingleton(DI_TOKENS.IYamlRepository, implementations.yaml);
  repositoryContainer.registerSingleton(DI_TOKENS.IClipRepository, implementations.clip);
  repositoryContainer.registerSingleton(DI_TOKENS.IVideoRepository, implementations.video);
  repositoryContainer.registerSingleton(DI_TOKENS.IReaderRepository, implementations.reader);
  repositoryContainer.registerSingleton(
    DI_TOKENS.INavigationRepository,
    implementations.navigation
  );
}

function factories(services?: RepositoryPlatformServices) {
  return createRepositoryFactories(
    services,
    () => repositoryContainer.resolve<IOptionsRepository>(DI_TOKENS.IOptionsRepository),
    () => repositoryContainer.resolve<IMessagingRepository>(DI_TOKENS.IMessagingRepository),
    { messaging: createFallbackMessagingRepository, navigation: createFallbackNavigationRepository }
  );
}
export function registerRepositories(services: RepositoryPlatformServices): void {
  registerRepositorySingletons(factories(services));
}

export function registerFallbackRepositories(): void {
  registerRepositorySingletons(factories());
}

export function registerMockRepositories(constructors: {
  options: Constructor<IOptionsRepository>;
  messaging: Constructor<IMessagingRepository>;
  yaml: Constructor<IYamlRepository>;
  clip: Constructor<IClipRepository>;
  video: Constructor<IVideoRepository>;
  reader: Constructor<IReaderRepository>;
  navigation: Constructor<INavigationRepository>;
}): void {
  registerRepositorySingletons({
    options: () => new constructors.options(),
    messaging: () => new constructors.messaging(),
    yaml: () => new constructors.yaml(),
    clip: () => new constructors.clip(),
    video: () => new constructors.video(),
    reader: () => new constructors.reader(),
    navigation: () => new constructors.navigation()
  });
}

export function resolveRepository<T>(token: symbol): T {
  if (!repositoryContainer.has(token)) {
    throw new Error(
      `[RepositoryContainer] Repository not registered for token: ${String(token)}. Register repositories in the composition root first.`
    );
  }
  return repositoryContainer.resolve<T>(token);
}
