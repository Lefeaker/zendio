import type { BrowserType } from '../utils/browserDetection';

export const ZENDIO_RESOURCE_LINKS = {
  chromeWebStoreReview:
    'https://chromewebstore.google.com/detail/zendio/eoohmbhdepgknfemajanfaejmonckgmo',
  firefoxAddonsReview: 'https://addons.mozilla.org/firefox/addon/zendio/reviews/',
  edgeAddonsReview:
    'https://microsoftedge.microsoft.com/addons/detail/zendioall-in-obsidian/oogaldhpamhgeeloehndhcgjkijkbocm',
  githubIssues: 'https://github.com/Lefeaker/zendio/issues',
  githubIssuesNew:
    'https://github.com/Lefeaker/zendio/issues/new?labels=enhancement&title=%5BFeature%20Request%5D%20',
  githubProfile: 'https://github.com/Lefeaker',
  koFi: 'https://ko-fi.com/xiannian',
  redditAuthor: 'https://www.reddit.com/user/sxnian/',
  redditFeedbackThread:
    'https://www.reddit.com/r/ObsidianMD/comments/1oahhds/i_made_a_browser_extension_for_a_better/?utm_source=share&utm_medium=web3x&utm_name=web3xcss&utm_term=1&utm_content=share_button',
  supportEmail: 'mailto:zendio@sxnian.com',
  xiaohongshuFeedbackQr: 'https://sxnian.com/products/zendio/xiaohongshu-feedback.jpg'
};

export function resolveZendioReviewUrl(browser: BrowserType, locale: string): string {
  if (browser === 'firefox' || browser === 'firefox-mobile')
    return ZENDIO_RESOURCE_LINKS.firefoxAddonsReview;
  if (browser === 'edge') return ZENDIO_RESOURCE_LINKS.edgeAddonsReview;
  return `${ZENDIO_RESOURCE_LINKS.chromeWebStoreReview}/reviews?reviewId=0&hl=${encodeURIComponent(locale)}`;
}
