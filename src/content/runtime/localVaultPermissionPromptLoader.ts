import type { RuntimeService } from '../../platform/interfaces/runtime';
import type { LocalVaultPermissionPromptResponse } from '../../shared/types/localVaultPermission';
import type { LocalVaultPermissionPrompt } from './localVaultPermissionPrompt';

type LocalVaultPermissionPromptModule = typeof import('./localVaultPermissionPrompt');
type LoadLocalVaultPermissionPrompt = () => Promise<
  Pick<LocalVaultPermissionPromptModule, 'createLocalVaultPermissionPrompt'>
>;

export function createLazyLocalVaultPermissionPrompt(
  dependencies: { document: Document; runtime: RuntimeService; window: Window },
  loadPrompt: LoadLocalVaultPermissionPrompt = () => import('./localVaultPermissionPrompt')
): LocalVaultPermissionPrompt {
  let promptPromise: Promise<LocalVaultPermissionPrompt> | null = null;
  let prompt: LocalVaultPermissionPrompt | undefined;
  let generation = 0;

  return {
    cancel() {
      generation += 1;
      prompt?.cancel();
    },
    async request(message): Promise<LocalVaultPermissionPromptResponse> {
      const ownGeneration = ++generation;
      promptPromise ??= loadPrompt()
        .then(({ createLocalVaultPermissionPrompt }) => {
          prompt = createLocalVaultPermissionPrompt(dependencies);
          return prompt;
        })
        .catch((error) => {
          promptPromise = null;
          throw error;
        });
      try {
        const controller = await promptPromise;
        if (ownGeneration === generation) return controller.request(message);
        return { action: 'cancelled' };
      } catch {
        return { action: 'failed' };
      }
    }
  };
}
