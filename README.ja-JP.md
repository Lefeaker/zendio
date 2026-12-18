[English](README.md) | [中文](README.zh-CN.md)

<p align="center">
  <img src="marketing/banner.png" alt="Zendio Banner" width="600"/>
</p>

## Zendio をインストール

[公式サイト](https://zendio.sxnian.com/ja/) · [GitHub Releases](https://github.com/Lefeaker/zendio/releases) · [問題を報告](https://github.com/Lefeaker/zendio/issues)

**リリース候補 v0.4.0** 現在公開されているバージョンは、下記の公式ストアページでご確認ください。

| ブラウザ        | ストア                                                                                                                             | 現在のバージョン     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Google Chrome   | [Chrome ウェブストアからインストール](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo)                   | ストアページで確認。 |
| Mozilla Firefox | [Firefox Add-ons からインストール](https://addons.mozilla.org/firefox/addon/zendio/)                                               | ストアページで確認。 |
| Microsoft Edge  | [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/zendioall-in-obsidian/oogaldhpamhgeeloehndhcgjkijkbocm) | ストアページで確認。 |

ブラウザー別のパッケージは [最新の GitHub Release](https://github.com/Lefeaker/zendio/releases/latest) から選んでください。Chrome または Edge には対応する ZIP、Firefox には署名済み XPI が必要です。

**Vivaldi、Opera、Perplexity Comet、Brave のデスクトップ版**では、同じ [Chrome ウェブストアのページ](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo) を使用します。手動でインストールする場合は Chrome 用 ZIP を解凍し、拡張機能の管理画面でデベロッパーモードを有効にしてフォルダーを読み込みます。

ストレージ設定の最初の行でローカルフォルダーを選べる場合は、Vault のルートフォルダーへのアクセスを許可し、接続をテストしてください。選択できない場合は [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) を設定するか、ダウンロードフォルダーに保存できます。今回の macOS 版 Brave の標準設定では選択できませんでした。拡張機能にアクセスを許可した通常のウェブページでお試しください。ブラウザーの内部ページと Comet 内蔵アシスタントのサイドバーは対象外です。

## v0.4.0 の変更点

- ローカルフォルダーに同名のノートがある場合は、同じ URL でも `ノート (1).md` のように連番を付けて保存します。REST では引き続き設定したパスに書き込みます。
- 選択範囲の保存に失敗すると、コメント欄が再び開きます。結果が不明な場合は再試行の前に保存先を確認してください。ページを再読み込みすると一時的なコメントは消えます。
- 対応する動画ページでは入力欄の外で Alt+V を押すと動画モードが開きます。設定のリソースダイアログは Esc で閉じられます。
- 読書・動画パネルで抜粋一覧と Markdown ノートを切り替えられます。書き出す前に本文や注釈を編集し、画像を貼り付けられます。手入力した脚注の番号も保持されます。
- 下書きを開き直すと、タイムスタンプとスクリーンショットが元の動画に対応した状態で復元されます。下書きが 512 KiB を超えた場合は、ページを閉じる前に本文をコピーし、画像を別途保存してください。
- 画面の表示言語は 57 種類から選べ、右から左への表示にも対応します。Chromium 系デスクトップブラウザーでは、ストレージ設定で利用できる保管庫の接続方法を確認できます。

## v0.3.5 の変更点

AI チャットの保存を改善し、画像も一緒に保存できるようになりました。

- grok.com の通常の会話の保存に対応し、ChatGPT と Grok の長い会話をより漏れなく取得できるようにしました。
- ページから取得できるアップロード画像や生成画像をローカル添付として保存できます。画像だけのメッセージやギャラリーにも対応し、同じ保存処理内では同一ファイルを1つにまとめながら、各画像の位置を保持します。
- ChatGPT、Kimi などで本文の見出し、役割を表す語、引用、コードが誤って削除される問題と、メッセージの欠落や重複を招く境界判定を修正しました。
- 保存の進捗と失敗の表示を改善しました。必要な本文や画像が不足している場合は明確なエラーを表示し、不完全な保存を防ぎます。
- 読書・動画の保存で、明示的な続行と結果確認をより確実に行えるようにしました。条件を満たす動画の保存は、開き直した後も元のスクリーンショット、時刻、確認済み添付を使って続行できます。結果が不明な場合は先に確認し、自動では繰り返し保存しません。

## v0.3.4 の変更点

新しく来てくれた皆さん、こんにちは。

- 初めて Vault を接続するときに実際の保存を練習し、保存結果とファイルパスを確認できます。フォルダーアクセスに対応する Chromium ではローカルフォルダーを指定するだけで使え、REST アドレスや API キーは不要です。
- 読書・動画の保存失敗や結果不明時に下書きを保持します。再度開いて保存先を確認してから復旧操作を選べます。途中から保存を続ける際は、完了済みの添付を保持します。
- 保存前に添付を検証し、欠落や無効なデータによる不完全な出力を防ぎます。通常のリンク、タイトル、参照定義、コード内の添付の例はそのまま保持し、特殊なファイル名やブラウザーによる改名も正しく処理します。
- 保存先プレビューと実際の振り分けを統一しました。接続テストはサービスと認証を確認し、期限で待機を終了します。設定変更前の結果で新しい状態を上書きしません。
- 診断情報ではキーや非公開の設定を隠します。明示的に出力する完全バックアップには全設定を保持します。
- Firefox でページ機能が起動しない問題と保存の問題を修正しました。複数添付の検証を非同期にし、ダウンロード完了の重複確認を削減しました。

## 概要

- **ワンラインピッチ**: Zendio は、Web ページ、選択フラグメント、読書セッション、動画ノート、AI チャット会話を Obsidian 向けの構造化 Markdown として保存するブラウザ拡張機能です。
- **解決する課題**:
  - Web、動画、会話の内容を手作業でコピーする負担を減らす
  - ソースリンク、注釈、タイムスタンプ、スクリーンショット、YAML メタデータをまとめて保持する
  - ルーティングルール、パステンプレート、YAML フィールドを Obsidian Bases、Dataview、[Sidebar Highlights](https://github.com/trevware/obsidian-sidebar-highlights) に合わせて調整できる
- **対象ユーザー**: 研究者、エンジニア、ライター、ナレッジワーカー、Obsidian のヘビーユーザー。

## 現在の機能

- 設定と初回セットアップは 57 の言語・地域設定、ライト / ダーク / システム連動テーマ、画面幅に応じたレイアウトに対応しています。
- Chrome と Edge は選択したローカルフォルダに直接保存できます。フォルダだけで有効な Vault として使え、REST URL や API キーは不要です。Firefox の直接書き込みには Obsidian Local REST API を使用します。
- Vault を接続せずに Markdown をダウンロードすることもできます。
- 動画モードは YouTube と Bilibili のタイムスタンプノート、テキストフラグメント、スクリーンショット状態ドット、エクスポート時の添付画像に対応しています。
- 未保存の読書・動画ドラフトは直近 48 時間、最新 5 ページ、各ページ最大 20 件まで復元できます。
- 記事、動画、フラグメント、読書セッション、AI チャットにはそれぞれ専用のパステンプレートと YAML プレビューがあります。
- サポート、フィードバック、連絡先、更新履歴、利用規約、プライバシーポリシーは Options と初回セットアップから同じように開けます。

## 機能ハイライト

### Web クリッピング

- 選択テキストまたは記事全体を右クリックで保存。
- タイトル、URL、著者、取得時刻などのメタデータを抽出。
- Mozilla Readability で本文を整形し、チェックリスト、コードブロック、数式、表を保持。
- Text Fragment URL を生成し、元の段落へ戻りやすくします。

### フラグメントコメント

- クリッピングパネル内で注釈をその場で追加。Shift + Enter で改行できます。ショートカットが有効な場合は、Enter を続けて 2 回押すと読書モードに切り替わります。
- コメントとソース本文を構造化 Markdown として保存。
- 同じページを繰り返し保存してもタイムスタンプ付きファイル名で上書きを防止。
- キーボード操作に配慮したフォーカス処理を備えています。

### 読書セッション

- 1 つまたは複数ページのフラグメントを読書ノートとしてまとめる。
- 読書順、ソースページ、注釈を保持。
- 保持期間内であればブラウザやタブを開き直した後も未保存ドラフトを復元。

### 動画ノート

- 対応する YouTube と Bilibili ページでタイムスタンプノートを保存。
- コメント、字幕、選択テキストをジャンプバックリンク付きで保存。
- 各タイムスタンプにスクリーンショットがあるかをドットで表示し、クリックで状態を切り替え。
- スクリーンショット添付の保存先、ファイル名、Markdown URL を個別に設定可能。
- 動画ノートは記事やフラグメントとは別の動画用パステンプレートを使用します。

### AI チャット会話の保存

- ChatGPT、Claude、Gemini、Copilot、Perplexity、通義千問、DeepSeek、Kimi、豆包、Monica、Grok（grok.com の通常の会話）に対応。
- ChatGPT と Grok の長い会話を取得し、ページから取得できる画像をローカル添付として保存。画像だけのメッセージ、ギャラリー、同じ画像の複数の位置を保持し、同じ保存処理内では同一ファイルを1つにまとめます。画像のサイズはプラットフォームが提供するリソースに依存します。
- プラットフォームの UI ノイズやリアクション表示を取り除き、会話構造と書式を保持。
- 任意のメタデータ補助機能は、ユーザーが設定したプロバイダーだけを使います。基本的なクリップとエクスポートにモデルプロバイダーは不要です。

### マルチ Vault ルーティング

- 複数の Obsidian Vault ターゲットを設定。
- ドメイン、キーワード、URL、優先度、フォールバックルールで保存先を振り分け。通常のドメインルール `example.com` はそのドメインとサブドメインにのみ一致します。`example.com.other.test` などを含める場合は、ワイルドカードまたは URL パターンを明示してください。
- Options で接続テストを実行し、診断から不足した設定フィールドを修復。

### YAML とテンプレート

- 記事、動画、フラグメント、読書セッション、AI チャットごとに保存パスを設定。
- コンテンツタイプ別の YAML フィールドとドメイン別マッピングを編集。
- YAML プレビューは現在の編集状態と選択中のコンテンツタイプから生成されます。

### ローカライズ

- リリース UI 言語: English、简体中文、繁體中文、日本語、Deutsch、Français、Español、Español latinoamericano、Italiano、한국어、Português brasileiro、Русский。
- 言語選択メニューでは各言語名をその言語の表記で表示します。

## インストールとセットアップ

1. **ストアからインストール**：上のリンクから拡張機能を追加し、Zendio の設定画面を開きます。
2. **保存先を選択**：
   - **Chrome / Edge のローカルフォルダ**：Obsidian Vault のフォルダを選び、アクセスを許可します。ローカルフォルダだけを使う場合、REST URL と API キーは空欄で構いません。
   - **Obsidian Local REST API**：[Obsidian プラグイン](https://github.com/coddingtonbear/obsidian-local-rest-api)のアドレスと API キーを設定します。Firefox から Vault に直接書き込む方法で、Chrome / Edge でも利用できます。
   - **ダウンロード**：Obsidian や Vault に接続せず Markdown を保存できます。
3. **好みに合わせて設定**：言語とテーマを選び、必要に応じて Vault ルーティング、保存パス、YAML フィールド、添付画像、モデルプロバイダーを設定します。任意の利用統計とエラー診断のスイッチも確認してください。

ブラウザー用パッケージは [最新の GitHub Release](https://github.com/Lefeaker/zendio/releases/latest) の各バージョンの添付ファイルを確認してください。検証済みの Chrome / Edge ZIP を解凍し、`chrome://extensions` または `edge://extensions` でデベロッパーモードを有効にしてフォルダーを読み込みます。Firefox には署名済み XPI が必要です。GitHub が自動生成する **Source code** アーカイブは、そのまま拡張機能としてインストールできません。

ソースからのビルドは、[エンジニアリングガイド](docs/engineering-entrypoints.md)の固定環境とコマンドに従ってください。[Edge のビルド手順](docs/engineering-entrypoints.md#microsoft-edge-distribution)も同じガイドにあります。

## 開発ベースライン

- Node.js: `.nvmrc` は `24.21.0`、package engines は `>=24.21 <25`。
- npm: 検証済みバージョンは `11.19.0`、package engines は `>=11.19 <12`。
- `npm run test*` と `npm run visual*` は先に `verify:runtime` を実行します。
- よく使うローカルゲート:
  - `npm run quality`
  - `npm run verify:preflight`
  - `npm run verify:stitch-secondary`
  - `npm run build`

## 権限

| 権限                                      | 目的                                                                                        | プライバシー境界                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `activeTab`                               | ユーザーが保存するページ内容を読む                                                          | クリップ操作時のみ使用                    |
| `scripting`                               | クリップ、読書、動画、サポート UI のコンテンツスクリプト注入                                | 実行時コードはオープンソース              |
| `storage`                                 | 設定、ルート規則、ローカル ID、最近の復元可能ドラフトを保存                                 | ブラウザ拡張の保存領域内に保持            |
| `contextMenus`                            | 右クリック保存アクションを追加                                                              | 閲覧履歴は追跡しません                    |
| `notifications`                           | 完了または失敗通知を表示                                                                    | ローカル通知のみ                          |
| `downloads`                               | ユーザー要求時にフォールバック/エクスポートファイルを保存                                   | ユーザー操作でのみ発生                    |
| `offscreen`                               | Chromium のローカルフォルダブリッジとスクリーンショット処理                                 | 対応ブラウザのローカル操作にのみ使用      |
| `host_permissions: <all_urls>`            | ユーザーが操作するページでクリップを有効化                                                  | ユーザー起点の取得フローに限定            |
| `host_permissions: http(s)://127.0.0.1/*` | [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) と通信 | ローカル Obsidian REST エンドポイントのみ |

ローカルフォルダアクセスは任意で、Chromium のみ対応です。Zendio は任意のローカルパスへ書き込めません。ユーザーが明示的に選択したフォルダハンドルの範囲に限定され、Options から解除できます。

## クイックスタート

1. テキストを選択し、右クリックで Zendio の保存アクションを選ぶ。
2. 浮動パネルでコメント、タグ、保存先 Vault を追加。
3. 動画ページでは Zendio の動画パネルでタイムスタンプノートとスクリーンショット状態を追加。
4. 読書または動画セッションを終了し、Markdown ノートと添付をエクスポート。
5. Obsidian で保存されたノート、YAML メタデータ、関連アセットを確認。

## YAML 例

**Article**

```markdown
---
type: article
title: '読書ノートのタイトル'
url: 'https://example.com'
author: '著者'
clipped_at: '2026-06-20T12:00:00'
tags: [clipping]
---

本文をここに記載...
```

**Video**

```markdown
---
type: video
platform: 'Bilibili'
title: '動画ノートのタイトル'
url: 'https://www.bilibili.com/video/example'
clipped_at: '2026-06-20T12:05:00'
tags: [video]
---

## 00:42

- このタイムスタンプのメモ
- Screenshot: `./assets/video-note-0042.png`
```

**Fragment**

```markdown
---
type: fragment
source_title: '元ページのタイトル'
source_url: 'https://example.com#~:text=fragment'
comment: '自分の注釈'
clipped_at: '2026-06-20T12:10:00'
route: 'Research Vault'
---

> ページから抜粋したテキスト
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

最近の論文進捗を要約してください。

### assistant

主要なポイントは以下の通りです...
```

**Reading Session**

```markdown
---
type: reading-session
sources:
  - title: '記事 A'
    url: 'https://example.com/a'
  - title: 'フラグメント B'
    url: 'https://example.com/b#fragment'
compiled_at: '2026-06-20T14:00:00'
---

1. 第1ラウンドの読書メモ...
2. 第2ラウンドの洞察...
```

## サポートとフィードバック

- 公式サイト: [zendio.sxnian.com/en](https://zendio.sxnian.com/en/)
- Ko-fi: [ko-fi.com/xiannian](https://ko-fi.com/xiannian)
- WeChat Reward: Zendio のサポートモーダルから表示できます
- フィードバック: [GitHub Issues](https://github.com/Lefeaker/zendio/issues)、[Reddit](https://www.reddit.com/user/sxnian/)、または [email](mailto:zendio@sxnian.com)

## クレジットとライセンス

- インスピレーション: [Readwise](https://github.com/readwiseio/obsidian-readwise)、[Sidebar Highlights](https://github.com/trevware/obsidian-sidebar-highlights)、[Dataview](https://github.com/blacksmithgu/obsidian-dataview)、[Obsidian Bases](https://github.com/hadynz/obsidian-bases)
- サードパーティコンポーネント: [AI Chat Exporter](https://github.com/revivalstack/chatgpt-exporter)、[Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper)、[Mozilla Readability](https://github.com/mozilla/readability)、[Turndown](https://github.com/mixmark-io/turndown)
- ライセンス: MIT。`LICENSE` を参照してください。
- 連絡先: [website](https://zendio.sxnian.com/en/)、[GitHub](https://github.com/Lefeaker/zendio)、[Reddit](https://www.reddit.com/user/sxnian/)、または [zendio@sxnian.com](mailto:zendio@sxnian.com)
