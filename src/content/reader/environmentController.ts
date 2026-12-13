import type { Messages, PageI18nController } from '@i18n';
import type { FragmentClipperOptions } from '../../shared/types/options';
import type { IOptionsRepository } from '../../shared/repositories/IOptionsRepository';
import { ensureContentI18n, subscribeContentI18n } from '../i18n/context';
import {
  DEFAULT_FRAGMENT_CONFIG,
  loadFragmentConfig,
  normalizeFragmentConfig
} from '../clipper/services/fragmentConfig';
import { DEFAULT_SESSION_MESSAGES, type ReaderSessionMessages } from './sessionMessages';

function mapMessagesFromLocale(msgs: Messages | null | undefined): ReaderSessionMessages {
  if (!msgs) {
    return DEFAULT_SESSION_MESSAGES;
  }
  return {
    panel: {
      title: msgs.readerPanelTitle,
      status: msgs.readerPanelStatus,
      counter: msgs.readerPanelCounter,
      counterZero: msgs.readerPanelCounterZero,
      finish: msgs.readerPanelFinish,
      cancel: msgs.readerPanelCancel,
      hint: msgs.readerPanelHint,
      highlightEditLabel: msgs.readerHighlightEditLabel,
      highlightDeleteLabel: msgs.readerHighlightDeleteLabel,
      highlightNoComment: msgs.readerHighlightNoComment,
      highlightSaveLabel: msgs.readerHighlightSaveLabel,
      highlightCancelLabel: msgs.readerHighlightCancelLabel,
      highlightEditPlaceholder: msgs.readerHighlightEditPlaceholder,
      highlightFocusLabel: msgs.readerHighlightFocusLabel
    },
    hintNoHighlights: msgs.readerHintNoHighlights,
    hintExporting: msgs.readerHintExporting,
    hintFailure: msgs.readerHintFailure,
    hintSelectionFailure: msgs.readerHintSelectionFailure
  };
}

export interface ReaderEnvironmentHandlers {
  onMessagesUpdate(messages: ReaderSessionMessages): void;
  onFragmentConfigUpdate(config: FragmentClipperOptions): void;
}

export interface ReaderEnvironmentState {
  controller: PageI18nController | null;
  messages: ReaderSessionMessages;
  fragmentConfig: FragmentClipperOptions;
}

export interface ReaderEnvironmentDependencies {
  doc: Document;
  optionsRepository: IOptionsRepository;
}

export class ReaderEnvironmentController {
  private startVersion = 0;
  private stopLanguageWatcher: (() => void) | null = null;
  private stopOptionsWatcher: (() => void) | null = null;

  constructor(
    private readonly deps: ReaderEnvironmentDependencies,
    private readonly handlers: ReaderEnvironmentHandlers
  ) {}

  async start(): Promise<ReaderEnvironmentState> {
    this.stop();
    const version = this.startVersion;
    const controller = await ensureContentI18n(this.deps.doc);
    let messages = mapMessagesFromLocale(controller?.getCurrentResource()?.messages);
    let fragmentConfig = DEFAULT_FRAGMENT_CONFIG;
    if (version !== this.startVersion) return { controller, messages, fragmentConfig };

    this.stopLanguageWatcher = subscribeContentI18n((resource) => {
      messages = mapMessagesFromLocale(resource.messages);
      this.handlers.onMessagesUpdate(messages);
    });

    let receivedOptions = false;
    const applyFragmentConfig = (config: FragmentClipperOptions) => {
      if (version !== this.startVersion) return;
      fragmentConfig = config;
      this.handlers.onFragmentConfigUpdate(config);
    };
    this.stopOptionsWatcher = this.deps.optionsRepository.onChange((options) => {
      receivedOptions = true;
      applyFragmentConfig(normalizeFragmentConfig(options.fragmentClipper));
    });
    if (!receivedOptions) {
      const initialConfig = await loadFragmentConfig(this.deps.optionsRepository);
      if (!receivedOptions) applyFragmentConfig(initialConfig);
    }

    return { controller, messages, fragmentConfig };
  }

  stop(): void {
    this.startVersion += 1;
    this.stopLanguageWatcher?.();
    this.stopLanguageWatcher = null;
    this.stopOptionsWatcher?.();
    this.stopOptionsWatcher = null;
  }
}
