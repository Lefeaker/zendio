/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BilibiliVideoPlatform } from '@content/video/platforms/bilibiliPlatform';
import { createContext, withScheduledRestore } from './bilibiliVideoPlatformFixtures';

function requireElement(selector: string, root: ParentNode = document) {
  const element = root.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error('Missing fixture element: ' + selector);
  return element;
}

describe('BilibiliVideoPlatform', () => {
  it('only accepts the bounded player identity format', async () => {
    const { parsePlayerReading } = await import('@content/video/platforms/bilibiliPlayerBridge');
    expect(parsePlayerReading('BV1browser:2:22222222:1')).toEqual({
      bvid: 'BV1browser',
      part: 2,
      cid: '22222222',
      media: true
    });
    expect(parsePlayerReading('conflict')).toBe('conflict');
    for (const bad of [
      null,
      {},
      false,
      'x'.repeat(110),
      'BV1browser:02:22222222:1',
      'BV1browser:3:22:1',
      'BV1browser:2:22222222:0:1',
      'BV1browser:2:22222222:2'
    ])
      expect(parsePlayerReading(bad)).toBeUndefined();
  });

  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = '';
    vi.useRealTimers();
  });

  it('activates on bilibili hosts and formats bilibili titles', () => {
    const platform = new BilibiliVideoPlatform(createContext(document));

    expect(
      platform.shouldActivate({ location: { hostname: 'www.bilibili.com' } } as Document)
    ).toBe(true);
    expect(platform.formatVideoTitle('测试视频___哔哩哔哩_bilibili')).toBe('测试视频');
    expect(platform.formatVideoTitle('   ')).toBeNull();
  });

  it('leaves single videos and a playlist of other BVs unnumbered', () => {
    const platform = new BilibiliVideoPlatform(createContext(document));
    const canonicalUrl = 'https://www.bilibili.com/video/BV1xx411c7mD';
    const ctx = { canonicalUrl, currentUrl: canonicalUrl, videoId: 'BV1xx411c7mD' };
    expect(platform.buildTimestampUrl(5, ctx)).toBe(canonicalUrl + '?t=5');
    document.body.innerHTML =
      '<div class="video-pod__list"><a href="https://www.bilibili.com/video/BV1xx411c7mE?p=2">Other</a></div>';
    expect(platform.buildTimestampUrl(5, ctx)).toBe(canonicalUrl + '?t=5');
    platform.dispose();
  });

  it('rejects a playlist position as a part and distinguishes an isolated p=1 from a same-BV list', async () => {
    const { currentBilibiliPart } = await import('@content/video/platforms/bilibiliParts');
    const base = 'https://www.bilibili.com/video/BV1xx411c7mD';
    expect(currentBilibiliPart(document, new URL(base + '?p=1'))).toBeUndefined();
    document.body.innerHTML = `<div class="video-episode-card__entry" data-index="0"><a href="${base}X">Other BV</a></div>
    <div class="video-episode-card__entry is-active" data-index="1"><a href="${base}">Current</a></div>`;
    expect(currentBilibiliPart(document, new URL(base))).toBeUndefined();
    document.body.innerHTML = `<div id="multi_page"><ul class="cur-list"><li class="on"><a href="${base}?p=1">A</a></li><li><a href="${base}?p=2">B</a></li></ul></div>`;
    expect(currentBilibiliPart(document, new URL(base))).toBe(1);
    expect(currentBilibiliPart(document, new URL(base + '?p=2'))).toBe(2);
  });

  it('reads a linkless multipart counter without using the position of a collection item', async () => {
    const { currentBilibiliPart } = await import('@content/video/platforms/bilibiliParts');
    const url = new URL('https://www.bilibili.com/video/BV1xx411c7mD');
    document.body.innerHTML =
      '<div class="video-pod"><div class="video-pod__header"><div class="amt">（1/164）</div></div><div class="video-pod__list multip list"><div class="video-pod__item active" data-key="710"></div></div></div>';
    expect(currentBilibiliPart(document, url)).toBe(1);
    const counter = requireElement('.amt');
    counter.textContent = '（2/164）';
    expect(currentBilibiliPart(document, url)).toBe(2);
    counter.textContent = '（1/1）';
    expect(currentBilibiliPart(document, url)).toBeUndefined();
    counter.textContent = '（2/164）';
    requireElement('.video-pod__list').classList.remove('multip');
    expect(currentBilibiliPart(document, url)).toBeUndefined();
  });

  it('ignores invalid clock fields instead of normalizing them into episode lengths', async () => {
    const { episodeAtPosition } = await import('@content/video/platforms/bilibiliParts');
    const list = document.createElement('div');
    list.innerHTML = '<div class="video-pod__item active"><span class="duration"></span></div>';
    const seconds = (clock: string) => {
      requireElement('.duration', list).textContent = clock;
      return episodeAtPosition({ part: 1, total: 2, list })?.seconds;
    };
    expect(seconds('00:75')).toBeUndefined();
    expect(seconds('01:60:00')).toBeUndefined();
    expect(seconds('60:00')).toBeUndefined();
    expect(seconds('1:2:03')).toBeUndefined();
    expect(seconds('1:02:03')).toBe(3723);
    expect(seconds('01:15')).toBe(75);
  });

  it('checks the selected episode against media requests from the current load only', async () => {
    const { episodeEvidence } = await import('@content/video/platforms/bilibiliMedia');
    document.body.innerHTML =
      '<div class="video-pod"><div class="video-pod__header"><div class="amt">（2/3）</div></div><div class="video-pod__list multip"><div class="video-pod__item" data-key="11111111"><span class="duration">06:54</span></div><div class="video-pod__item active" data-key="22222222"><span class="duration">06:56</span></div><div class="video-pod__item" data-key="33333333"><span class="duration">07:02</span></div></div></div>';
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { value: 416 });
    const segment = (cid: string, startTime: number, host = 'media.bilivideo.com') => ({
      name: 'https://' + host + '/path/' + cid + '-1-30080.m4s?x=1',
      startTime
    });
    const entries = [
      segment('11111111', 1),
      segment('11111111', 12, 'unrelated.example'),
      segment('22222222', 13)
    ];
    const source = { src: 'blob:example', stream: null, href: document.location.href, start: 10 };
    const previous = Object.getOwnPropertyDescriptor(performance, 'getEntriesByType');
    const read = vi.fn(() => entries);
    Object.defineProperty(performance, 'getEntriesByType', { configurable: true, value: read });
    try {
      const current = { ...source };
      expect(episodeEvidence(video, current, 2)).toBe('unverified');
      expect(episodeEvidence(video, current, 3)).toBe('conflict');
      entries.push(segment('33333333', 16));
      expect(episodeEvidence(video, current, 2)).toBe('unverified');
      expect(read).toHaveBeenCalledOnce();
      expect(episodeEvidence(video, { ...source }, 2)).toBe('mixed');
      expect(episodeEvidence(video, { ...source, start: 20 }, 2)).toBe('unverified');
      expect(episodeEvidence(video, { ...source, start: 15 }, 2)).toBe('conflict');
      const direct = { ...source, src: segment('22222222', 0).name };
      expect(episodeEvidence(video, direct, 2)).toBe('match');
      const first = requireElement('.video-pod__item');
      first.dataset.key = '22222222';
      expect(episodeEvidence(video, direct, 2)).toBe('unverified');
      expect(episodeEvidence(video, current, 2)).toBe('unverified');
      first.dataset.key = '11111111';
      requireElement('.duration').textContent = '06:56';
      expect(episodeEvidence(video, current, 2)).toBe('unverified');
      requireElement('.amt').textContent = '（3/3）';
      expect(episodeEvidence(video, current, 3)).toBe('conflict');
      requireElement('.amt').textContent = '（2/3）';
      requireElement('.active .duration').textContent = '07:02';
      expect(episodeEvidence(video, current, 2)).toBe('conflict');
    } finally {
      if (previous) Object.defineProperty(performance, 'getEntriesByType', previous);
      else Reflect.deleteProperty(performance, 'getEntriesByType');
    }
  });

  it('waits for seeked even when timeupdate already sees a ready clock', async () => {
    const { mediaLoad, decoded, observeMediaEvent } =
      await import('@content/video/platforms/bilibiliMedia');
    const video = document.createElement('video');
    Object.defineProperties(video, {
      currentSrc: { value: 'blob:seek' },
      readyState: { value: HTMLMediaElement.HAVE_ENOUGH_DATA },
      seeking: { value: false },
      buffered: { value: { length: 1 } }
    });
    const load = mediaLoad(video);
    for (const changed of [false, true]) {
      observeMediaEvent(video, new Event('seeking'));
      // A foreign segment can also arrive after seeking started.
      load.sawOtherCid = changed;
      observeMediaEvent(video, new Event('timeupdate'));
      expect(decoded(video)).toBe(false);
      observeMediaEvent(video, new Event('canplay'));
      expect(decoded(video)).toBe(false);
      observeMediaEvent(video, new Event('seeked'));
      expect(decoded(video)).toBe(true);
      expect(mediaLoad(video) === load).toBe(!changed);
    }
  });

  it('keeps the initial CID and only retires the frame after a foreign segment and playback event', async () => {
    const { mediaLoad, observeBilibiliSegments, episodeEvidence, recordBilibiliFrame } =
      await import('@content/video/platforms/bilibiliMedia');
    const video = document.createElement('video');
    Object.defineProperty(video, 'currentSrc', { value: 'blob:active' });
    Object.defineProperty(video, 'readyState', { value: 4 });
    const disconnect = vi.fn();
    const observe = vi.fn();
    const entry = { name: 'https://media.bilivideo.com/a/33333333-1-30080.m4s', startTime: 350 };
    let entries = [entry];
    class SegmentObserver {
      static supportedEntryTypes = ['resource'];
      observe = observe;
      disconnect = disconnect;
      takeRecords() {
        return entries;
      }
    }
    vi.stubGlobal('PerformanceObserver', SegmentObserver);
    try {
      const stop = observeBilibiliSegments(video);
      expect(observe).toHaveBeenCalledWith({ entryTypes: ['resource'] });
      stop?.();
      expect(disconnect).toHaveBeenCalledOnce();
      const deliver = (...names: string[]) => {
        entries = names.map((name) => ({ ...entry, name }));
        observeBilibiliSegments(video)?.();
      };
      const active = mediaLoad(video);
      expect(active.cid).toBe('33333333');
      episodeEvidence(video, active, 3);
      const other = entry.name.replace('33333333', '22222222');
      deliver(entry.name, other.replace('media.bilivideo.com', 'unrelated.example'));
      recordBilibiliFrame(video);
      expect(mediaLoad(video)).toBe(active);
      deliver(other);
      expect(mediaLoad(video)).toBe(active);
      expect(active.cid).toBe('33333333');
      recordBilibiliFrame(video);
      expect(mediaLoad(video)).not.toBe(active);
      expect(mediaLoad(video).cid).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('builds timestamp urls with active episode fallback', () => {
    document.body.innerHTML =
      '<div class="video-episode-card__entry is-active" data-index="2"></div>';
    const platform = new BilibiliVideoPlatform(createContext(document));

    const url = platform.buildTimestampUrl(135, {
      canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
      currentUrl: document.location.href,
      videoId: 'BV1xx411c7mD'
    });

    expect(url).toBe('https://www.bilibili.com/video/BV1xx411c7mD?t=135&p=3');
  });

  it('returns null for invalid timestamp base urls and ignores unrelated mutations', () => {
    vi.useFakeTimers();
    const scheduleRestore = vi.fn();
    const context = withScheduledRestore(createContext(document), scheduleRestore);
    const platform = new BilibiliVideoPlatform(context);

    expect(
      platform.buildTimestampUrl(15, {
        canonicalUrl: 'not-a-url',
        currentUrl: 'still-bad',
        videoId: null
      })
    ).toBeNull();

    context.__mocks.emitDocumentMutations([
      {
        type: 'childList',
        addedNodes: [document.createElement('div')],
        removedNodes: [],
        target: document.body,
        attributeName: null,
        attributeNamespace: null,
        nextSibling: null,
        oldValue: null,
        previousSibling: null
      } as unknown as MutationRecord
    ]);

    vi.advanceTimersByTime(110);
    expect(scheduleRestore).not.toHaveBeenCalled();
  });

  it('does not activate on non-bilibili hosts and preserves existing page param in timestamp urls', () => {
    const platform = new BilibiliVideoPlatform(createContext(document));

    expect(platform.shouldActivate({ location: { hostname: 'example.com' } } as Document)).toBe(
      false
    );
    expect(
      platform.buildTimestampUrl(45, {
        canonicalUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=4',
        currentUrl: document.location.href,
        videoId: 'BV1xx411c7mD'
      })
    ).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=4&t=45');
  });

  it('uses current url when canonical url is missing, keeps page param, and returns null for empty formatted titles', () => {
    const platform = new BilibiliVideoPlatform(createContext(document));
    const activeEpisode = document.createElement('div');
    activeEpisode.className = 'video-episode-card__entry is-active';
    activeEpisode.setAttribute('data-index', '0');
    document.body.appendChild(activeEpisode);

    expect(
      platform.buildTimestampUrl(33, {
        canonicalUrl: '',
        currentUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        videoId: 'BV1xx411c7mD'
      })
    ).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=33');
    expect(platform.formatVideoTitle('____哔哩哔哩')).toBeNull();
  });

  it('keeps trimmed raw titles when bilibili suffix stripping does not apply', () => {
    const platform = new BilibiliVideoPlatform(createContext(document));
    expect(platform.formatVideoTitle('  Plain Raw Title  ')).toBe('Plain Raw Title');
  });
});
