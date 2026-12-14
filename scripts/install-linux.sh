#!/bin/bash
# Target the Linux desktop, even from a Remote SSH terminal.
set -euo pipefail
cd "$(dirname "$0")/.."
unset VSCODE_IPC_HOOK_CLI
cli=/usr/bin/code
[ -x "$cli" ] && [ -s line-note.vsix ] && [ -s dist/runtime.cjs ] || { echo '先运行 npm run package 并检查 /usr/bin/code'; exit 1; }
before=$(node dist/runtime.cjs check)
node dist/runtime.cjs enable
if ! "$cli" --install-extension "$PWD/line-note.vsix" --force; then
  if [[ "$before" != enabled ]]; then node dist/runtime.cjs disable; fi
  exit 1
fi
"$cli" --list-extensions --show-versions | grep -i '^local\.line-note@'
