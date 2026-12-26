import { FRAME_AVAILABLE } from './platforms/bilibiliPlayerBridge';
import {
  documentPlayer,
  mediaLoad,
  retireLoad,
  observeMediaEvent,
  observeBilibiliMedia
} from './platforms/bilibiliMedia';
import type { DocumentMutationHubApi } from '../runtime/documentMutationTypes';
import { addsBilibiliParts } from './platforms/bilibiliParts';
import { findVideoControlTarget, isIgnoredVideoMutationNode } from './videoPromptObserver';
import { watchVideoNavigation, type VideoNavigationWatcher } from './videoNavigationWatcher';

export interface VideoSessionLifecycleHandlers {
  onUrlChange(): void;
  onVideoElementChange(element: HTMLVideoElement | null): void;
}

export interface VideoSessionLifecycleDependencies {
  doc: Document;
  documentMutationHub?: DocumentMutationHubApi;
  locateVideoElement(): HTMLVideoElement | null;
  watchNavigation?: (doc: Document, onChange: () => void) => VideoNavigationWatcher;
}

const BILI_MEDIA_EVENTS = [
  FRAME_AVAILABLE,
  'loadstart',
  'loadedmetadata',
  'loadeddata',
  'canplay',
  'progress',
  'seeking',
  'seeked',
  'emptied',
  'error',
  'abort'
] as const;
const VIDEO_ELEMENT_EVENTS = [
  'loadedmetadata',
  'durationchange',
  'emptied',
  'play',
  'pause'
] as const;

export class VideoSessionLifecycle {
  private stopMediaObservation: (() => void) | undefined;
  private stopPartDiscovery: (() => void) | undefined;
  private navigation: EventTarget | undefined;
  private navigationWatcher: VideoNavigationWatcher | null = null;
  private currentVideo: HTMLVideoElement | null = null;
  private playerObserver: MutationObserver | null = null;

  constructor(
    private readonly deps: VideoSessionLifecycleDependencies,
    private readonly handlers: VideoSessionLifecycleHandlers
  ) {}

  start(): void {
    this.navigationWatcher =
      this.deps.watchNavigation?.(this.deps.doc, this.handleNavigation) ??
      watchVideoNavigation(this.deps.doc, this.handleNavigation);
    // Bilibili switches parts with pushState/replaceState, without a popstate event.
    const view = this.deps.doc.defaultView;
    if (view && /(^|\.)bilibili\.com$/u.test(view.location.hostname)) {
      this.stopPartDiscovery = this.deps.documentMutationHub?.subscribe({
        subscriberId: 'bilibili-part-list',
        filter: (record) => !isIgnoredVideoMutationNode(record.target) && addsBilibiliParts(record),
        callback: this.handleNavigation
      });
      // Non-bubbling media events on a replacement player bypass the old node.
      for (const event of BILI_MEDIA_EVENTS)
        this.deps.doc.addEventListener(event, this.handleMetadata, true);
      this.navigation = (view as Window & { navigation?: EventTarget }).navigation;
      this.navigation?.addEventListener('currententrychange', this.handleEntryChange);
    }
    if (!this.refreshVideoElement(true)) {
      this.startPlayerObserver();
    }
  }

  stop(): void {
    this.stopPartDiscovery?.();
    this.stopPartDiscovery = undefined;
    for (const event of BILI_MEDIA_EVENTS)
      this.deps.doc.removeEventListener(event, this.handleMetadata, true);
    this.navigation?.removeEventListener('currententrychange', this.handleEntryChange);
    this.navigation = undefined;
    this.navigationWatcher?.stop();
    this.navigationWatcher = null;
    this.detachVideoElement();
    this.playerObserver?.disconnect();
    this.playerObserver = null;
  }

  private attachVideoElement(video: HTMLVideoElement | null): void {
    if (this.currentVideo === video) {
      return;
    }
    this.detachVideoElement();
    this.currentVideo = video;
    if (
      video &&
      !documentPlayer(this.deps.doc) &&
      /(^|\.)bilibili\.com$/u.test(this.deps.doc.location.hostname)
    ) {
      const observer = observeBilibiliMedia(video, (event) => observeMediaEvent(video, event));
      this.stopMediaObservation = () => {
        observer.stop();
        // With no document observer, seeked can arrive while detached.
        // Drop the incomplete load so a later session must check it anew.
        if (mediaLoad(video).seekPending) retireLoad(video);
      };
    }
    for (const eventName of VIDEO_ELEMENT_EVENTS) {
      video?.addEventListener(eventName, this.handleVideoEvent, true);
    }
  }

  private detachVideoElement(): void {
    if (!this.currentVideo) {
      return;
    }
    for (const eventName of VIDEO_ELEMENT_EVENTS) {
      this.currentVideo.removeEventListener(eventName, this.handleVideoEvent, true);
    }
    this.stopMediaObservation?.();
    this.stopMediaObservation = undefined;
    this.currentVideo = null;
  }

  refreshVideoElement(notify = false): HTMLVideoElement | null {
    const video = this.deps.locateVideoElement();
    if (notify || video !== this.currentVideo) {
      this.attachVideoElement(video);
      this.handlers.onVideoElementChange(video);
    }
    return video;
  }

  private handleNavigation = (): void => {
    this.handlers.onUrlChange();
    this.refreshVideoElement();
  };

  private handleMetadata = (event: Event): void => {
    if (
      !(event.target instanceof HTMLVideoElement) ||
      event.target !== this.deps.locateVideoElement()
    )
      return;
    if (!documentPlayer(this.deps.doc)) observeMediaEvent(event.target, event);
    if (
      event.type === 'progress' ||
      event.type === 'seeking' ||
      event.type === 'abort' ||
      event.type === 'error'
    )
      return;
    if (event.type === 'loadedmetadata') this.handleNavigation();
    else this.refreshVideoElement(true);
  };

  private handleEntryChange = (event: Event): void => {
    if (
      'navigationType' in event &&
      (event.navigationType === 'push' || event.navigationType === 'replace')
    ) {
      this.handleNavigation();
    }
  };

  private handleVideoEvent = (): void => {
    this.refreshVideoElement(true);
  };

  private startPlayerObserver(): void {
    if (this.playerObserver || typeof MutationObserver === 'undefined') {
      return;
    }

    const controlTarget = findVideoControlTarget(this.deps.doc, this.deps.doc.location.href);
    const observeTarget = controlTarget?.parentElement ?? null;
    if (!observeTarget) {
      return;
    }

    this.playerObserver = new MutationObserver(() => {
      if (!this.refreshVideoElement()) return;
      this.playerObserver?.disconnect();
      this.playerObserver = null;
    });

    try {
      this.playerObserver.observe(observeTarget, { childList: true, subtree: true });
    } catch {
      this.playerObserver = null;
    }
  }
}
