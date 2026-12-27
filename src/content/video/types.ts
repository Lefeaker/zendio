import type { VideoScreenshotCacheRef } from '../../shared/videoScreenshotCache/types';

import type { VideoCaptureScreenshot } from '../../shared/videoScreenshotCache/types';
export type {
  VideoCaptureScreenshot,
  VideoCaptureScreenshotContent
} from '../../shared/videoScreenshotCache/types';

export type VideoScreenshotState = 'off' | 'pending' | 'on' | 'requires-part';

export interface VideoTimestampCapture {
  kind: 'timestamp';
  id: string;
  timeSec: number;
  url: string;
  comment: string;
  createdAt: number;
  notebookTimestampHidden?: true;
  screenshotRequested?: boolean;
  screenshot?: VideoCaptureScreenshot;
  screenshotRef?: VideoScreenshotCacheRef;
  screenshotPreparationFailed?: true;
}

export interface VideoFragmentCapture {
  kind: 'fragment';
  id: string;
  timeSec?: number;
  comment: string;
  selectedText: string;
  selectedHtml: string;
  fragmentUrl: string;
  createdAt: number;
  wrapperId?: string;
}

export type VideoCapture = VideoTimestampCapture | VideoFragmentCapture;
