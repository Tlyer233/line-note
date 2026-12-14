#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
cli="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
node="/opt/homebrew/bin/node"
[ -x "$node" ] || node="$(command -v node)"
unset VSCODE_IPC_HOOK_CLI
if "$cli" --list-extensions | grep -iFx 'local.line-note'; then "$cli" --uninstall-extension local.line-note; fi
"$node" runtime.cjs disable
echo "已移除 Line Note，工作区 .line-note 中的笔记已保留。"
