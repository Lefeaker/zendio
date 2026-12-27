# Zendio · User guide

[← Zendio](../README.md)

**[Install for Chrome](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo) · [Install for Edge](https://microsoftedge.microsoft.com/addons/detail/oogaldhpamhgeeloehndhcgjkijkbocm)** · **[Firefox](https://addons.mozilla.org/firefox/addon/zendio/)**

## Install And Setup

1. **Install from a store** using the links above, then open Zendio's Options page.
2. **Choose where to save**:
   - **Chrome / Edge — local folder:** select your Obsidian vault folder and grant access. Leave the REST URL and API key empty if you only use this folder.
   - **Obsidian Local REST API:** configure the endpoint and API key from the [Obsidian plugin](https://github.com/coddingtonbear/obsidian-local-rest-api). This is the direct vault-writing path on Firefox and an alternative on Chrome / Edge.
   - **Download:** save Markdown without connecting Obsidian or a vault.
3. **Make it yours**: choose your language and theme, then configure vault routing, note paths, YAML fields, screenshot attachments and optional providers. Review the optional usage-statistics and error-diagnostics switches.

On desktop Vivaldi, Opera, Perplexity Comet and Brave, use the Chrome Web Store. If **Choose Local Folder** is unavailable in Storage, use Downloads or Obsidian Local REST API. Test on a regular web page with site access enabled. Browser-internal pages and Comet’s built-in assistant panel are outside the scope of clipping.

To build from source, follow the pinned environment and bounded commands in [the engineering guide](engineering-entrypoints.md), including its [Edge instructions](engineering-entrypoints.md#microsoft-edge-distribution).

<a id="courses"></a>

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

## Current Capabilities

- Settings and first-run setup support 57 languages and regional variants, light/dark/system themes, and responsive controls.
- Chrome and Edge can save directly to a folder you select. A local folder alone is a valid vault target; no REST URL or API key is required. Firefox uses the Obsidian Local REST API for direct vault writes.
- Markdown downloads are available when you do not want to connect a vault.
- Use video mode for long videos and video podcasts on YouTube and Bilibili, and for supported lessons in the Chrome and Edge store builds.
- For a multipart Bilibili video, the panel groups timestamps under one heading per part, in chronological order within each group. Keep video mode open while switching parts under the same BV ID, then export one Markdown file. Clicking a timestamp from another part opens it in a new tab. You can resume a draft from another part of the same video on the same site. Separate older drafts stay separate, with preference given to the current URL. You can reuse cached screenshots from other parts. Switch back to the original part to capture a missing frame.
- Wait for the new part to load. On supported desktop Chromium browsers, the extension checks the Bilibili player, episode list and newly displayed frame automatically. If prompted, check the frame against the part shown on the panel button before confirming. While waiting, the extension will not record timestamps, fill missing screenshots, start playback or seek. A source change within the same part can also require confirmation. If the quick note is open, confirming the frame returns focus to your text. Press Enter to submit.
- Unsubmitted quick notes stay on the current page, separated by video. All parts with the same BV ID share one quick note. After switching videos, return to the original video and reopen the quick note to continue editing. Submit before reloading or closing the page.
- Timestamps in single videos still work after a reload. The extension will not automatically fill an unmarked historical note with a frame from a new playback. If the part list appears late, only notes from the same playback can be relabeled. Older notes with an unknown part show P?. If a screenshot is missing at export, return to the indicated part and time or click the screenshot dot to keep just the text. Continue in the original tab to keep notes together. Separate tabs have independent drafts.
- In a reading or video session, use ⇄ next to the collapse button to switch between clippings and a full-panel Markdown notebook. The editor renders the export body, including highlights, comments, timestamps and screenshots. Edit in place or paste images at the cursor. Drafts retain your edits. Export preserves their order and adds the configured YAML header and image files. In a video notebook, press Delete twice to remove a timestamp link. Delete a selected screenshot to hide it and click the orange dot to restore it.
- Recent unsaved reader and video drafts can be restored for the latest 48 hours, up to the latest 5 pages and 20 recoverable items per page.
- Article, video, fragment, reading-session, and AI-chat notes each have dedicated path templates and YAML preview behavior.
- Support, feedback, contact, changelog, Terms of Use, and Privacy Policy resources are available from Options and first-run setup.

## Feature Highlights

### Web Clipping

- Right-click to save any selection or full article.
- Press **Alt+Shift+Z** (**Option+Shift+Z** on macOS) to save the full article, just like clicking the Zendio toolbar button. If the shortcut is unavailable or conflicts with a video shortcut, change it in your browser. Open `chrome://extensions/shortcuts` in Chrome, `edge://extensions/shortcuts` in Edge, or **Manage Extension Shortcuts** from the gear menu in Firefox's `about:addons`.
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

- Choose from [57 languages and regional variants](../src/i18n/catalog/releaseLanguageNames.ts), including Arabic, Hebrew, Persian and Urdu with right-to-left layouts.
- Language names are displayed in their native form in the language selector.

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
