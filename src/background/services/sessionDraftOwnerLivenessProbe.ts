import { isTabsBoundaryError } from '../../platform/interfaces/tabs';
import * as Draft from '../../shared/sessionDrafts';
import {
  commitSessionDraftMutation,
  type SessionDraftStorageSnapshot,
  type SessionDraftStoreStorage
} from './sessionDraftStoreStorage';
export interface SessionDraftStoreTransactionContext {
  storage: SessionDraftStoreStorage;
  documentId?: string | undefined;
  now: () => number;
  leaseId: () => string;
  probe: Draft.SessionDraftOwnerLivenessProbe;
  retention: Draft.SessionDraftRetentionPolicy;
  maxEntries: number;
  maxBytes: number;
}
export interface SessionDraftSelectionCandidate {
  key: string;
  record: Draft.SessionDraftRecord;
}
export function createProbeTarget(
  candidate: SessionDraftSelectionCandidate,
  now: number
): Draft.SessionDraftOwnerLivenessTarget | undefined {
  if (candidate.record.schemaVersion === 1) {
    const parsed = Draft.SessionDraftTrustedOwnerContextSchema.safeParse(
      candidate.record.legacyOwnerContext
    );
    return parsed.success
      ? { kind: 'legacy-v1', key: candidate.key, owner: parsed.data }
      : undefined;
  }
  const lease = candidate.record.lease;
  const documentId = lease && Draft.getSessionDraftLeaseDocumentId(lease.leaseId);
  return lease
    ? {
        kind: 'leased-v2',
        key: candidate.key,
        leaseId: lease.leaseId,
        owner: lease.owner,
        ...(documentId ? { documentId } : {}),
        ...(lease.leaseExpiresAt > now ? { requirePositiveInactiveEvidence: true } : {})
      }
    : undefined;
}

async function clearLegacyCleanup(
  context: SessionDraftStoreTransactionContext,
  snapshot: SessionDraftStorageSnapshot,
  key: string,
  envelope: Draft.SessionDraftEnvelope
): Promise<boolean> {
  const obligation = envelope.legacyCleanup;
  if (!obligation || obligation.v2Key !== key) return true;
  const raw = await context.storage.readLegacyValue(obligation.legacyKey);
  if (raw !== undefined) {
    const decoded = Draft.decodeLegacyVideoCapture(raw);
    const [rawDigest, canonicalDigest] = decoded.ok
      ? await Promise.all([
          Draft.digestLegacyVideoCaptureJson(decoded.rawCanonicalJson),
          Draft.digestLegacyVideoCaptureJson(decoded.canonicalJson)
        ])
      : [];
    if (
      !decoded.ok ||
      rawDigest !== obligation.rawDigest ||
      canonicalDigest !== obligation.canonicalDigest
    )
      return false;
    if (!(await context.storage.removeLegacyValue(obligation.legacyKey))) return false;
  }
  const cleared = { ...envelope };
  delete cleared.legacyCleanup;
  return (
    await commitSessionDraftMutation(context.storage, {
      snapshot,
      digest: obligation.requestDigest,
      receipts: snapshot.index.receipts,
      plan: {
        receipt: {
          requestId: `migration-recovery-${obligation.requestDigest.slice(0, 48)}`,
          operation: 'migrate',
          key,
          outcome: 'migrated',
          revision: cleared.revision
        },
        envelope: cleared
      },
      now: context.now(),
      retention: context.retention,
      maxEntries: context.maxEntries
    })
  ).ok;
}

export async function retrySessionDraftLegacyCleanup(
  context: SessionDraftStoreTransactionContext,
  snapshot: SessionDraftStorageSnapshot
): Promise<{ snapshot: SessionDraftStorageSnapshot; blocked: boolean }> {
  let current = snapshot;
  for (const item of [...current.records]) {
    if (item.record.schemaVersion !== 2 || !item.record.legacyCleanup) continue;
    if (!(await clearLegacyCleanup(context, current, item.key, item.record)))
      return { snapshot: current, blocked: true };
    const reloaded = await context.storage.load();
    if (!reloaded.ok) return { snapshot: current, blocked: true };
    current = reloaded.snapshot;
  }
  return { snapshot: current, blocked: false };
}

