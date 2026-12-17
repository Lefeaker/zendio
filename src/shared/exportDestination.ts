import { configProvider } from './config/provider';
import type { ClipPayload } from './types';
import type { ClassificationResult } from './schemas/classification.schema';
import type { OptionsState, TemplateOptions } from './types/options';
import type { ClipContext, VaultConfig } from './types/vault';
import { getDefaultRoutingVault, selectMatchingVault } from './vaultRouting';
import { toDownloadsFilename } from './downloadsFilename';
import { tryParseUrl } from './url';
import { truncateFileNamePart } from './paths/fileName';
import { populateNotePathTemplate } from './paths/notePathTemplate';
import { hasVaultWriteTarget, resolveVaultRestOptions } from './vaultConnection';

export type ExportDestinationKind = 'vault' | 'downloads';

export interface ExportDestinationSelection {
  kind: ExportDestinationKind | 'primary-vault';
  vaultId?: string;
}

export interface ExportDestinationOption {
  id: string;
  kind: ExportDestinationKind;
  label: string;
  path: string;
  selected: boolean;
}

export interface ExportDestinationPreview {
  kind: ExportDestinationKind;
  id: string;
  label: string;
  path: string;
  hasConfiguredVault: boolean;
  setupUrl?: string;
  options: ExportDestinationOption[];
}

export type ExportDestinationMetadata = ExportDestinationSelection;

export type TemplateKey = 'article' | 'video' | 'fragment' | 'reading' | 'ai';

const TEMPLATE_DEFAULTS = configProvider.getTemplates();

export const DOWNLOADS_DESTINATION_ID = 'downloads';
export const PRIMARY_VAULT_DESTINATION_ID = 'primary-vault';
export const VAULT_SETTINGS_SECTION = 'section-storage';
export const DEFAULT_SETUP_URL = `options/index.html#${VAULT_SETTINGS_SECTION}`;

export { toDownloadsFilename };

export function createExportDestinationMetadata(
  selection: ExportDestinationSelection
): ExportDestinationMetadata {
  return selection.kind === 'vault'
    ? { kind: 'vault', ...(selection.vaultId ? { vaultId: selection.vaultId } : {}) }
    : { kind: selection.kind };
}

export function parseExportDestinationMetadata(value: unknown): ExportDestinationSelection | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Partial<ExportDestinationMetadata>;
  if (candidate.kind === 'downloads' || candidate.kind === 'primary-vault') {
    return { kind: candidate.kind };
  }
  if (candidate.kind === 'vault') {
    if (
      candidate.vaultId !== undefined &&
      (typeof candidate.vaultId !== 'string' || !candidate.vaultId)
    )
      return null;
    return { kind: 'vault', ...(candidate.vaultId ? { vaultId: candidate.vaultId } : {}) };
  }
  return null;
}

export function parseExportDestinationId(id: string): ExportDestinationSelection {
  if (id === DOWNLOADS_DESTINATION_ID) {
    return { kind: 'downloads' };
  }
  if (id === PRIMARY_VAULT_DESTINATION_ID) return { kind: 'primary-vault' };
  if (id.startsWith('vault:')) return { kind: 'vault', vaultId: decodeURIComponent(id.slice(6)) };
  // Legacy UI ids denote actual vaults; an unavailable id must never become primary REST.
  return { kind: 'vault', vaultId: id };
}

export function exportDestinationId(selection: ExportDestinationSelection): string {
  return selection.kind === 'vault'
    ? `vault:${encodeURIComponent(selection.vaultId ?? '')}`
    : selection.kind;
}

