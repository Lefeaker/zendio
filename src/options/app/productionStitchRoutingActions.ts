import { getService, TOKENS } from '@shared/di';
import type { PlatformServices } from '@platform/types';
import type { IOptionsRepository } from '@shared/repositories';
import { resolveRepository } from '@shared/di/serviceRegistry';
import { DI_TOKENS } from '@shared/di/tokens';
import type { ActionRegistry } from '@options/schema-runtime/actionRuntime';
import type { PreviewContent, PreviewStoreState } from '@options/stitch/types';
import { resolveSchemaMessage } from '@options/stitch/schema/i18n';
import type { ProductionStitchActionGroupContext } from './productionStitchActionGroups';
import { resolveCanonicalVaultId } from '@shared/config/vaultRouterIdentity';
import { validRoutingPattern } from '@shared/vaultRouting';
import { showStatusMessage } from '@options/components/messages';
import { toStoredRuleType } from './productionStitchStorageSave';

export function createProductionRoutingActions(
  context: ProductionStitchActionGroupContext
): ActionRegistry<PreviewStoreState, PreviewContent> {
  return {
    'maintenance:reviewRouting': () =>
      context.runPersistenceTask('maintenance:reviewRouting', async () => {
        const { showRoutingReview } = await import('./routingReview');
        const messages = context.getMessages();
        if (messages && context.isActive())
          await showRoutingReview(
            getService<PlatformServices>(TOKENS.platformServices).storage,
            resolveRepository<IOptionsRepository>(DI_TOKENS.IOptionsRepository),
            messages,
            true
          );
      }),
    'routing:add': () => {
      const state = context.getState();
      state.routingRules = [
        ...state.routingRules,
        {
          pending: true,
          type: 'Domain',
          pattern: '',
          target: resolveCanonicalVaultId(context.getDraft().vaultRouter),
          priority: 50,
          enabled: true
        }
      ];
      context.render('storage');
    },
    'routing:remove': ({ args }) => {
      const index = Number(args[0] ?? -1);
      const state = context.getState();
      const removed = state.routingRules[index];
      if (!removed) return;
      state.routingRules = state.routingRules.filter((_, ruleIndex) => ruleIndex !== index);
      if (!removed.pending) {
        context.syncRoutingRulesToDraft();
        context.scheduleDraftSave();
      }
      context.render('storage');
    },
    'routing:updateField': ({ args, value }) => {
      const state = context.getState();
      const rule = state.routingRules[Number(args[0] ?? -1)];
      const field = String(args[1] ?? '');
      if (rule && field) {
        const type = field === 'type' ? String(value) : rule.type;
        const pattern = field === 'pattern' ? String(value) : rule.pattern;
        if (
          (field === 'pattern' ||
            (field === 'type' && pattern !== '') ||
            (field === 'enabled' && value && !rule.pending)) &&
          !validRoutingPattern(toStoredRuleType(type), pattern)
        ) {
          const messages = context.getMessages();
          context.render('storage');
          showStatusMessage(
            'error',
            resolveSchemaMessage(messages, 'aiConfigInvalidField', {
              field: resolveSchemaMessage(messages, 'rulePatternLabel')
            })
          );
          return;
        }
        if (field === 'enabled') rule.enabled = Boolean(value);
        else if (field === 'type' || field === 'target' || field === 'pattern')
          rule[field] = String(value);
        else return;
        if (field === 'pattern') delete rule.pending;
        if (rule.pending) return;
        context.syncRoutingRulesToDraft();
        context.scheduleDraftSave();
      }
    },
    'routing:updatePriority': ({ args, value }) => {
      const rule = context.getState().routingRules[Number(args[0] ?? -1)];
      if (rule) {
        rule.priority = typeof value === 'number' || value === '' ? value : Number(value);
        if (rule.pending) return;
        context.syncRoutingRulesToDraft();
        context.scheduleDraftSave();
      }
    }
  };
}
