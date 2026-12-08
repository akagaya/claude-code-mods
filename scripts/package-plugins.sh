#!/usr/bin/env bash
# plugins/ 以下の各 mod を <mod>.plugin(mod のファイルを .claude-plugin/ が最上位に来るよう zip したもの)にまとめ、dist/ に置く。
# 使い方: scripts/package-plugins.sh [mod 名 ...]   (省略時はすべての mod)
# エンジンが書き出す型定義、.git、エディタや OS が作るファイル、ログ、シンボリックリンクは含めない。
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ "$#" -eq 0 ]; then
  set -- $(cd "$root/plugins" && ls -d */ | tr -d /)
fi

mkdir -p "$out"

for mod in "$@"; do
  src="$root/plugins/$mod"
  [ -f "$src/.claude-plugin/plugin.json" ] || { echo "skip: $mod (plugin.json がない)" >&2; continue; }

  copy="$work/$mod"
  mkdir -p "$copy"
  cp -RP "$src/." "$copy/"
  find "$copy" \( -type l -o -name .git -o -name .mcpb-cache -o -name .DS_Store -o -name '*~' -o -name '*.swp' -o -name '*.log' -o -path '*/.claude-plugin/types' \) -prune -exec rm -rf {} +

  if command -v claude >/dev/null 2>&1; then
    claude plugin validate "$copy" >/dev/null || { echo "validate failed: $mod" >&2; exit 1; }
  fi

  rm -f "$out/$mod.plugin"
  (cd "$copy" && zip -qr -X "$out/$mod.plugin" .)
  echo "packaged: dist/$mod.plugin"
done
