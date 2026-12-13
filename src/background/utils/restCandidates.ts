import { configProvider } from '../../shared/config';
import { tryParseUrl } from '../../shared/url';
import { hasExplicitRestEndpoints, isRestEndpoint } from '../../shared/vaultConnection';

export interface RestConfig {
  baseUrl: string;
  httpsUrl?: string;
  httpUrl?: string;
  vault: string;
  apiKey: string;
}

export interface RestCandidate {
  url: string;
  protocol: string;
}

const REST_DEFAULTS = configProvider.getRestDefaults();
const CONFIGURED_HTTPS_LABEL = 'HTTPS (configured)';
const CONFIGURED_HTTP_LABEL = 'HTTP (configured)';

export function buildVaultUrl(baseUrl: string, vault: string, encodedPath: string): string {
  const trimmed = baseUrl.trim();
  const normalizedBase = normalizeVaultEndpointBase(stripTrailingSlash(trimmed), vault);
  const endsWithVaultOnly = /\/vault$/i.test(normalizedBase);

  let baseWithVault: string;
  if (endsWithVaultOnly) {
    baseWithVault = normalizedBase;
  } else {
    baseWithVault = joinUrl(normalizedBase, 'vault');
  }

  const safePath = encodedPath.trim();
  if (!safePath) {
    return `${baseWithVault}/`;
  }

  return joinUrl(baseWithVault, safePath);
}

export function isLocalAddress(url: string): boolean {
  const hostname = tryParseUrl(url)?.hostname;
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function createRestCandidates(
  config: RestConfig,
  encodedPath: string,
  vaultNameOrNull?: string | null // null 表示连接测试,跳过 vault 路径
): RestCandidate[] {
  const urlsToTry: RestCandidate[] = [];
  const httpsUrl = config.httpsUrl?.trim();
  const httpUrl = config.httpUrl?.trim();
  const baseUrl = config.baseUrl.trim();
  const vaultName = config.vault || REST_DEFAULTS.vault;

  const pushCandidate = (targetUrl: string | undefined, protocol: string) => {
    if (!targetUrl || !isRestEndpoint(targetUrl)) return;
    const normalizedBase = stripTrailingSlash(targetUrl);

    // ===== 修复:连接测试时不拼接 vault 路径 =====
    if (vaultNameOrNull === null) {
      // 连接测试模式:直接使用根 URL,不拼接 vault
      const rootUrl = normalizedBase + '/';
      addUniqueCandidate(urlsToTry, rootUrl, protocol);
      return;
    }

    // 正常模式:拼接 vault 路径(用于 clipper 写入)
    const effectiveVault = vaultNameOrNull ?? vaultName;

    const hasVaultInBase = /\/vault(\/|$)/i.test(normalizedBase);
    const vaultUrl = buildVaultUrl(targetUrl, effectiveVault, encodedPath);
    const protocolLabel = hasVaultInBase ? protocol : `${protocol} (vault)`;
    addUniqueCandidate(urlsToTry, vaultUrl, protocolLabel);
  };

  if (hasExplicitRestEndpoints(config)) {
    pushCandidate(httpsUrl, CONFIGURED_HTTPS_LABEL);
    pushCandidate(httpUrl, CONFIGURED_HTTP_LABEL);
    return urlsToTry;
  }

  // Legacy baseUrl-only connections retain same-host loopback probing.
  if (!isLocalAddress(baseUrl)) {
    pushCandidate(baseUrl, baseUrl.startsWith('https://') ? 'HTTPS' : 'HTTP');
    return urlsToTry;
  }

  if (baseUrl.startsWith('https://')) {
    pushCandidate(baseUrl, 'HTTPS');
    pushCandidate(baseUrl.replace(/^https:/, 'http:'), 'HTTP (same port)');
    const httpAltPort = baseUrl
      .replace(/^https:/, 'http:')
      .replace(`:${REST_DEFAULTS.httpsPort}`, `:${REST_DEFAULTS.httpPort}`);
    if (httpAltPort !== baseUrl.replace(/^https:/, 'http:')) {
      pushCandidate(httpAltPort, `HTTP (port ${REST_DEFAULTS.httpPort})`);
    }
    return urlsToTry;
  }

  pushCandidate(baseUrl, 'HTTP');
  pushCandidate(baseUrl.replace(/^http:/, 'https:'), 'HTTPS (same port)');
  const httpsAltPort = baseUrl
    .replace(/^http:/, 'https:')
    .replace(`:${REST_DEFAULTS.httpPort}`, `:${REST_DEFAULTS.httpsPort}`);
  if (httpsAltPort !== baseUrl.replace(/^http:/, 'https:')) {
    pushCandidate(httpsAltPort, `HTTPS (port ${REST_DEFAULTS.httpsPort})`);
  }

  return urlsToTry;
}

export function maskApiKey(target: string, apiKey: string): string {
  if (!apiKey) {
    return target;
  }
  return target.split(apiKey).join('***');
}

function addUniqueCandidate(list: RestCandidate[], url: string, protocol: string): void {
  if (list.some((candidate) => candidate.url === url)) {
    return;
  }
  list.push({ url, protocol });
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function normalizeVaultEndpointBase(baseUrl: string, vault: string): string {
  const safeVault = vault.trim();
  if (!safeVault) {
    return baseUrl;
  }
  const escapedVault = safeVault.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return baseUrl.replace(new RegExp(`/vault/${escapedVault}$`, 'i'), '/vault');
}

function joinUrl(base: string, segment: string): string {
  const normalizedBase = stripTrailingSlash(base);
  const normalizedSegment = segment.replace(/^[/]+/, '');
  if (!normalizedSegment) {
    return normalizedBase;
  }
  return `${normalizedBase}/${normalizedSegment}`;
}
