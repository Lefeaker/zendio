import { RUNTIME_SURFACE_FALLBACK_MESSAGES as messages } from '@i18n/catalog/runtimeSurfaceFallbackMessages';
import type { RuntimeSurfaceContext } from '@ui/stitch-runtime';

export function surfaceMessage(t: RuntimeSurfaceContext['t'], key: keyof typeof messages): string {
  return t?.(key, messages[key]) ?? messages[key];
}