export const SESSION_DRAFT_OWNER_PROBE_TIMEOUT_MS = 1_000;
export interface SessionDraftOwnerLivenessProbeOptions {
  timeoutMs?: number;
  createProbeId?: () => string;
  setTimeout?: typeof globalThis.setTimeout;
  clearTimeout?: typeof globalThis.clearTimeout;
}
interface SessionDraftOwnerProbeTabs {
  get(tabId: number): Promise<chrome.tabs.Tab | undefined>;
  sendMessage(
    tabId: number,
    message: Draft.SessionDraftStoredValue,
    options?: { frameId?: number; documentId?: string }
  ): Promise<Draft.SessionDraftStoredValue>;
}
export function createSessionDraftOwnerLivenessProbe(
  tabs: SessionDraftOwnerProbeTabs,
  options: SessionDraftOwnerLivenessProbeOptions = {}
): Draft.SessionDraftOwnerLivenessProbe {
  const timeoutMs = options.timeoutMs ?? SESSION_DRAFT_OWNER_PROBE_TIMEOUT_MS;
  const createProbeId = options.createProbeId ?? (() => globalThis.crypto.randomUUID());
  const schedule = options.setTimeout ?? globalThis.setTimeout.bind(globalThis);
  const cancel = options.clearTimeout ?? globalThis.clearTimeout.bind(globalThis);
  return async (target) => {
    let tab: chrome.tabs.Tab | undefined;
    try {
      tab = await tabs.get(target.owner.tabId);
    } catch (error) {
      if (isTabsBoundaryError(error, 'TAB_NOT_FOUND')) return 'inactive';
      throw error;
    }
    if (!tab) return 'inactive';
    const legacy = target.kind === 'legacy-v1';
    const probeId = createProbeId();
    const request: Draft.SessionDraftOwnerProbeRequest = {
      type: Draft.SESSION_DRAFT_OWNER_PROBE_MESSAGE_TYPE,
      probeId,
      key: target.key,
      leaseId: target.kind === 'legacy-v1' ? 'legacy-owner-probe' : target.leaseId
    };
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
    const timeout = new Promise<'active' | 'inactive'>((resolve, reject) => {
      timeoutId = schedule(() => {
        if (legacy) resolve('active');
        else if (target.kind === 'leased-v2' && target.requirePositiveInactiveEvidence) {
          reject(new Error('SESSION_DRAFT_OWNER_PROBE_TIMEOUT'));
        } else resolve('inactive');
      }, timeoutMs);
    });
    const response = Promise.resolve(
      tabs.sendMessage(target.owner.tabId, request, {
        frameId: target.owner.frameId,
        ...(target.kind === 'leased-v2' && target.documentId
          ? { documentId: target.documentId }
          : {})
      })
    )
      .then((raw): 'active' | 'inactive' => {
        const parsed = Draft.SessionDraftOwnerProbeResponseSchema.safeParse(raw);
        if (!parsed.success || parsed.data.probeId !== probeId) {
          if (legacy) return 'active';
          throw new Error('SESSION_DRAFT_OWNER_PROBE_RESPONSE_INVALID');
        }
        if (target.kind === 'leased-v2' && target.requirePositiveInactiveEvidence) return 'active';
        return parsed.data.active ? 'active' : 'inactive';
      })
      .catch((error): 'active' | 'inactive' => {
        if (isTabsBoundaryError(error, 'NO_RECEIVER')) {
          if (
            target.kind === 'leased-v2' &&
            target.requirePositiveInactiveEvidence &&
            !error.definitive
          )
            throw error;
          return legacy ? 'active' : 'inactive';
        }
        throw error;
      });
    try {
      return await Promise.race([response, timeout]);
    } finally {
      if (timeoutId !== undefined) cancel(timeoutId);
    }
  };
}
