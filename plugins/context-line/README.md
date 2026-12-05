# context-line

会話のコンテキストに入っているメモリファイル、スキル、MCP サーバーを、プロンプト下のステータスラインに 1 行で表示する、Claude Code の mod です。

```
ctx:[~/.claude/CLAUDE.md, CLAUDE.md], skill:[plugin-authoring], mcp:[docs]
```

- `ctx:[...]`: 自動で読み込まれたメモリファイル（`CLAUDE.md`、rules ファイル、自動メモリなど）。作業フォルダ内は相対パス、ホーム配下は `~/` から表示します。
- `skill:[...]`: 会話中に起動したスキル。新しい順・重複なしで並べます。
- `mcp:[...]`: ツールのスキーマがコンテキストに入っている MCP サーバー。ツール検索で遅延読み込みされるツールは、検索されるまで数えません。

空のグループは省き、3 つとも空なら行を出しません。行は端で切り詰めます。`statusLine` コマンドを設定している場合は、その出力の下に表示します。

メモリファイルと MCP サーバーは、セッション開始時と各ターンの終了時に読み直します。コンパクションや `/clear` でスキルは空になります。

## 導入

[claude-code-mods](../..) の一部です。

```
/plugin marketplace add akagaya/claude-code-mods
/plugin install context-line@claude-code-mods
```

次に起動した Claude Code のセッションから読み込まれます。

## 開発

```sh
claude plugin validate .
claude plugin test .
```
