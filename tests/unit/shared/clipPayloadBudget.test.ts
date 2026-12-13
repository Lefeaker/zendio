import { describe, expect, it } from 'vitest';
import {
  isClipResultWithinTransportBudget,
  isMessageWithinTransportBudget,
  MAX_CLIP_RESULT_BYTES
} from '../../../src/shared/attachments/clipPayloadBudget';

describe('complete clip message capacity', () => {
  it('counts reserved Base64 bytes with Unicode and escaped metadata before encoding', () => {
    const payload = { markdown: '中文😀\n', meta: { title: 'a"b' } };
    const overhead = new TextEncoder().encode(
      JSON.stringify({ type: 'CLIP_RESULT', payload })
    ).byteLength;
    expect(isClipResultWithinTransportBudget(payload, MAX_CLIP_RESULT_BYTES - overhead)).toBe(true);
    expect(isClipResultWithinTransportBudget(payload, MAX_CLIP_RESULT_BYTES - overhead + 1)).toBe(
      false
    );
    expect(isClipResultWithinTransportBudget(payload, Infinity)).toBe(false);
    expect(isClipResultWithinTransportBudget(payload, -1)).toBe(false);
    expect(isMessageWithinTransportBudget({ type: 'videoClip', data: { content: 'text' } })).toBe(
      true
    );
  });
  it('includes the envelope and metadata in the limit', () => {
    const empty = { markdown: '', meta: { platform: 'chatgpt' } };
    const overhead = new TextEncoder().encode(
      JSON.stringify({ type: 'CLIP_RESULT', payload: empty })
    ).byteLength;
    const markdown = 'a'.repeat(MAX_CLIP_RESULT_BYTES - overhead);
    expect(isClipResultWithinTransportBudget({ ...empty, markdown })).toBe(true);
    expect(isClipResultWithinTransportBudget({ ...empty, markdown: `${markdown}a` })).toBe(false);
  });
  it('counts Unicode bytes rather than UTF16 code units', () => {
    expect(
      isClipResultWithinTransportBudget({ markdown: '图'.repeat(MAX_CLIP_RESULT_BYTES / 3) })
    ).toBe(false);
    expect(
      isClipResultWithinTransportBudget({ markdown: '😀'.repeat(MAX_CLIP_RESULT_BYTES / 4) })
    ).toBe(false);
  });
});
