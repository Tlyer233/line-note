#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
cli="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
node="/opt/homebrew/bin/node"
[ -x "$node" ] || node="$(command -v node)"
unset VSCODE_IPC_HOOK_CLI
[ -s line-note.vsix ] && [ -s runtime.cjs ] && [ -x "$cli" ] || { echo "请用 deploy.sh 生成完整安装包"; exit 1; }
before=$("$node" runtime.cjs check)
"$node" runtime.cjs enable
if ! "$cli" --install-extension "$PWD/line-note.vsix" --force; then
  if [[ "$before" != enabled ]]; then "$node" runtime.cjs disable; fi
  exit 1
fi
"$cli" --list-extensions --show-versions | grep -i '^local\.line-note@'
echo '首次安装后请完全退出 VS Code，再打开。'
