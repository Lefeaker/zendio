# Video Screenshot Attachment Location

This feature controls where video screenshot attachments are saved and what URL
is written into exported Markdown.

## UI Location

`Options > Capture Sources > Video`

## Settings

| Setting                       | Stored field                                   | Default                                                 | Behavior                                                                                                                     |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Attachment location template  | `video.screenshotAttachment.locationTemplate`  | `./assets/${noteFileName}`                              | Chooses the attachment folder. `./` stays next to the note. A path without `./` starts from the vault root.                  |
| Attachment file name template | `video.screenshotAttachment.fileNameTemplate`  | `file-${date:{momentJsFormat:'YYYYMMDDHHmmssSSS'}}.jpg` | Chooses the generated screenshot file name. `.jpg` is added if the rendered value has no `.jpg` suffix.                      |
| Markdown URL format           | `video.screenshotAttachment.markdownUrlFormat` | empty                                                   | When left empty, the exporter writes a URL-encoded relative Markdown path. A custom value can rewrite the Markdown URL only. |

## Planning Boundary

- These settings are export-time path planners only. They decide the attachment
  output path and the Markdown URL that replaces `aiob-attachment:<id>` markers.
- They do not control capture-time screenshot bytes, video seeking, or durable
  storage format.
- Durable capture storage and session drafts persist screenshot intent
  (`screenshotRequested`) rather than screenshot bytes.
- Runtime screenshot bytes stay in `Blob` / binary form. The exporter serializes
  them into compatibility payloads, and the background writer / downloads layer
  reconstructs a `Blob` before writing. Legacy `dataUrl` exists only as a
  compatibility bridge for older payloads / adapters.

## Required Screenshot Preparation

Every explicitly requested screenshot must be present and successfully encoded before
the exporter publishes a prepared attempt or sends the save message. A failed Blob
read may use a valid legacy data URL; if both representations fail, the session and
notes remain editable and no files are sent. Optional cache persistence may still
skip an unavailable image without redefining export success.

The producer and background contract share a limit of 50 attachments, 20 MiB of
encoded data per attachment and 60 MiB for the complete message. Video preparation
checks count, metadata and expected Base64 size from Blob sizes before reading
bytes, then encodes one image at a time. It rechecks the actual output and the
final transport envelope, including continuation progress. Capacity failures ask
users to reduce screenshots or split the export, retaining their draft. Cache
retention limits and the AI image collector's stricter preparation reserve remain
separate policies.

## Attachment Integrity and References

The message boundary and export planner validate every attachment before a new
writer session or download starts. Invalid base64, a declared byte count that
differs from decoded bytes, mismatched legacy data URL MIME types, malformed
entries, and duplicate IDs reject the complete request. Validation checks encoded
content without constructing attachment Blobs; the writer reconstructs only its
current attachment. A failed continuation retains its earlier confirmations and
unknown outcome; it does not delete or rewrite confirmed files.

