import type { Messages } from '@i18n';
import {
  DEFAULT_PRODUCTION_ENGLISH_MESSAGES,
  resolveSchemaMessage,
  type SchemaMessageKey
} from './schema/i18n';
import type { PreviewContent } from './types';

type ChangelogEntryDefinition = {
  version: string;
  date: string;
  summaryKey?: SchemaMessageKey;
  bulletKeys: readonly SchemaMessageKey[];
};

const CHANGELOG_TITLE_KEY: SchemaMessageKey = 'schemaResourceChangelogTitle';
const CHANGELOG_DESCRIPTION_KEY: SchemaMessageKey = 'schemaResourceChangelogDescription';
const CHANGELOG_HERO_PILLS = ['v0.4.1'] as const;

const CHANGELOG_ENTRY_DEFINITIONS: readonly ChangelogEntryDefinition[] = [
  {
    version: 'v0.4.1',
    date: '2026-12-25',
    summaryKey: 'schemaResourceChangelogV041Summary',
    bulletKeys: [
      'schemaResourceChangelogV041Export',
      'schemaResourceChangelogV041Drafts',
      'schemaResourceChangelogV041Settings'
    ]
  },
  {
    version: 'v0.4.0',
    date: '2026-12-14',
    summaryKey: 'schemaResourceChangelogV040Summary',
    bulletKeys: [
      'schemaResourceChangelogV040Bullet1',
      'schemaResourceChangelogV040Panels',
      'schemaResourceChangelogV040Recovery',
      'schemaResourceChangelogV040Browsers'
    ]
  },
  {
    version: 'v0.3.5',
    date: '2026-11-01',
    summaryKey: 'schemaResourceChangelogV035Summary',
    bulletKeys: [
      'schemaResourceChangelogV035Bullet1',
      'schemaResourceChangelogV035Bullet2',
      'schemaResourceChangelogV035Bullet3',
      'schemaResourceChangelogV035Bullet4',
      'schemaResourceChangelogV035Bullet5'
    ]
  },
  {
    version: 'v0.3.4',
    date: '2026-10-20',
    summaryKey: 'schemaResourceChangelogV034Summary',
    bulletKeys: [
      'schemaResourceChangelogV034Bullet1',
      'schemaResourceChangelogV034Bullet2',
      'schemaResourceChangelogV034Bullet3',
      'schemaResourceChangelogV034Bullet4',
      'schemaResourceChangelogV034Bullet5',
      'schemaResourceChangelogV034Bullet6'
    ]
  },
  {
    version: 'v0.3.3',
    date: '2026-10-09',
    summaryKey: 'schemaResourceChangelogV033Summary',
    bulletKeys: [
      'schemaResourceChangelogV033Bullet1',
      'schemaResourceChangelogV033Bullet2',
      'schemaResourceChangelogV033Bullet3',
      'schemaResourceChangelogV033Bullet4'
    ]
  },
  {
    version: 'v0.3.2',
    date: '2026-09-14',
    summaryKey: 'schemaResourceChangelogV032Summary',
    bulletKeys: [
      'schemaResourceChangelogV032Bullet1',
      'schemaResourceChangelogV032Bullet2',
      'schemaResourceChangelogV032Bullet3',
      'schemaResourceChangelogV032Bullet4',
      'schemaResourceChangelogV032Bullet5',
      'schemaResourceChangelogV032Bullet6'
    ]
  },
  {
    version: 'v0.3.1',
    date: '2026-09-13',
    summaryKey: 'schemaResourceChangelogV031Summary',
    bulletKeys: [
      'schemaResourceChangelogV031Bullet1',
      'schemaResourceChangelogV031Bullet2',
      'schemaResourceChangelogV031Bullet3',
      'schemaResourceChangelogV031Bullet4'
    ]
  },
  {
    version: 'v0.3.0',
    date: '2026-09-12',
    summaryKey: 'schemaResourceChangelogV030Summary',
    bulletKeys: [
      'schemaResourceChangelogV030Bullet1',
      'schemaResourceChangelogV030Bullet2',
      'schemaResourceChangelogV030Bullet3',
      'schemaResourceChangelogV030Bullet4',
      'schemaResourceChangelogV030Bullet5',
      'schemaResourceChangelogV030Bullet6',
      'schemaResourceChangelogV030Bullet7',
      'schemaResourceChangelogV030Bullet8'
    ]
  },
  {
    version: 'v0.2.1',
    date: '2026-06-29',
    summaryKey: 'schemaResourceChangelogV021Summary',
    bulletKeys: [
      'schemaResourceChangelogV021Bullet1',
      'schemaResourceChangelogV021Bullet2',
      'schemaResourceChangelogV021Bullet3',
      'schemaResourceChangelogV021Bullet4',
      'schemaResourceChangelogV021Bullet5'
    ]
  },
  {
    version: 'v0.2.0',
    date: '2026-06-10',
    summaryKey: 'schemaResourceChangelogV020Summary',
    bulletKeys: [
      'schemaResourceChangelogV020Bullet1',
      'schemaResourceChangelogV020Bullet2',
      'schemaResourceChangelogV020Bullet3',
      'schemaResourceChangelogV020Bullet4',
      'schemaResourceChangelogV020Bullet5',
      'schemaResourceChangelogV020Bullet6',
      'schemaResourceChangelogV020Bullet7',
      'schemaResourceChangelogV020Bullet8',
      'schemaResourceChangelogV020Bullet9',
      'schemaResourceChangelogV020Bullet10'
    ]
  },
  {
    version: 'v0.1.0',
    date: '2025-10-13',
    summaryKey: 'schemaResourceChangelogV010Summary',
    bulletKeys: [
      'schemaResourceChangelogV010Bullet1',
      'schemaResourceChangelogV010Bullet2',
      'schemaResourceChangelogV010Bullet3',
      'schemaResourceChangelogV010Bullet4',
      'schemaResourceChangelogV010Bullet5',
      'schemaResourceChangelogV010Bullet6'
    ]
  }
];

export function createChangelogResource(
  messages: Messages | null = DEFAULT_PRODUCTION_ENGLISH_MESSAGES
): PreviewContent['resources']['changelog'] {
  return {
    hero: {
      title: resolveSchemaMessage(messages, CHANGELOG_TITLE_KEY),
      description: resolveSchemaMessage(messages, CHANGELOG_DESCRIPTION_KEY),
      pills: [...CHANGELOG_HERO_PILLS],
      icon: 'history'
    },
    entries: CHANGELOG_ENTRY_DEFINITIONS.map((entry) => ({
      version: entry.version,
      date: entry.date,
      ...(entry.summaryKey
        ? {
            summary: resolveSchemaMessage(messages, entry.summaryKey)
          }
        : {}),
      bullets: entry.bulletKeys.map((key) => resolveSchemaMessage(messages, key))
    }))
  };
}

export const changelogResource = createChangelogResource();
