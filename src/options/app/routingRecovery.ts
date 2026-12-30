import type { Messages } from '@i18n';
import type { IOptionsRepository } from '@shared/repositories';
import { IncompleteRoutingError } from '@shared/config/routingStorage';
import { OptionsMutationError } from '@shared/types/optionsMutationMessages';
import { parseConfigInput, readConfigTextFromClipboard } from '../services/configTransfer';

// A partial router must never mount the normal form with default destinations.
export function showRoutingRecovery(
  messages: Messages,
  repository: IOptionsRepository,
  snapshotId: string | undefined
) {
  const root = document.getElementById('optionsShellRoot');
  if (!root) throw new IncompleteRoutingError();
  const dialog = document.createElement('dialog');
  dialog.className = 'routing-review';
  dialog.setAttribute('aria-label', messages.configTransferTitle);
  const heading = document.createElement('h2');
  heading.textContent = messages.errorOptionsVaultConfigInvalid;
  const explanation = document.createElement('p');
  explanation.textContent = messages.routingLegacy + ' ' + messages.settingsTourTransfer;
  const notice = document.createElement('p');
  notice.setAttribute('role', 'alert');
  const reload = document.createElement('button');
  reload.textContent = messages.reloadButton;
  reload.onclick = () => location.reload();
  const restore = document.createElement('button');
  restore.textContent = messages.importConfigButton;
  restore.dataset.role = 'restore-routing-backup';
  restore.onclick = async () => {
    restore.disabled = true;
    let reloadRequired = false;
    try {
      const { options } = parseConfigInput(await readConfigTextFromClipboard());
      if (!options.vaultRouter?.vaults.length) throw new Error('INVALID_ROUTING_BACKUP');
      try {
        await repository.get();
        // A delayed page completed the original snapshot. Preserve it.
        location.reload();
        return;
      } catch (error) {
        if (!(error instanceof IncompleteRoutingError)) throw error;
        if (!snapshotId || snapshotId !== error.snapshotId)
          throw new OptionsMutationError('EXTERNAL_SYNC_CONFLICT');
      }
      if (!dialog.isConnected) return;
      if (!repository.restoreRouting || !snapshotId) throw new IncompleteRoutingError();
      await repository.restoreRouting(options, snapshotId);
      location.reload();
    } catch (error) {
      if (error instanceof OptionsMutationError && error.code === 'EXTERNAL_SYNC_CONFLICT') {
        reloadRequired = true;
        notice.textContent = messages.aiConfigConflict;
        return;
      }
      notice.textContent =
        error instanceof OptionsMutationError && error.code === 'OPTIONS_QUOTA_EXCEEDED'
          ? messages.autosaveQuotaGuidance
          : (messages.schemaMaintenanceActionFailureBody ?? messages.importParseFailed);
    } finally {
      restore.disabled = reloadRequired;
    }
  };
  dialog.oncancel = (event) => event.preventDefault();
  dialog.append(heading, explanation, notice, reload, restore);
  root.append(dialog);
  dialog.showModal();
  return () => dialog.remove();
}
