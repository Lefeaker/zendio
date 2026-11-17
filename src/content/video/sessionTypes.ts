import type { StorageAreaService } from '../../platform/interfaces/storage';
import type { IOptionsRepository } from '../../shared/repositories/IOptionsRepository';
import type { IVideoRepository } from '../../shared/repositories/IVideoRepository';
import type { UsageEventName, UsageEventParamMap } from '../../shared/types/analytics';
import type { VideoSessionViewFactory } from './application/videoSessionView';
import type { SupportProgressReporter } from '../runtime/supportProgress';
import type { VideoVisibleFrameScreenshotCapture } from './videoVisibleTabScreenshot';
import type { VideoScreenshotCacheRepository } from '../../shared/videoScreenshotCache/contracts';
import type { VideoScreenshotFrameCapture } from './videoScreenshotPreparationQueueTypes';
import type { SessionDraftStoragePolicy, VideoSessionDraftEnvelope } from '@shared/sessionDrafts';
import type { SessionDraftLeaseOwnerRegistry } from '../sessionDrafts/sessionDraftLeaseOwnerRegistry';

export type VideoSessionAddCaptureOptions = {
  comment?: string;
  captureScreenshot?: boolean;
  pauseVideo?: boolean;
  beginEditing?: boolean;
  resumePlayback?: boolean;
  collapseAfterCapture?: boolean;
};

export interface VideoSessionDependencies {
  viewFactory: VideoSessionViewFactory;
  optionsRepository: IOptionsRepository;
  videoRepository: IVideoRepository;
  optionsPageUrl?: string;
  storage: {
    local: StorageAreaService;
    sync: StorageAreaService;
  };
  captureVideoFrameScreenshot?: VideoScreenshotFrameCapture;
  captureVisibleVideoFrameScreenshot?: VideoVisibleFrameScreenshotCapture;
  screenshotCacheRepository?: VideoScreenshotCacheRepository;
  sessionDraftStoragePolicy?: SessionDraftStoragePolicy;
  sessionDraftLeaseOwners?: SessionDraftLeaseOwnerRegistry;
  initialClaimedDraft?: VideoSessionDraftEnvelope;
  onInitialDraftAdopted?: () => void;
  showSupportProgress?: SupportProgressReporter;
  trackUsageEvent?: <EventName extends UsageEventName>(
    event: EventName,
    params?: UsageEventParamMap[EventName]
  ) => Promise<void>;
}
