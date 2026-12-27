import { registerPlaybackEvidenceChecks } from './videoPlaybackEvidenceChecks';
import { registerMultipartChecks } from './videoMultipartChecks';
import { registerVideoListenerScopeBilibiliTests } from './videoListenerScope.bilibili.browser.test';
import { registerVideoListenerScopeLifecycleTests } from './videoListenerScope.lifecycle.browser.test';
import { registerVideoListenerScopeYouTubeTests } from './videoListenerScope.youtube.browser.test';
import { testWithExtension } from './utils/extensionFixture';

testWithExtension.describe('video listener scope browser runtime', () => {
  testWithExtension.slow();
  testWithExtension.setTimeout(60000);

  registerVideoListenerScopeYouTubeTests();
  registerVideoListenerScopeBilibiliTests();
  registerMultipartChecks();
  registerPlaybackEvidenceChecks();
  registerVideoListenerScopeLifecycleTests();
});
