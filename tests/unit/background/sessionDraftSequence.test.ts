import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  COLLIDING_PAGE_URLS,
  FOREIGN_OWNER,
  OWNER,
  createStoreHarness,
  expectSaved,
  saveRequest
} from './sessionDraftStoreHarness';

// A short history can include ABA edits, normalization-sensitive Unicode,
// interrupted writes, late replay and traffic from a second tab.
const action = fc.record({
  page: fc.integer({ min: 0, max: 1 }),
  kind: fc.constantFrom('edit', 'renew', 'reject', 'lose', 'replay', 'reuse', 'foreign', 'stale'),
  text: fc.oneof(
    fc.constantFrom('', 'A', 'B', 'é🙂', 'é🙂', '批注\r\n\n第二段'),
    fc.string({ unit: 'grapheme', maxLength: 20 })
  )
});

type Step = typeof action extends fc.Arbitrary<infer T> ? T : never;

async function exercise(steps: Step[]) {
  const { store, storage } = createStoreHarness();
  // The two pages use the same logical ID and have colliding legacy keys.
  const pages = [];
  for (const [index, pageUrl] of COLLIDING_PAGE_URLS.entries()) {
    const original = saveRequest('notes', 'open-' + index, { pageUrl });
    const { lease } = expectSaved(await store.save(original, OWNER));
    if (!lease) throw new Error('New draft has no lease');
    pages.push({ original, pageUrl, leaseId: lease.leaseId, revision: 1, text: 'notes' });
  }

  for (const [index, { page, kind, text }] of steps.entries()) {
    const state = pages[page];
    const { original, pageUrl, leaseId, revision } = state;
    const { key } = original;
    const requestId = 'step-' + index;
    const edit = saveRequest('notes', requestId, {
      pageUrl,
      leaseId,
      expectedRevision: revision,
      payload: { text }
    });
    const active = createStoreHarness(storage).store;
    const writes = storage.setManyAttempts.length;
    if (kind === 'replay') {
      await expect(active.save(original, OWNER)).resolves.toMatchObject({
        outcome: 'saved',
        revision: 1,
        replay: { replayed: true, requiresReadExact: revision > 1 }
      });
    } else if (kind === 'reuse') {
      const changed = { ...original, draft: { ...original.draft, payload: { text: '!' + text } } };
      await expect(active.save(changed, OWNER)).resolves.toMatchObject({
        outcome: 'conflict',
        code: 'REQUEST_ID_REUSE'
      });
    } else if (kind === 'stale') {
      const expectedRevision = revision === 1 ? 2 : revision - 1;
      await expect(active.save({ ...edit, expectedRevision }, OWNER)).resolves.toMatchObject({
        outcome: 'conflict',
        code: 'REVISION_CONFLICT'
      });
    } else if (kind === 'foreign') {
      await expect(active.save(edit, FOREIGN_OWNER)).resolves.toMatchObject({
        outcome: 'conflict',
        code: 'OWNER_CONFLICT'
      });
    } else if (kind === 'renew') {
      await expect(
        active.renewLease(
          {
            operation: 'renewLease',
            key,
            requestId,
            expectedRevision: revision,
            leaseId
          },
          OWNER
        )
      ).resolves.toMatchObject({ outcome: 'renewed' });
      state.revision++;
    } else {
      if (kind === 'reject' || kind === 'lose') {
        if (kind === 'reject') storage.failNextSetManyBeforeCommit();
        else storage.failNextSetManyAfterCommit();
        await expect(active.save(edit, OWNER)).resolves.toEqual({
          outcome: 'conflict',
          code: 'STORAGE_FAILURE'
        });
        // Inspect the ambiguous state *before* retrying, or a retry could
        // mask an early commit or a lost write.
        expect(storage.values[key]).toMatchObject({
          revision: kind === 'reject' ? revision : revision + 1,
          payload: { text: kind === 'reject' ? state.text : text }
        });
      }
      await expect(createStoreHarness(storage).store.save(edit, OWNER)).resolves.toMatchObject({
        outcome: 'saved',
        revision: revision + 1
      });
      state.revision++;
      state.text = text;
    }
    const attempts = state.revision === revision ? 0 : kind === 'reject' ? 2 : 1;
    expect(storage.setManyAttempts).toHaveLength(writes + attempts);
    // A fresh background reads both keys. The model trusts no returned
    // revision, serialized payload, or page identity from the store.
    const restarted = createStoreHarness(storage).store;
    for (const expected of pages) {
      await expect(
        restarted.readExact({ operation: 'readExact', key: expected.original.key })
      ).resolves.toMatchObject({
        outcome: 'found',
        envelope: {
          status: 'active',
          revision: expected.revision,
          pageUrl: expected.pageUrl,
          payload: { text: expected.text },
          lease: { leaseId: expected.leaseId }
        }
      });
    }
  }
}

// Keep the same per-test timeout in coverage and scheduled jobs. Each batch
// has its own signed 32-bit seed, printed by fast-check on a minimal failure.
const firstSeed = Number(process.env.ZENDIO_MODEL_SEED ?? 512041);
const runs = Number(process.env.ZENDIO_MODEL_RUNS ?? 12);
if (!Number.isInteger(runs) || runs < 12 || runs > 1024 || (firstSeed | 0) !== firstSeed)
  throw new Error('Invalid draft model parameters');
const batchSize = 12;
const batches = Array.from({ length: Math.ceil(runs / batchSize) }, (_, batch) => {
  const offset = batch * batchSize;
  return { seed: (firstSeed + offset) | 0, numRuns: Math.min(batchSize, runs - offset) };
});
it.each(batches)(
  'preserves independent page revisions across restarted writers (seed $seed, $numRuns histories)',
  { meta: { watch: 'draft-sequence' } },
  async ({ seed, numRuns }) => {
    await fc.assert(fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 10 }), exercise), {
      seed,
      numRuns
    });
  }
);
