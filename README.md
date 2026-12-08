# claude-code-mods

Claude Code の mod を、プラグインのマーケットプレイスとして配布しています。

| mod | 表示する内容 |
| --- | --- |
| [token-limit](plugins/token-limit) | モデル、effort、コンテキストウィンドウの使用量、レート制限の使用率を、プロンプト下のフッター右側に表示 |
| [title-bar](plugins/title-bar) | セッション名、作業フォルダ、git ブランチを、フッターとターミナルのウィンドウタイトルに表示 |
| [context-pane](plugins/context-pane) | 会話のコンテキストに入っているものを、サイドペインに表示 |
| [context-line](plugins/context-line) | コンテキストに入っているメモリファイル、スキル、MCP サーバーを、プロンプト下に 1 行で表示 |
| [open-items](plugins/open-items) | 未回答の質問、確認しないまま置いた仮定、未検証の事実を台帳に記録し、開いている項目を入力欄の上に表示 |

## 導入

Claude Code で次を実行します。

```
/plugin marketplace add akagaya/claude-code-mods
/plugin install token-limit@claude-code-mods
/plugin install title-bar@claude-code-mods
/plugin install context-pane@claude-code-mods
/plugin install context-line@claude-code-mods
/plugin install open-items@claude-code-mods
```

最新版への更新は `/plugin marketplace update claude-code-mods` で行います。

マーケットプレイスを使わずに、`plugins/` 以下のフォルダを `~/.claude/skills/` にコピーしても動きます。

どの mod も、次に起動した Claude Code のセッションから読み込まれます。

## プラグインファイル(dist/)

`dist/` に、各 mod を 1 つのファイルにまとめた `<mod>.plugin` を置いています。mod のフォルダを zip にしたもので、Claude のアプリにプラグインとして保存し、Cowork などで使うためのものです。Cowork で各機能が動くかは未確認です。

`dist/` の中身は、次のコマンドで作り直せます。mod 名を省くと、すべての mod をまとめ直します。

```sh
scripts/package-plugins.sh [mod 名 ...]
```

mod を変更したら、`dist/` も作り直してください。

## 開発

各 mod のフォルダで次を実行します。

```sh
claude plugin validate .
claude plugin test .
```
