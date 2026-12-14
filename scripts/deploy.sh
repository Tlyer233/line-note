#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run package
ssh -o BatchMode=yes mac 'mkdir -p "$HOME/Applications/LineNote"'
scp -q -o BatchMode=yes line-note.vsix README.md dist/runtime.cjs scripts/install-mac.sh scripts/uninstall-mac.sh mac:Applications/LineNote/
ssh -o BatchMode=yes mac 'cd "$HOME/Applications/LineNote"; chmod +x install-mac.sh uninstall-mac.sh; ./install-mac.sh'
