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
  const endpoints = [config.httpsUrl?.trim(), config.httpUrl?.trim()].filter(Boolean);
  return Boolean(
    config.vault.trim() &&
    config.apiKey.trim() &&
    (endpoints.length ? endpoints : [config.baseUrl.trim()]).some(isRestEndpoint)
  );
}

export function hasVaultWriteTarget(config: RestOptions): boolean {
  return Boolean(config.localFolderId?.trim()) || hasRestWriteTarget(config);
}

export function isRestEndpoint(url: string | undefined): boolean {
  const protocol = tryParseUrl(url)?.protocol;
  return protocol === 'http:' || protocol === 'https:';
}

/** Represent a legacy base URL once when the Options editor creates its first Vault row. */
export function restEndpointsForVault(rest: RestOptions) {
  if (rest.httpsUrl !== undefined || rest.httpUrl !== undefined) {
    return { httpsUrl: rest.httpsUrl ?? '', httpUrl: rest.httpUrl ?? '' };
  }
  const protocol = tryParseUrl(rest.baseUrl)?.protocol;
  return {
    httpsUrl: protocol === 'https:' ? rest.baseUrl : '',
    httpUrl: protocol === 'http:' ? rest.baseUrl : ''
  };
}
