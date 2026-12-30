import { cloneValue as clone } from '../../shared/utils/cloneValue';
import {
  IncompleteRoutingError,
  SyncedOptionsStorage,
  isRulePage
} from '../../shared/config/routingStorage';
import type { StorageService } from '../../platform/interfaces/storage';
import {
  decodeStoredOptions,
  type DecodedStoredOptions
} from '../../shared/config/storedOptionsCodec';
import type {
  PlainStructuredObject,
  PlainStructuredValue
} from '../../shared/config/losslessObjectBoundaryTypes';
import {
  composeDeviceLocalPrivacy,
  DeviceLocalPrivacyStore,
  DEVICE_LOCAL_PRIVACY_CONFIG_KEY,
  DEVICE_LOCAL_PRIVACY_CONSENT_KEY,
  DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY
} from '../../shared/config/deviceLocalPrivacy';
import {
  composeDeviceLocalVaultBindings,
  DEVICE_LOCAL_VAULT_BINDINGS_KEY,
  FOLDER_REVIEW_KEY,
  normalizeDeviceLocalVaultBindingSnapshot,
  type DeviceLocalVaultBindingSnapshot
} from '../../shared/config/deviceLocalVaultBindings';
import { readDeviceLocalVaultAuthoritativePublication } from '../../shared/config/deviceLocalVaultAuthoritativePublication';
import type {
  DeviceLocalVaultBindingRepository,
  OptionsRawStorageRepository
} from '../../shared/config/deviceLocalVaultRecoveryTransaction';
import { DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY } from '../../shared/config/deviceLocalVaultRecoveryTransaction';
export type {
  DeviceLocalPrivacyCommitter,
  DeviceLocalVaultBindingRepository,
  OptionsMutationVerification,
  OptionsRawStorageRepository
} from '../../shared/config/deviceLocalVaultRecoveryTransaction';
export {
  optionsRawSignature,
  optionsValuesEqual,
  optionsVerificationMatches
} from '../../shared/config/deviceLocalVaultBindings';
import { StorageError } from '../../shared/errors/repositoryErrors';
import type { CompleteOptions, PrivacyPreferencesOptions } from '../../shared/types/options';

export const OPTIONS_STORAGE_KEY = 'options';

export { optionsEnvelopeBytes } from '../../shared/config/routingStorage';