export function buildExportDestinationPreview(args: {
  options: OptionsState;
  payload: ClipPayload;
  selection?: ExportDestinationSelection | null;
  selectionLabel?: string;
  setupUrl?: string;
}): ExportDestinationPreview {
  const configuredVaults = getConfiguredVaults(args.options);
  const hasConfiguredVault = hasConfiguredVaultTarget(args.options, configuredVaults);
  const fallbackPath = resolveExportPath(
    args.options.templates,
    args.payload,
    {
      status: 'fallback',
      fallbackReason: 'disabled',
      topics: [],
      tags: [],
      ...(args.payload.type !== undefined && { type: args.payload.type }),
      ...(args.payload.meta?.platform !== undefined && { ai_platform: args.payload.meta.platform })
    },
    args.options.domainMappings
  );
  const downloadsPath = toDownloadsFilename(fallbackPath);

  const routedVault = selectVaultForPreview(args.options, args.payload);
  const requestedSelection = args.selection ?? null;
  const selected: ExportDestinationSelection =
    requestedSelection && (requestedSelection.kind !== 'vault' || requestedSelection.vaultId)
      ? requestedSelection
      : routedVault && configuredVaults.some((vault) => vault.id === routedVault.id)
        ? { kind: 'vault', vaultId: routedVault.id }
        : !routedVault && hasVaultWriteTarget(args.options.rest)
          ? { kind: 'primary-vault' }
          : { kind: 'downloads' };
  const selectedId = exportDestinationId(selected);

  const vaultOptions: ExportDestinationOption[] = configuredVaults.map((vault) => ({
    id: exportDestinationId({ kind: 'vault', vaultId: vault.id }),
    kind: 'vault',
    label: vault.name || vault.vault,
    path: fallbackPath,
    selected: selected.kind === 'vault' && selected.vaultId === vault.id
  }));

  const defaultRestOption: ExportDestinationOption | null =
    (configuredVaults.length === 0 || selected.kind === 'primary-vault') &&
    hasVaultWriteTarget(args.options.rest)
      ? {
          id: PRIMARY_VAULT_DESTINATION_ID,
          kind: 'vault',
          label: args.options.rest.vault,
          path: fallbackPath,
          selected: selected.kind === 'primary-vault'
        }
      : null;

  const downloadsOption: ExportDestinationOption = {
    id: DOWNLOADS_DESTINATION_ID,
    kind: 'downloads',
    label: 'Downloads',
    path: downloadsPath,
    selected: selected.kind === 'downloads'
  };

  const options = [
    ...vaultOptions,
    ...(defaultRestOption ? [defaultRestOption] : []),
    downloadsOption
  ];
  const selectedOption =
    options.find((option) => option.selected) ??
    (selected.kind !== 'downloads'
      ? {
          id: selectedId,
          kind: 'vault' as const,
          label:
            args.selectionLabel ??
            (selected.kind === 'primary-vault'
              ? args.options.rest.vault
              : args.options.vaultRouter?.vaults.find((vault) => vault.id === selected.vaultId)
                  ?.name) ??
            'Obsidian',
          path: fallbackPath
        }
      : downloadsOption);

  return {
    kind: selectedOption.kind,
    id: selectedOption.id,
    label: selectedOption.label,
    path: selectedOption.path,
    hasConfiguredVault,
    ...(!hasConfiguredVault ? { setupUrl: args.setupUrl ?? DEFAULT_SETUP_URL } : {}),
    options
  };
}

