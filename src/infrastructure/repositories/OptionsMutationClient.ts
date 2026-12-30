import type { MessagingService } from '../../platform/interfaces/messaging';
import {
  encodeStoredOptionsReplacement,
  type DecodedStoredOptions
} from '../../shared/config/storedOptionsCodec';
import type { IOptionsRepository } from '../../shared/repositories/IOptionsRepository';
import type { CompleteOptions, StoredOptions } from '../../shared/types/options';
import {
  OptionsMutationError,
  confirmsOptionsMutation,
  createOptionsMutationRequest,
  isOptionsMutationResponse,
  type OptionsMutationCommand,
  type OptionsPatch
} from '../../shared/types/optionsMutationMessages';

export interface OptionsMutationReader {
  get(): Promise<CompleteOptions>;
  readDecoded(): Promise<DecodedStoredOptions>;
  onChange: IOptionsRepository['onChange'];
}

let requestSequence = 0;
type MutationResponseValue = Parameters<typeof isOptionsMutationResponse>[0];

function requestId(): string {
  requestSequence += 1;
  return `options-${Date.now().toString(36)}-${requestSequence.toString(36)}`;
}

function clone<T>(value: T): T {
  return globalThis.structuredClone(value);
}

export class OptionsMutationClient implements IOptionsRepository {
  constructor(
    private readonly reader: OptionsMutationReader,
    private readonly messaging: Pick<MessagingService, 'send'>
  ) {}

  async get(): Promise<CompleteOptions> {
    const decoded = await this.reader.readDecoded();
    if (decoded.automaticWritebackIsLossless && decoded.migrations.length > 0) {
      try {
        return clone((await this.send({ kind: 'migrate' })).snapshot);
      } catch (error) {
        console.warn('[OptionsMutationClient] Lossless migration writeback failed:', error);
      }
    }
    return clone(decoded.runtime);
  }

  async patch(
    patches: OptionsPatch | readonly OptionsPatch[],
    expected?: readonly OptionsPatch[]
  ): Promise<CompleteOptions> {
    const batch = Array.isArray(patches) ? patches : [patches];
    if (batch.length === 0) throw new OptionsMutationError('INVALID_OPTIONS_MUTATION');
    return clone(
      (await this.send({ kind: 'patch', patches: batch, ...(expected ? { expected } : {}) }))
        .snapshot
    );
  }

  async replace(options: StoredOptions | CompleteOptions): Promise<CompleteOptions> {
    const encoded = encodeStoredOptionsReplacement(options);
    if (!encoded.success) throw new OptionsMutationError('OPTIONS_REPLACEMENT_REJECTED');
    return clone((await this.send({ kind: 'replace', replacement: encoded.value })).snapshot);
  }

  async resolveRouting(choice: import('../../shared/config/routingCopies').RoutingChoice) {
    const id = requestId();
    const response = await this.messaging.send<MutationResponseValue>(
      createOptionsMutationRequest(id, choice)
    );
    if (isOptionsMutationResponse(response) && response.requestId === id && !response.success)
      throw new OptionsMutationError(response.errorCode);
    if (
      !response ||
      typeof response !== 'object' ||
      !('type' in response) ||
      response.type !== 'ROUTING_REVIEW_SAVED' ||
      !('requestId' in response) ||
      response.requestId !== id
    )
      throw new OptionsMutationError('OPTIONS_STORAGE_FAILURE');
  }

  async restoreRouting(options: StoredOptions, snapshotId: string): Promise<CompleteOptions> {
    const encoded = encodeStoredOptionsReplacement(options);
    if (!encoded.success || !snapshotId)
      throw new OptionsMutationError('OPTIONS_REPLACEMENT_REJECTED');
    return clone(
      (
        await this.send({
          kind: 'replace',
          replacement: encoded.value,
          recoverySnapshot: snapshotId
        })
      ).snapshot
    );
  }

  onChange(...args: Parameters<IOptionsRepository['onChange']>): () => void {
    return this.reader.onChange(...args);
  }

  private async send(command: OptionsMutationCommand) {
    const currentRequestId = requestId();
    const { kind } = command;
    const uncertain = (
      code: 'OPTIONS_MUTATION_AUTHORITY_UNAVAILABLE' | 'INVALID_OPTIONS_MUTATION'
    ) =>
      kind === 'patch' || kind === 'replace'
        ? new OptionsMutationError(code, async () => {
            try {
              const receipt = await this.messaging.send<MutationResponseValue>(
                createOptionsMutationRequest(currentRequestId, {
                  kind: kind === 'patch' ? 'patchReceipt' : 'replaceReceipt'
                })
              );
              return confirmsOptionsMutation(receipt, currentRequestId, kind);
            } catch {
              return false;
            }
          })
        : new OptionsMutationError(code);
    let response: MutationResponseValue;
    try {
      response = await this.messaging.send<MutationResponseValue>(
        createOptionsMutationRequest(currentRequestId, command)
      );
    } catch {
      throw uncertain('OPTIONS_MUTATION_AUTHORITY_UNAVAILABLE');
    }
    if (!isOptionsMutationResponse(response) || response.requestId !== currentRequestId) {
      throw uncertain('INVALID_OPTIONS_MUTATION');
    }
    if (response.success === true) return response.result;
    throw new OptionsMutationError(response.errorCode);
  }
}
