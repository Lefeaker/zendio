# Downloads operation deadline

A clip save gets one 120-second request budget when `processClipPayload` starts.
Classification and routing spend that budget; Downloads receives the same absolute
deadline. Historical attachment checks, all remaining attachments, native download
ID creation, completion observation and the final Markdown share the remaining
time. This leaves room for a background reply before the content-side 150-second
message deadline. A stalled message channel still yields an unknown result.

An enabled classifier runs when the emitted YAML accepts tags or the resolved
destination uses a missing platform in its path. It appends valid new tags and
fills unreserved classification fields after attachment validation and reference
rewriting. Existing note fields and the attachment retry plan retain their values.

The processor owns the immutable save plan and confirmed attachment prefix.
`downloadPreparedClip` checks the request before starting each new file and before
publishing completion. It cannot start another attachment or Markdown after the
budget expires, even if an earlier native promise or inspection resolves late.
Chrome and Firefox adapters also bound standalone downloads to 120 seconds.
These controls are process-local; no deadline, queue or new journal is persisted.

The native adapter owns an ID until it hands completion observation to
`waitForDownloadCompletion`. Before that handoff, a late ID is cancelled by its
adapter. After handoff, the completion observer cancels that one ID and removes
its listener on interruption. Resource URLs are revoked when the request ends,
including when resource preparation or ID creation settles after cancellation.
Cancellation is best effort: a file can already exist or complete concurrently.
An interrupted write therefore remains `unknown`, never a claim that no file was
written. Files confirmed earlier are retained; unrelated downloads are untouched.

An explicit continuation creates a fresh request budget. It verifies the native
ID, completed state, existence and exact path of every confirmed attachment before
writing remaining files. A hanging verification ends with the prior confirmations
intact; a missing or changed confirmed file blocks continuation. A timed-out current
file has no confirmation and may already exist, so continuing can produce a browser
uniquified copy. Existing unknown-result warnings and user-controlled continuation
remain authoritative. Late results do not change the content-side edit, session or
draft cleanup boundaries.

`tests/unit/background/downloadClip.deadline.test.ts` exercises the real processor,
route and Chrome adapter with a controlled clock and native API responses. Adapter
unit tests cover both Chrome and Firefox creation/completion waits and late IDs.
`tests/e2e/downloadsOperationDeadline.browser.test.ts` loads the installed Chromium
extension, writes actual files in an isolated download directory, and controls only
the worker clock and native ID delivery. It checks retained bytes, no subsequent
Markdown, continuation and cancellation of the late own ID. This is not live
Firefox browser acceptance or a wall-clock two-minute performance measurement.

Video repository sends explicitly carry `CLIP_SAVE_ACK_TIMEOUT_MS`, the same150-second acknowledgement budget used by `awaitClipSaveResult`. The generic messaging repository retains its30-second default for ordinary requests. The composed repository path therefore cannot report an unknown Video save at30seconds while a valid120-second write is still running. A reply that never arrives remains an unknown outcome and is not retried automatically.

Local-folder authorization uses the same absolute save deadline from permission
lookup to confirmation. The content dialog closes on expiry or page teardown and
settles a superseded dialog as cancelled. Esc and backdrop dismissal end the save
before either destination is written. The dialog's REST buttons explicitly choose
the selected Vault's configured REST connection. A failed authorization attempt
returns a permission failure, and an unconfigured REST connection cannot act as a
fallback. Reader, Video and ordinary clipping use the same background prompt path.

When AI classification is enabled, the save requests classification if the path
uses a missing platform, or if Zendio's YAML has an editable string-list tags
field. Successful suggestions add unique tags and classification metadata while
preserving previously generated fields. Custom YAML without an editable tags list
is preserved. The note receives this metadata after the attachment plan has been
checked, so model output does not change prior attachment confirmations.