export function resolveExportPath(
  templates: TemplateOptions,
  payload: ClipPayload,
  classification: Partial<ClassificationResult> = {},
  domainMappings?: Record<string, string>
): string {
  const exportStartedAt = payload.meta?.pathTimestamp ?? payload.meta?.exportStartedAt;
  const createdAt = new Date(
    typeof exportStartedAt === 'number' &&
      Number.isInteger(exportStartedAt) &&
      exportStartedAt >= 0 &&
      exportStartedAt <= 8_640_000_000_000_000
      ? exportStartedAt
      : Date.now()
  );
  const yyyy = createdAt.getFullYear();
  const monthTwoDigit = String(createdAt.getMonth() + 1).padStart(2, '0');
  const dd = String(createdAt.getDate()).padStart(2, '0');
  const hourTwoDigit = String(createdAt.getHours()).padStart(2, '0');
  const minuteTwoDigit = String(createdAt.getMinutes()).padStart(2, '0');
  const secondTwoDigit = String(createdAt.getSeconds()).padStart(2, '0');
  const title = (payload.title || 'Untitled').replace(/[\\/:*?"<>|]/g, '_');
  const titleSuffix =
    payload.type === 'clipper'
      ? (title.match(/ \d{4}-\d{2}-\d{2}T\d{2}_\d{2}_\d{2}(?:-op_[a-z0-9]{6,24})?$/u)?.[0] ?? '')
      : '';
  const key = resolveTemplateKeyForPayloadType(payload);
  const template = getNotePathTemplate(templates, key);
  const platform =
    key === 'ai'
      ? payload.meta?.platform || classification.ai_platform || 'chat'
      : (payload.meta?.platform ??
        classification.ai_platform ??
        (key === 'video' ? 'video' : key === 'article' ? 'article' : 'clipper'));
  return populateNotePathTemplate(
    template,
    {
      platform,
      domain:
        key === 'ai'
          ? resolveDomain(payload, domainMappings)
          : safe(resolveDomain(payload, domainMappings)),
      yyyy: String(yyyy),
      mm: monthTwoDigit,
      dd,
      HH: hourTwoDigit,
      slug: title.toLowerCase().replace(/\s+/g, '-'),
      title,
      HHmmss: `${hourTwoDigit}${minuteTwoDigit}${secondTwoDigit}`,
      HHmm: `${hourTwoDigit}${minuteTwoDigit}`,
      ss: secondTwoDigit
    },
    titleSuffix
  );
}

export function getConfiguredVaults(options: OptionsState): VaultConfig[] {
  return enabledVaults(options).filter((vault) =>
    hasVaultWriteTarget(resolveVaultRestOptions(vault))
  );
}

export function hasConfiguredVaultTarget(
  options: OptionsState,
  vaults = getConfiguredVaults(options)
): boolean {
  return vaults.length > 0 || hasVaultWriteTarget(options.rest);
}

export function selectVaultForPreview(
  options: OptionsState,
  payload: ClipPayload,
  vaults = enabledVaults(options)
): VaultConfig | null {
  if (!options.vaultRouter || vaults.length === 0) {
    return null;
  }
  const config = { ...options.vaultRouter, vaults };
  return (
    selectMatchingVault(config, buildClipContext(payload))?.vault ?? getDefaultRoutingVault(config)
  );
}

function enabledVaults(options: OptionsState): VaultConfig[] {
  return (options.vaultRouter?.vaults ?? []).filter((vault) => vault.enabled !== false);
}

function buildClipContext(payload: ClipPayload): ClipContext {
  return {
    url: payload.meta?.url ?? '',
    domain: payload.meta?.domain ?? deriveDomain(payload.meta?.url),
    title: payload.title ?? 'Untitled',
    content: payload.markdown.slice(0, 2000),
    type: payload.type === 'ai_chat' ? 'ai_chat' : 'article'
  };
}

export function resolveTemplateKeyForPayloadType(
  payload: Pick<ClipPayload, 'type' | 'meta'>
): TemplateKey {
  if (payload.type === 'clipper') {
    return payload.meta?.readerMode ? 'reading' : 'fragment';
  }
  if (payload.type === 'video') {
    return 'video';
  }
  return payload.type === 'ai_chat' ? 'ai' : payload.type === 'fragment' ? 'fragment' : 'article';
}

export function getNotePathTemplate(templates: TemplateOptions, key: TemplateKey): string {
  const value = templates[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : TEMPLATE_DEFAULTS[key];
}

function safe(value: string | undefined): string {
  if (!value) return 'note';
  return truncateFileNamePart(value.replace(/[\\/:*?"<>|]/g, '_'));
}

function resolveDomain(payload: ClipPayload, domainMappings?: Record<string, string>): string {
  const urlDomain = deriveDomain(payload.meta?.url);
  const domain = payload.meta?.domain || urlDomain || 'unknown';
  return domainMappings?.[domain] ?? domain;
}

function deriveDomain(url?: string): string {
  const parsed = tryParseUrl(url);
  return parsed?.hostname ?? '';
}
