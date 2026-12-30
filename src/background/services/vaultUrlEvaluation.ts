import { getService, TOKENS } from '../../shared/di';
import type { PlatformServices } from '../../platform/types';
import { ensureLocalVaultOffscreenDocument } from '../../platform/chrome/localVaultOffscreenClient';
import { OFFSCREEN_ROUTING, runUrlWorker } from '../../platform/shared/vaultUrlWorker';
import { withRequestDeadline } from '../../shared/utils/requestDeadline';
import type { EvaluateUrls } from '../../shared/vaultRouting';

export const evaluateVaultUrls: EvaluateUrls = async ({ url, patterns }) => {
  const { runtime, messaging } = getService<PlatformServices>(TOKENS.platformServices);
  if (runtime.getBrowserTarget() === 'firefox')
    return runUrlWorker(runtime.getURL('vault-url-worker.js'), { url, patterns });
  return withRequestDeadline(2500, {}, async (request) => {
    if (!(await ensureLocalVaultOffscreenDocument(request.signal)))
      throw new Error('ROUTING_WORKER_UNAVAILABLE');
    request.check();
    return messaging.send<number>({ type: OFFSCREEN_ROUTING, url, patterns });
  });
};
