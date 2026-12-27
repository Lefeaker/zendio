# Zendio · 使い方

[← Zendio](../README.ja-JP.md)

**[Chrome 版をインストール](https://chromewebstore.google.com/detail/eoohmbhdepgknfemajanfaejmonckgmo) · [Edge 版をインストール](https://microsoftedge.microsoft.com/addons/detail/oogaldhpamhgeeloehndhcgjkijkbocm)** · **[Firefox](https://addons.mozilla.org/firefox/addon/zendio/)**

## インストールとセットアップ

1. **ストアからインストール**：上のリンクから拡張機能を追加し、Zendio の設定画面を開きます。
2. **保存先を選択**：
   - **Chrome / Edge のローカルフォルダ**：Obsidian Vault のフォルダを選び、アクセスを許可します。ローカルフォルダだけを使う場合、REST URL と API キーは空欄で構いません。
   - **Obsidian Local REST API**：[Obsidian プラグイン](https://github.com/coddingtonbear/obsidian-local-rest-api)のアドレスと API キーを設定します。Firefox から Vault に直接書き込む方法で、Chrome / Edge でも利用できます。
   - **ダウンロード**：Obsidian や Vault に接続せず Markdown を保存できます。
3. **好みに合わせて設定**：言語とテーマを選び、必要に応じて Vault ルーティング、保存パス、YAML フィールド、添付画像、モデルプロバイダーを設定します。任意の利用統計とエラー診断のスイッチも確認してください。

Vivaldi、Opera、Perplexity Comet、Brave のデスクトップ版では Chrome ウェブストアをご利用ください。ストレージ設定でローカルフォルダーを選べない場合は、ダウンロードまたは Obsidian Local REST API を使えます。拡張機能にアクセスを許可した通常のページでお試しください。ブラウザーの内部ページや Comet 内蔵アシスタントのサイドバーは対象外です。

ソースからのビルドは、[エンジニアリングガイド](engineering-entrypoints.md)の固定環境とコマンドに従ってください。[Edge のビルド手順](engineering-entrypoints.md#microsoft-edge-distribution)も同じガイドにあります。

<a id="courses"></a>

## オンライン講座でノートを取る

1. Chrome または Edge で対応する講義ページを開きます。入力欄の外をクリックして **Alt+V** を押すと、動画パネルが開きます。
2. 気になるスライドが表示されたら、再生位置と質問を記録し、スクリーンショットを残すかどうかを選びます。
3. パネル右上の **⇄** で Markdown 本文に切り替え、注釈を編集したり画像を貼り付けたりできます。元に戻す操作とやり直しにも対応しています。
4. セッションを終了し、保存したノートを開きます。タイムスタンプのリンクから元の講義に戻れます。

<details>
<summary>対応する 21 の講座サイトを見る</summary>

- **オンライン講座** — Coursera、Udemy、edX、Khan Academy、Udacity、LinkedIn Learning、Pluralsight
- **公開講座とプログラミング** — MIT OpenCourseWare、Open Yale Courses、Harvard CS50、freeCodeCamp、NTU OpenCourseWare、NTHU OpenCourseWare
- **クリエイティブスキル** — Domestika、Skillshare、MasterClass
- **中国語の学習サイト** — 中国大学 MOOC、学堂在线、慕课网、智慧树、国家中小学智慧教育平台

</details>

利用できる機能は講義ページやプレーヤーによって異なります。ログインや契約が必要な講座もあります。保護された動画ではスクリーンショットを撮れない場合があります。

> **ソースからビルドする場合**　0.4.0 の講座連携は Chrome と Edge のストア版に含まれます。公開リポジトリと GitHub が自動生成する **Source code** アーカイブには含まれません。[リリースページ](https://github.com/Lefeaker/zendio/releases/tag/zendio-0.4.0) には更新内容とストアへのリンクがあり、インストーラーの配布はありません。

## 現在の機能

- 設定と初回セットアップは 57 の言語・地域設定、ライト / ダーク / システム連動テーマ、画面幅に応じたレイアウトに対応しています。
- Chrome と Edge は選択したローカルフォルダに直接保存できます。フォルダだけで有効な Vault として使え、REST URL や API キーは不要です。Firefox の直接書き込みには Obsidian Local REST API を使用します。
- Vault を接続せずに Markdown をダウンロードすることもできます。
- YouTube と Bilibili の長編動画やビデオポッドキャストに対応しています。Chrome と Edge のストア版ではオンライン講座にも使えます。
- Bilibili の複数パートの動画では、パネルの P1、P2 などの見出しの下に、各パートのメモが時間順に並びます。同じ BV 番号の動画なら、動画モードを開いたままパートを切り替えて記録し、まとめて 1 つの Markdown ファイルに保存できます。別のパートのタイムスタンプをクリックすると、新しいタブでその位置が開きます。同じサイトで同一の BV 番号の別パートを開いても下書きを復元できます。既存の下書きが複数ある場合は現在の URL を優先し、自動的に統合しません。他のパートで保存済みのスクリーンショットは再利用できます。未取得の画像は該当パートに戻って撮影してください。
- 未保存の読書・動画ドラフトは直近 48 時間、最新 5 ページ、各ページ最大 20 件まで復元できます。
- 記事、動画、フラグメント、読書セッション、AI チャットにはそれぞれ専用のパステンプレートと YAML プレビューがあります。
- サポート、フィードバック、連絡先、更新履歴、利用規約、プライバシーポリシーは Options と初回セットアップから同じように開けます。

## 機能ハイライト

### Web クリッピング

- 選択テキストまたは記事全体を右クリックで保存。
- **Alt+Shift+Z**（macOS では **Option+Shift+Z**）で記事全体を保存。ツールバーの Zendio ボタンをクリックした場合と同じ動作です。ショートカットが使えない場合や動画用のキーと重なる場合は、ブラウザーで変更できます。Chrome では `chrome://extensions/shortcuts`、Edge では `edge://extensions/shortcuts` を開き、Firefox では `about:addons` の歯車メニューから「拡張機能のショートカットキーの管理」を選びます。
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

- 対応する講義や動画のページで再生位置を記録し、ノートからその場面に戻れます。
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

- [57 の言語・地域設定](../src/i18n/catalog/releaseLanguageNames.ts)から選べます。アラビア語、ヘブライ語、ペルシア語、ウルドゥー語では右から左への表示に対応します。
- 言語選択メニューでは各言語名をその言語の表記で表示します。

## 権限

Chrome と Edge のストア版では、講義ページと新しいタブで開いた埋め込み動画を関連付け、元の講義へのリンクを残すために `webNavigation` 権限を使います。更新時にブラウザーから権限の確認を求められる場合があります。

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
5. 保管庫またはダウンロードフォルダーで Markdown ファイルを開き、出典リンクと添付画像を確認します。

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
source_url: 'https://example.com/#:~:text=fragment'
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
