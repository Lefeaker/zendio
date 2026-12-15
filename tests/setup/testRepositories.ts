import { repositoryContainer } from '../../src/shared/di/serviceRegistry';
import { DI_TOKENS } from '../../src/shared/di/tokens';
import {
  MockOptionsRepository,
  MockMessagingRepository,
  MockYamlRepository,
  MockClipRepository,
  MockVideoRepository,
  MockReaderRepository
} from '../utils/repositories';

export function registerTestRepositories(): void {
  repositoryContainer.registerSingleton(
    DI_TOKENS.IOptionsRepository,
    () => new MockOptionsRepository()
  );
  repositoryContainer.registerSingleton(
    DI_TOKENS.IMessagingRepository,
    () => new MockMessagingRepository()
  );
  repositoryContainer.registerSingleton(DI_TOKENS.IYamlRepository, () => new MockYamlRepository());
  repositoryContainer.registerSingleton(DI_TOKENS.IClipRepository, () => new MockClipRepository());
  repositoryContainer.registerSingleton(
    DI_TOKENS.IVideoRepository,
    () => new MockVideoRepository()
  );
  repositoryContainer.registerSingleton(
    DI_TOKENS.IReaderRepository,
    () => new MockReaderRepository()
  );
}