Vault continuation reopens each historically confirmed output before writing any
remaining attachment or note. Local folders use read-only handle traversal;
REST uses the configured target's authenticated `GET /vault/<path>` raw bytes
([Local REST API contract](https://github.com/coddingtonbear/obsidian-local-rest-api#binary-files-and-attachments)).
The comparison checks exact bytes, including same-size edits, with the existing
request deadline and cancellation. A missing or changed file blocks continuation
and retains its history; it never repairs or overwrites that file automatically.
A read error, timeout or cancellation stops this request but permits a later
explicit attempt to verify again. New saves do not perform these reads. Existing
Downloads continuation retains its native download-state checks. This preflight
is a snapshot, not a cross-file lock against subsequent external edits.

Local Vault writes use the same absolute export deadline as the other destinations.
Permission/handle acquisition, native stream writes and the offscreen transport
check that lifetime. Expiry or cancellation never starts a later attachment or
note. A provisional stream is aborted on failure; `close()` is a commit step and
runs only after a successful write. An in-flight close or lost acknowledgement
still has an unknown outcome, so users must check the destination before continuing.
Only a known failure before writing begins may switch from the worker to the
offscreen writer. Offscreen cancellation IDs are transient, expire at the operation
deadline, and never represent durable retry jobs. Existing internal write messages
remain supported with a bounded native write.

The producer reserves inline Markdown destinations of the form
`![Screenshot](aiob-attachment:<id>)` (also ordinary inline links). Every such
reference must resolve to an attachment with that exact ID. IDs `a` and `ab` are
independent. Plain marker text outside that destination syntax remains content.
Unreferenced attachment entries remain accepted for compatibility.

Validation and URL replacement share the same source boundary. Code examples in
backtick/tilde fences, indented code blocks, matched inline code spans, and raw HTML
blocks and inline HTML tokens remain byte-for-byte unchanged even when their
example ID also belongs to an attachment. The scanner follows
[CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/)'s code and container rules: fences
end at their enclosing list/quote boundary, inline delimiters must have equal
length, and indented paragraph/list continuations remain ordinary Markdown. Only
spaces and tabs form a blank line; empty list markers cannot interrupt a paragraph.
An existing list's next item closes the previous item's inline block before code
ranges are calculated, including non-1 ordered markers and empty items. This also
applies inside nested lists and quotes. A new ordered list interrupting a paragraph
still needs to start at 1; indented numeric paragraph text is not a sibling item.
HTML tags use the complete tag/attribute grammar, so quoted attribute text is
literal while an invalid tag cannot hide a live attachment reference.
Ordinary link/image destinations and titles, URI/email autolinks, and link
reference definitions are also literal. The link lexer consumes a complete
destination/title boundary before looking for more attachment destinations:
balanced or escaped URL parentheses, angle-delimited destinations, quoted titles,
and multiline titles follow CommonMark's link grammar. Titles cannot cross blank
lines or enclosing block boundaries. Reference definitions are recognized only at
the start of a paragraph, including consecutive definitions inside lists/quotes;
they do not interrupt paragraph text. A failed title on the next line leaves the
valid destination-only definition and the following text independently scannable.
Malformed or unclosed links cannot hide a later live attachment reference.
The same lexer collects reference labels before scanning inlines, including
definitions later in the document. Resolved nested links invalidate an enclosing
ordinary link, so its apparent destination/title cannot conceal a live marker.
Label matching folds case and ASCII whitespace but retains escaped/entity
spellings; image labels continue to allow links.

Known producer IDs are matched in full before applying ordinary destination
grammar, preserving existing IDs containing parentheses, spaces, escapes, and
Unicode. Link delimiter and destination endpoints are indexed once per block to
avoid repeatedly scanning long suffixes after invalid link candidates. Container
prefix positions are used only for grammar; replacements retain original source
offsets, line endings and all non-destination bytes.
Escaped brackets do not create attachment links; escaping only an image's `!`
still leaves an ordinary link. A live missing reference beside a literal example
still rejects the request before any write. This is a source-offset recognizer
for the producer's inline destinations, not a Markdown renderer or AST rewrite.

Physical output paths and the planned relative `markdownPath` retain their literal
filename characters. Default `markdownUrl` values percent-encode each path segment,
including spaces, `#`, `%`, parentheses, and Unicode; `/` and relative `..` segments
retain their path meaning. For example, `assets/My Clip/frame #1%.jpg` is written
as `assets/My%20Clip/frame%20%231%25.jpg` in Markdown. Template fallback and duplicate
filename suffixes use the same encoding. Explicit custom URL templates still
receive raw generated filename/path token values and retain their existing URL
semantics.

For custom URLs the existing template parser keeps transient parts identifying
only `${generatedAttachmentFileName}` and `${generatedAttachmentFilePath}`.
Planned duplicate names and confirmed browser renames rerender those parts;
literal URL text, identically named parent folders, and other resolved tokens stay
unchanged. This also covers embedded values such as
`?file=pre-${generatedAttachmentFileName}.cache&keep=shot.jpg`. Planned names retain
custom raw-token semantics; native renamed values use URL-safe token values. These
parts belong to the prepared export only and are not a new persisted setting or
recovery record. Legacy prepared default paths remain supported without parts.

## Note Title and Filename

The video session refreshes its title together with its URL and identity before
capture and export. A title that arrives after the panel opens, or changes while
the panel stays open, therefore reaches both Markdown frontmatter and the note
path. A temporarily missing title can reuse the last title only for the same
video. Storage recovery failure must not discard an available page title.

The exporter supplies one title to the shared path resolver. Downloads uses the
resolved basename; local folders and REST retain the resolved vault-relative
path. Attachment planning consumes that note path. Destination-specific title
repair or additional page observers are unnecessary. Platform-generic titles
remain the fallback when no title is available.

`tests/e2e/exportTitleRoutes.browser.test.ts` checks Bilibili and YouTube video,
article, reading (full/highlights), and selection exports through the installed
extension and actual download files, native OPFS handles, and a loopback REST
receiver. OPFS isolates filesystem writes; it does not test the folder picker.
Reading and selection filenames intentionally include their capture timestamp.

## Capture-Time Screenshot State

- The video capture state is green only after runtime code has produced actual
  screenshot bytes. A requested screenshot without bytes remains pending and must
  not be exported as an attachment.
- Runtime capture first tries the visible `<video>` frame without mutating
  playback. When canvas capture cannot read the frame and the source is a browser
  runtime URL such as `blob:` / MSE, the content runtime requests a visible-tab
  screenshot from the background service and crops it to the visible video bounds.
- The visible-tab fallback is best-effort. If the browser API is unavailable, the
  video is offscreen, or the crop cannot produce a `Blob`, export keeps the note
  Markdown valid but does not synthesize a fake attachment.

## Supported Tokens

| Category                    | Tokens                                                                         | Notes                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Note tokens                 | `${noteFileName}`, `${noteFilePath}`, `${noteFolderPath}`, `${noteFolderName}` | Available in all three settings.                                                        |
| Attachment tokens           | `${originalAttachmentFileName}`, `${originalAttachmentFileExtension}`          | Available in all three settings.                                                        |
| Generated attachment tokens | `${generatedAttachmentFileName}`, `${generatedAttachmentFilePath}`             | Only valid in `markdownUrlFormat`, after the attachment path has already been resolved. |
| Date token                  | `${date:{momentJsFormat:'YYYYMMDDHHmmssSSS'}}`                                 | `momentJsFormat` is the only supported date syntax.                                     |

## Examples

Assume the note path is `Videos/My Clip.md` and the original screenshot file name
is `file-20260606112233444.jpg`.

| Use case                     | Settings                                                                                                 | Result                                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Default                      | `locationTemplate: ./assets/${noteFileName}`                                                             | Attachment path `Videos/assets/My Clip/file-20260606112233444.jpg`, Markdown path `assets/My Clip/file-20260606112233444.jpg`       |
| Flat note-folder attachments | `locationTemplate: ./attachments`                                                                        | Attachment path `Videos/attachments/file-20260606112233444.jpg`, Markdown path `attachments/file-20260606112233444.jpg`             |
| Root-relative media folder   | `locationTemplate: Media/Video/${noteFileName}`                                                          | Attachment path `Media/Video/My Clip/file-20260606112233444.jpg`, Markdown path `../Media/Video/My Clip/file-20260606112233444.jpg` |
| Custom Markdown URL format   | `markdownUrlFormat: obsidian://vault/${generatedAttachmentFilePath}?file=${generatedAttachmentFileName}` | Markdown URL `obsidian://vault/Videos/assets/My Clip/file-20260606112233444.jpg?file=file-20260606112233444.jpg`                    |

## Limitations

- No arbitrary custom tokens.
- No frontmatter, heading, cursor, or selection-context tokens.
- No parent traversal or absolute attachment paths.
- No wiki embed conversion. `markdownUrlFormat` must resolve to a URL fragment, not
  `![](...)` or `[[...]]`.
- Downloads exports use reduced vault semantics.

## Failure Behavior

- Invalid `locationTemplate` falls back to `./assets/${noteFileName}`.
- Invalid `fileNameTemplate` falls back to
  `file-${date:{momentJsFormat:'YYYYMMDDHHmmssSSS'}}.jpg`.
- Invalid `markdownUrlFormat`, unsupported tokens, or full embed syntax fall back
  to the URL-encoded computed Markdown path.
- Export continues after fallback instead of aborting the clip.

## Downloads Destination Semantics

When the export target is browser downloads instead of an Obsidian vault:

- The real download path stays browser-safe and reduced to the generated file name,
  or `<sanitized-note-name>/<generated-file-name>` when multiple screenshots are
  exported together when the default download behavior is used.
- The screenshot content is still written as binary / `Blob`; downloads mode only
  changes filename planning and the final output path.
- A custom `locationTemplate` changes both the browser download filename and the
  Markdown path when the template resolves cleanly, so the downloaded attachment
  path stays aligned with the link written into the note.
- If custom template resolution falls back during a downloads export, the exporter
  reverts to the legacy-compatible downloads path behavior and still completes the
  export.
