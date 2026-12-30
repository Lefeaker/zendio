import type { AutomaticVault } from '../../shared/vaultRouting';
import { z } from 'zod';
import type { Options } from '../store';
import type { ClipPayload } from '../../shared/types/clip';
import type { RequestDeadlineOptions } from '../../shared/utils/requestDeadline';
import {
  getNotePathTemplate,
  resolveTemplateKeyForPayloadType,
  toDownloadsFilename
} from '../../shared/exportDestination';
import { yamlConfigService } from '../../shared/services/yamlConfigService';
import { tryParseUrl } from '../../shared/url';
import { classifyClip } from '../services/classificationService';
import type { ClassificationResult } from '../../shared/schemas/classification.schema';
import { resolveClipDestination } from './clipRouteResolver';

const HEADER_LIMIT = 32_768;
const START = /^---(\r?\n)/u;
const END = /^---[\t ]*(?:\r?\n|$)/mu;
const TAGS_LINE = /^tags: (\[.*\])[\t ]*\r?$/mu;
const TAGS_KEY = /^(?:tags|"tags"|'tags')[\t ]*:/gmu;
const TAG = /^(?=.*[^\d/])[\p{L}\p{M}\p{N}_/-]+$/u;
const tagListSchema = z.array(z.string());

function readGeneratedHeader(markdown: string) {
  const header = markdown.slice(0, HEADER_LIMIT);
  const newline = START.exec(header)?.[1];
  if (!newline) return undefined;
  const openingLength = 3 + newline.length;
  const yaml = header.slice(openingLength);
  const closing = END.exec(yaml);
  if (!closing) return undefined;
  const frontMatter = yaml.slice(0, closing.index);
  const tags = TAGS_LINE.exec(frontMatter);
  if (!tags?.[1] || [...frontMatter.matchAll(TAGS_KEY)].length !== 1) return undefined;
  // Only edit the flow-style string lists emitted by Zendio's YAML generator.
  // Free-form/imported YAML and user-disabled tags stay byte-for-byte intact.
  try {
    const parsed = tagListSchema.safeParse(JSON.parse(tags[1]));
    if (!parsed.success) return undefined;
    return { tags: parsed.data, tagsLine: tags, frontMatter, openingLength, newline };
  } catch {
    return undefined;
  }
}

export function classifyForClipSave(
  options: Options,
  payload: ClipPayload,
  requestOptions: RequestDeadlineOptions,
  automatic?: AutomaticVault
): Promise<ClassificationResult> {
  const willUseResult =
    Boolean(options.classifier?.enabled) &&
    (readGeneratedHeader(payload.markdown) !== undefined ||
      usesClassifiedPlatform(options, payload, automatic));
  return classifyClip(options, payload, requestOptions, willUseResult);
}

function usesClassifiedPlatform(
  options: Options,
  payload: ClipPayload,
  automatic?: AutomaticVault
): boolean {
  const key = resolveTemplateKeyForPayloadType(payload);
  const existingPlatform = payload.meta?.platform;
  if (existingPlatform || (key !== 'ai' && existingPlatform === '')) return false;
  const template = getNotePathTemplate(options.templates, key);
  if (!template.includes('{platform}')) return false;
  return (
    resolveClipDestination(options, payload, automatic).destination === 'vault' ||
    toDownloadsFilename(template).includes('{platform}')
  );
}

export function classifiedNoteWriter(
  options: Options,
  payload: ClipPayload,
  result: ClassificationResult
): (markdown: string) => string {
  if (result.status !== 'success' || !readGeneratedHeader(payload.markdown))
    return (markdown) => markdown;
  const key = resolveTemplateKeyForPayloadType(payload);
  const yamlType =
    key === 'ai' ? 'ai_chat' : key === 'reading' || key === 'fragment' ? 'clipper' : key;
  const domain = payload.meta?.domain || tryParseUrl(payload.meta?.url)?.hostname;
  const configuredFields = options.yamlConfig
    ? yamlConfigService.resolveConfig(yamlType, options.yamlConfig, { ...(domain && { domain }) })
        .fields
    : [];
  const configured = new Set(configuredFields.map((field) => field.name));
  return (markdown) => applyClipClassificationMetadata(markdown, result, configured);
}

function boundedLabels(values: readonly string[] = []): string[] {
  return [
    ...new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value && value.length <= 80 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value))
    )
  ].slice(0, 20);
}

function applyClipClassificationMetadata(
  markdown: string,
  result: ClassificationResult,
  configured: ReadonlySet<string>
): string {
  const header = readGeneratedHeader(markdown);
  if (!header) return markdown;
  const { openingLength, newline, frontMatter, tagsLine, tags } = header;
  const existing = new Set(tags);
  const suggestions = boundedLabels(result.tags)
    .map((tag) => tag.replace(/^#/u, ''))
    .filter((tag) => TAG.test(tag) && !existing.has(tag));
  const topics = boundedLabels(result.topics);
  const [type] = boundedLabels(result.type ? [result.type] : []);
  const additions: string[] = [];
  if (
    topics.length &&
    !configured.has('classification_topics') &&
    !/^(?:classification_topics|"classification_topics"|'classification_topics')[\t ]*:/mu.test(
      frontMatter
    )
  )
    additions.push(`classification_topics: ${JSON.stringify(topics)}`);
  if (
    type &&
    !configured.has('classification_type') &&
    !/^(?:classification_type|"classification_type"|'classification_type')[\t ]*:/mu.test(
      frontMatter
    )
  )
    additions.push(`classification_type: ${JSON.stringify(type)}`);
  if (!suggestions.length && !additions.length) return markdown;

  const next = suggestions.length
    ? frontMatter.slice(0, tagsLine.index) +
      `tags: ${JSON.stringify([...tags, ...new Set(suggestions)])}` +
      (tagsLine[0].endsWith('\r') ? '\r' : '') +
      frontMatter.slice(tagsLine.index + tagsLine[0].length)
    : frontMatter;
  return (
    markdown.slice(0, openingLength) +
    next +
    additions.map((line) => line + newline).join('') +
    markdown.slice(openingLength + frontMatter.length)
  );
}
