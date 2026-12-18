[中文](README.zh-CN.md) | [日本語](README.ja-JP.md)

<p align="center">
  <a href="https://zendio.sxnian.com/en/"><img src="marketing/banner.png" alt="Zendio — Mindful Input. Thoughtful Output." width="100%" /></a>
</p>

# Zendio 0.4.0

**21 course platforms** · **57 languages and regional variants** · **Local Markdown files**

Take notes while watching an online course or a video podcast. Save a timestamp, a slide and your question together, then follow the link back to the lesson. Zendio also turns articles, highlights and AI conversations into editable Markdown files on your device. Save them to Obsidian or Downloads.

**[Install for Chrome](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo) · [Install for Edge](https://microsoftedge.microsoft.com/addons/detail/oogaldhpamhgeeloehndhcgjkijkbocm)**

[Website](https://zendio.sxnian.com/en/) · [0.4.0 release notes](https://github.com/Lefeaker/zendio/releases/tag/zendio-0.4.0) · [Report an issue](https://github.com/Lefeaker/zendio/issues)

Chrome and Edge roll out updates separately. Check the version in your store. [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/zendio/) offers an earlier release without the new course integrations.

## Take notes on a course

1. Open a supported lesson in Chrome or Edge. Click outside any text field and press **Alt+V** to open the video panel.
2. When a slide raises a question, add a timestamp, type the question and choose whether to keep a screenshot.
3. Use **⇄** in the upper-right corner to review the Markdown, edit annotations or paste images. You can undo and redo edits.
4. Finish the session and open the saved note. Follow the timestamp link to revisit the lesson.

<details>
<summary>All 21 supported course platforms</summary>

- **Online courses** — Coursera, Udemy, edX, Khan Academy, Udacity, LinkedIn Learning, Pluralsight
- **Open courses and programming** — MIT OpenCourseWare, Open Yale Courses, Harvard CS50, freeCodeCamp, NTU OpenCourseWare, NTHU OpenCourseWare
- **Creative skills** — Domestika, Skillshare, MasterClass
- **Other learning platforms** — China University MOOC, XuetangX, imooc, Zhihuishu, Smart Education of China (K–12)

</details>

Support depends on the lesson page and player. Some courses require a login or subscription. Protected video may block screenshots.

> **Building from source?** The 0.4.0 course integrations are included in the Chrome and Edge store builds. This public repository and GitHub’s **Source code** archives do not include those integrations. The [release page](https://github.com/Lefeaker/zendio/releases/tag/zendio-0.4.0) links to the stores and has no browser installers.

## What’s new in v0.4.0

- Take timestamped notes on supported lessons across 21 course platforms in the Chrome and Edge store builds.
- Switch between clippings and the Markdown notebook in Reader and Video. Edit the text, paste images, and review annotations before export. Handwritten footnotes keep their numbers.
- Use Alt+V on a supported video page outside text fields. Press Escape to close a settings resource dialog.
- When you reopen a draft, timestamps and screenshots stay with their video. If a draft exceeds 512 KiB, copy the text and save images separately before closing the page.
- A local folder keeps existing notes. If the requested name is taken, Zendio saves a numbered copy such as `Notes (1).md`, even for the same URL. REST writes still use the configured path.
- If a selection save fails, review your comment in the reopened dialog. Check the destination before retrying an uncertain save. This temporary comment is lost on page reload.
- The interface now supports 57 languages and regional variants, including right-to-left layouts. On desktop Chromium browsers, check Storage to see which vault connections are available.

[Earlier releases](https://github.com/Lefeaker/zendio/releases)

## Current Capabilities

- Settings and first-run setup support 57 languages and regional variants, light/dark/system themes, and responsive controls.
- Chrome and Edge can save directly to a folder you select. A local folder alone is a valid vault target; no REST URL or API key is required. Firefox uses the Obsidian Local REST API for direct vault writes.
- Markdown downloads are available when you do not want to connect a vault.
- Use video mode for long videos and video podcasts on YouTube and Bilibili, and for supported lessons in the Chrome and Edge store builds.
- In a reading or video session, use ⇄ next to the collapse button to switch between clippings and a full-panel Markdown notebook. The editor renders the export body, including highlights, comments, timestamps and screenshots. Edit in place or paste images at the cursor. Drafts retain your edits. Export preserves their order and adds the configured YAML header and image files. In a video notebook, press Delete twice to remove a timestamp link. Delete a selected screenshot to hide it and click the orange dot to restore it.
- Recent unsaved reader and video drafts can be restored for the latest 48 hours, up to the latest 5 pages and 20 recoverable items per page.
- Article, video, fragment, reading-session, and AI-chat notes each have dedicated path templates and YAML preview behavior.
- Support, feedback, contact, changelog, Terms of Use, and Privacy Policy resources are available from Options and first-run setup.

## Feature Highlights

### Web Clipping

- Right-click to save any selection or full article.
- Extract title, URL, author, capture timestamp, and other metadata.
- Clean article body with Mozilla Readability while keeping checklists, code blocks, math, and tables.
- Generate Text Fragment URLs for one-click jumps back to the original paragraph.

### Fragment Comments

- Add annotations in the floating clipping panel while context is still visible. Press Shift+Enter for a new line. With shortcuts enabled, double-tap Enter to start a reading session.
- Save comments alongside the source text in structured Markdown.
- Timestamp-driven filenames prevent repeated clips from overwriting each other.
- Keyboard-friendly focus handling keeps the dialog usable without a mouse.

### Reading Sessions

- Merge fragments from one or more pages into a single reading note.
- Preserve reading order, source pages, and annotations.
- Restore recent unsaved reader drafts when the browser or tab is reopened within the retention window.

### Video Notes

- Save a timestamp on a supported lesson or video page to revisit it from your notes.
- Save comment, subtitle, or selected text fragments with jump-back links.
- Track whether each timestamp already has a screenshot; clicking the dot toggles the screenshot state.
- Export screenshot attachments with configurable location, filename, and Markdown URL templates.
- Use a dedicated video note path template, separate from article and fragment templates.

### AI Chat Conversation Capture

- Export conversations from ChatGPT, Claude, Gemini, Copilot, Perplexity, Tongyi Qianwen, DeepSeek, Kimi, Doubao, Monica, and Grok (standard grok.com chats).
- Collect long ChatGPT and Grok conversations and save images available from the page as local attachments. Image-only messages, galleries, and repeated image positions are supported; identical files are stored once within each save. Image dimensions depend on the resource the platform provides.
- Remove platform chrome and reaction noise while preserving conversation structure and formatting.
- Optional metadata helpers use only the providers you configure; clipping and export do not require a model provider.

### Multi-Vault Routing

- Configure multiple Obsidian vault targets.
- Route content by domain, keyword, URL, priority, and fallback rules. A plain domain such as `example.com` matches that host and its subdomains. To match hosts such as `example.com.other.test`, use an explicit wildcard or URL pattern.
- Test connections from Options and repair missing configuration fields through diagnostics.

### YAML And Template Control

- Customize note paths for article, video, fragment, reading-session, and AI-chat exports.
- Configure YAML fields by content type, including domain-specific mapping rules.
- Preview YAML from the current editor state and selected content type.

### Localization

- Choose from [57 languages and regional variants](src/i18n/catalog/releaseLanguageNames.ts), including Arabic, Hebrew, Persian and Urdu with right-to-left layouts.
- Language names are displayed in their native form in the language selector.

## Install And Setup

1. **Install from a store** using the links above, then open Zendio's Options page.
2. **Choose where to save**:
   - **Chrome / Edge — local folder:** select your Obsidian vault folder and grant access. Leave the REST URL and API key empty if you only use this folder.
   - **Obsidian Local REST API:** configure the endpoint and API key from the [Obsidian plugin](https://github.com/coddingtonbear/obsidian-local-rest-api). This is the direct vault-writing path on Firefox and an alternative on Chrome / Edge.
   - **Download:** save Markdown without connecting Obsidian or a vault.
3. **Make it yours**: choose your language and theme, then configure vault routing, note paths, YAML fields, screenshot attachments and optional providers. Review the optional usage-statistics and error-diagnostics switches.

On desktop Vivaldi, Opera, Perplexity Comet and Brave, use the Chrome Web Store. If **Choose Local Folder** is unavailable in Storage, use Downloads or Obsidian Local REST API. Test on a regular web page with site access enabled. Browser-internal pages and Comet’s built-in assistant panel are outside the scope of clipping.

To build from source, follow the pinned environment and bounded commands in [the engineering guide](docs/engineering-entrypoints.md), including its [Edge instructions](docs/engineering-entrypoints.md#microsoft-edge-distribution).

## Development Baseline

- Current documentation status and maintenance rules live in [docs/document-status-governance.md](docs/document-status-governance.md).
- Node.js: `.nvmrc` pins `24.21.0`; package engines allow `>=24.21 <25`.
- npm: validated with `11.19.0`; package engines allow `>=11.19 <12`.
- `npm run test*` and `npm run visual*` entrypoints run `verify:runtime` first.
- Local bundled-Chromium acceptance uses the fixed two-leaf `node scripts/run-browser-test-shards.mjs bundled` route, `playwright.bundled-chromium.config.ts`, the repository-local Playwright CLI and an already-provisioned cache. The coordinator owns a fresh fixed-dist build and keeps the shared Playwright build lease through both leaves; it does not replace CI visual routes or use a system-browser fallback.
- Common local gates:
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`
- The common quality/CI path now hard-gates current UI production ownership, the canonical CSS selector scope, built content CSS packs, design-token alignment, performance hotspots, dynamic active-document governance, and the complete Git-visible GitHub Actions executable supply chain. External actions are accepted only at the reviewed full commit recorded in `scripts/config/githubActionPins.mjs` with its same-line `# vN` review alias; recursive local actions remain repository-owned composites. See [docs/engineering-entrypoints.md](docs/engineering-entrypoints.md) for the maintained entrypoints instead of duplicating their command grammar here.
- Firefox AMO automation lives in `.github/workflows/release-firefox-amo.yml`. Its credential-free prepare job binds the exact release SHA, CI provenance and immutable artifact, then runs repository static checks plus a pinned geckodriver `0.37.1` WebDriver BiDi exact-XPI smoke. The protected submit job is the only credentialed mutation boundary and uses the first-party AMO API v5 adapter for listed/unlisted submission, upload validation, source upload and signed-XPI retrieval.

## Permissions

The Chrome and Edge store builds also request `webNavigation` to associate a lesson with an embedded video opened in a new tab. This keeps the source link pointing to the original lesson. Your browser may ask you to confirm the permission when updating.

| Permission                                | Purpose                                                                                      | Privacy boundary                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `activeTab`                               | Read the page content you choose to clip                                                     | Used only when you trigger a clip                       |
| `scripting`                               | Inject content scripts for clipping, reading, video, and support surfaces                    | Open-source runtime code                                |
| `storage`                                 | Persist settings, route rules, local IDs, and recent recoverable drafts                      | Stored in the browser extension environment             |
| `contextMenus`                            | Add the right-click save action                                                              | No browsing history tracking                            |
| `notifications`                           | Show completion and failure notifications                                                    | User-visible local notifications                        |
| `downloads`                               | Save generated fallback/export artifacts when requested                                      | User-triggered only                                     |
| `offscreen`                               | Host the Chromium local-folder bridge and screenshot processing support                      | Used only for browser-supported local operations        |
| `host_permissions: <all_urls>`            | Allow clipping on pages you actively use                                                     | Page access is tied to user-triggered capture flows     |
| `host_permissions: http(s)://127.0.0.1/*` | Talk to [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) | Communicates with the local Obsidian REST endpoint only |

Local folder access is optional and Chromium-only. Zendio cannot write to arbitrary local paths: you must explicitly choose a folder, writes are scoped to that browser-granted handle, and the handle can be cleared from Options.

## Quick Start

1. Select text, right-click, and choose the Zendio save action.
2. Add comments, tags, or a target vault in the floating panel.
3. For videos, use the Zendio video panel to add timestamp notes and screenshot states.
4. Finish a reading or video session to export the Markdown note and attachments.
5. Open the Markdown file in your vault or Downloads and check the source link and attachments.

## YAML Examples

**Article**

```markdown
---
type: article
title: 'Reading Note Title'
url: 'https://example.com'
author: 'Author'
clipped_at: '2026-06-20T12:00:00'
tags: [clipping]
---

Article body goes here...
```

**Video**

```markdown
---
type: video
platform: 'Bilibili'
title: 'Video Note Title'
url: 'https://www.bilibili.com/video/example'
clipped_at: '2026-06-20T12:05:00'
tags: [video]
---

## 00:42

- Note for this timestamp
- Screenshot: `./assets/video-note-0042.png`
```

**Fragment**

```markdown
---
type: fragment
source_title: 'Original Page Title'
source_url: 'https://example.com/#:~:text=fragment'
comment: 'My annotation'
clipped_at: '2026-06-20T12:10:00'
route: 'Research Vault'
---

> Highlighted text from the page
```

**AI Chat**

```markdown
---
type: ai-chat
platform: 'ChatGPT'
started_at: '2026-06-20T13:00:00'
tags: [conversation, research]
---

### user

Please summarise recent progress on the paper.

### assistant

Here are the key points...
```

**Reading Session**

```markdown
---
type: reading-session
sources:
  - title: 'Article A'
    url: 'https://example.com/a'
  - title: 'Fragment B'
    url: 'https://example.com/b#fragment'
compiled_at: '2026-06-20T14:00:00'
---

1. First reading pass...
2. Second insight...
```

## Support And Feedback

- Official website: [zendio.sxnian.com/en](https://zendio.sxnian.com/en/)
- Ko-fi: [ko-fi.com/xiannian](https://ko-fi.com/xiannian)
- WeChat Reward: available from the Zendio Support modal
- Feedback: [GitHub Issues](https://github.com/Lefeaker/zendio/issues), [Reddit](https://www.reddit.com/user/sxnian/), or [email](mailto:zendio@sxnian.com)

## Credits And License

- Inspiration: [Readwise](https://github.com/readwiseio/obsidian-readwise), [Sidebar Highlights](https://github.com/trevware/obsidian-sidebar-highlights), [Dataview](https://github.com/blacksmithgu/obsidian-dataview), [Obsidian Bases](https://obsidian.md/help/bases)
- Third-party components: [AI Chat Exporter](https://github.com/revivalstack/chatgpt-exporter), [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper), [Mozilla Readability](https://github.com/mozilla/readability), [Turndown](https://github.com/mixmark-io/turndown)
- License: MIT. See `LICENSE`.
- Contact: [website](https://zendio.sxnian.com/en/), [GitHub](https://github.com/Lefeaker/zendio), [Reddit](https://www.reddit.com/user/sxnian/), or [zendio@sxnian.com](mailto:zendio@sxnian.com)
