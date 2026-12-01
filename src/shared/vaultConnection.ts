import type { RestOptions } from './types/options';
import type { VaultConfig } from './types/vault';
import { tryParseUrl } from './url';

/** A routing row owns its complete connection and any device-local folder. */
export function resolveVaultRestOptions(vault: VaultConfig) {
  const httpsUrl = vault.httpsUrl?.trim();
  const httpUrl = vault.httpUrl?.trim();
  return {
    baseUrl: httpsUrl || httpUrl || '',
    vault: vault.vault,
    apiKey: vault.apiKey?.trim() ?? '',
    ...(httpsUrl ? { httpsUrl } : {}),
    ...(httpUrl ? { httpUrl } : {}),
    ...(vault.localFolderId ? { localFolderId: vault.localFolderId } : {}),
    ...(vault.localFolderName ? { localFolderName: vault.localFolderName } : {})
  } satisfies RestOptions;
}

export function hasRestWriteTarget(config: RestOptions): boolean {
  const endpoints = hasExplicitRestEndpoints(config)
    ? [config.httpsUrl?.trim(), config.httpUrl?.trim()]
    : [config.baseUrl.trim()];
  return Boolean(config.vault.trim() && config.apiKey.trim() && endpoints.some(isRestEndpoint));
}

export function hasVaultWriteTarget(config: RestOptions): boolean {
  return Boolean(config.localFolderId?.trim()) || hasRestWriteTarget(config);
}

export function isRestEndpoint(url: string | undefined): boolean {
  const protocol = tryParseUrl(url)?.protocol;
  return protocol === 'http:' || protocol === 'https:';
}

/** Empty explicit fields clear REST access while the persisted base URL stays schema-valid. */
export function hasExplicitRestEndpoints(config: { httpsUrl?: string; httpUrl?: string }): boolean {
  return config.httpsUrl !== undefined || config.httpUrl !== undefined;
}

/** Represent a legacy base URL once when the Options editor creates its first Vault row. */
export function restEndpointsForVault(rest: RestOptions) {
  if (hasExplicitRestEndpoints(rest)) {
    return { httpsUrl: rest.httpsUrl ?? '', httpUrl: rest.httpUrl ?? '' };
  }
  const protocol = tryParseUrl(rest.baseUrl)?.protocol;
  return {
    httpsUrl: protocol === 'https:' ? rest.baseUrl : '',
    httpUrl: protocol === 'http:' ? rest.baseUrl : ''
  };
}