// Only the background mutation coordinator receives raw write access.
export class ChromeOptionsRepository
  implements OptionsRawStorageRepository, DeviceLocalVaultBindingRepository
{
  private readonly changeListeners = new Map<
    (options: CompleteOptions) => void,
    { signature: string | null; acceptInitial: (() => boolean) | undefined }
  >();
  private storageChangePending = false;
  private stopWatchingOptions: (() => void) | null = null;
  private stopWatchingRelated: Array<() => void> = [];
  private notificationTail: Promise<void> = Promise.resolve();
  private readonly synced: SyncedOptionsStorage;
  private notificationGeneration = 0;
  private readonly privacyStore: DeviceLocalPrivacyStore;

  constructor(private readonly storage: StorageService) {
    this.privacyStore = new DeviceLocalPrivacyStore(storage.local);
    this.synced = new SyncedOptionsStorage(storage.sync);
  }

  async readRaw(): Promise<PlainStructuredValue | null> {
    return (await this.readForMutation()).raw;
  }
  async readForMutation() {
    try {
      return clone(await this.synced.readSnapshot());
    } catch (error) {
      if (error instanceof IncompleteRoutingError) throw error;
      throw new StorageError('Failed to read raw options from chrome.storage', {
        cause: error,
        context: { storageKey: OPTIONS_STORAGE_KEY }
      });
    }
  }

  async readDecoded(): Promise<DecodedStoredOptions> {
    return readDeviceLocalVaultAuthoritativePublication({
      readJournal: () => this.storage.local.get(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY),
      readPhysical: () => this.readPhysicalDecoded(),
      // Don't enqueue a second recovery from a compensation notification.
      composePreimage: ({ portableRaw, privacy, bindings, recovering }) => {
        const decoded = this.composeDecoded(portableRaw, privacy, bindings);
        return recovering ? { ...decoded, automaticWritebackIsLossless: false } : decoded;
      }
    });
  }

  async get(): Promise<CompleteOptions> {
    return clone((await this.readDecoded()).runtime);
  }

  async writeRaw(value: PlainStructuredObject): Promise<void> {
    try {
      await this.synced.write(clone(value));
    } catch (error) {
      throw new StorageError('Failed to write raw options to chrome.storage', {
        cause: error,
        context: { storageKey: OPTIONS_STORAGE_KEY }
      });
    }
  }

  async readPrivacy(
    portableRaw: PlainStructuredValue | null = null
  ): Promise<PrivacyPreferencesOptions> {
    try {
      return (await this.privacyStore.read(portableRaw)).preferences;
    } catch (error) {
      throw new StorageError('Failed to read device-local privacy from chrome.storage', {
        cause: error,
        context: { storageKey: DEVICE_LOCAL_PRIVACY_CONSENT_KEY }
      });
    }
  }

  readFolderReview() {
    return this.storage.local.get<boolean>(FOLDER_REVIEW_KEY);
  }
  setFolderReview(needed: boolean) {
    return this.storage.local.set(FOLDER_REVIEW_KEY, needed);
  }
  async readVaultBindings(): Promise<DeviceLocalVaultBindingSnapshot> {
    return normalizeDeviceLocalVaultBindingSnapshot(
      await this.storage.local.get(DEVICE_LOCAL_VAULT_BINDINGS_KEY)
    );
  }

  async writeVaultBindings(snapshot: DeviceLocalVaultBindingSnapshot): Promise<void> {
    await this.storage.local.set(
      DEVICE_LOCAL_VAULT_BINDINGS_KEY,
      normalizeDeviceLocalVaultBindingSnapshot(snapshot)
    );
  }

  onChange(
    callback: (options: CompleteOptions) => void,
    acceptInitial?: () => boolean
  ): () => void {
    this.changeListeners.set(callback, { signature: null, acceptInitial });
    this.ensureStorageWatcher();
    this.requestNotification('initial state');

    return () => {
      this.changeListeners.delete(callback);
      if (this.changeListeners.size === 0) {
        this.storageChangePending = false;
        this.stopWatchingOptions?.();
        this.stopWatchingOptions = null;
        for (const stopWatching of this.stopWatchingRelated) stopWatching();
        this.stopWatchingRelated = [];
      }
    };
  }

  private ensureStorageWatcher(): void {
    if (this.stopWatchingOptions) return;
    this.stopWatchingOptions = this.storage.sync.watchKey<PlainStructuredValue | null>(
      OPTIONS_STORAGE_KEY,
      () => {
        this.requestNotification('sync options change');
      }
    );
    const emitLocalPrivacyChange = (): void => {
      this.requestNotification('local privacy change');
    };
    this.stopWatchingRelated = [
      this.storage.sync.watchAll((changes) => {
        if (!(OPTIONS_STORAGE_KEY in changes) && Object.keys(changes).some(isRulePage))
          this.requestNotification('sync options change');
      }),
      this.storage.local.watchKey(DEVICE_LOCAL_PRIVACY_CONSENT_KEY, emitLocalPrivacyChange),
      this.storage.local.watchKey(DEVICE_LOCAL_PRIVACY_CONFIG_KEY, emitLocalPrivacyChange),
      this.storage.local.watchKey(DEVICE_LOCAL_PRIVACY_TRANSACTION_KEY, emitLocalPrivacyChange),
      this.storage.local.watchKey(DEVICE_LOCAL_VAULT_BINDINGS_KEY, emitLocalPrivacyChange),
      this.storage.local.watchKey(DEVICE_LOCAL_VAULT_CLEANUP_JOURNAL_KEY, emitLocalPrivacyChange)
    ];
  }

  private async readPhysicalDecoded(): Promise<DecodedStoredOptions> {
    const { raw, pages } = await this.readForMutation();
    const [privacy, storedBindings, review] = await Promise.all([
      this.readPrivacy(raw),
      this.readVaultBindings(),
      this.readFolderReview()
    ]);
    const decoded = this.composeDecoded(raw, privacy, storedBindings);
    if (review) decoded.runtime.localFolderReview = true;
    return pages ? { ...decoded, automaticWritebackIsLossless: false } : decoded;
  }

  private composeDecoded(
    stored: PlainStructuredValue | null,
    privacy: PrivacyPreferencesOptions,
    storedBindings: DeviceLocalVaultBindingSnapshot
  ): DecodedStoredOptions {
    const decoded = decodeStoredOptions(stored);
    const runtime = composeDeviceLocalPrivacy(decoded.runtime, privacy);
    return { ...decoded, runtime: composeDeviceLocalVaultBindings(runtime, storedBindings) };
  }

  private requestNotification(
    reason: 'initial state' | 'sync options change' | 'local privacy change'
  ): void {
    // A new subscriber can coalesce with a pending storage event. Deliver that event to all.
    if (reason !== 'initial state') this.storageChangePending = true;
    const generation = ++this.notificationGeneration;
    const queued = this.notificationTail.then(async () => {
      if (generation !== this.notificationGeneration || this.changeListeners.size === 0) return;
      const options = await this.get();
      if (generation !== this.notificationGeneration || this.changeListeners.size === 0) return;
      const initial = !this.storageChangePending;
      this.storageChangePending = false;
      this.emitToListeners(options, initial);
    });
    this.notificationTail = queued.catch((error) => {
      if (generation === this.notificationGeneration) this.storageChangePending = false;
      console.error(`[ChromeOptionsRepository] Failed to emit ${reason}:`, error);
    });
  }

  private emitToListeners(options: CompleteOptions, initial: boolean): void {
    const signature = JSON.stringify(options);
    for (const [listener, entry] of this.changeListeners) {
      if (entry.signature === signature) continue;
      try {
        if (initial && entry.acceptInitial && !entry.acceptInitial()) continue;
        entry.signature = signature;
        listener(clone(options));
      } catch (error) {
        console.error('[ChromeOptionsRepository] onChange callback error:', error);
      }
    }
  }
}
