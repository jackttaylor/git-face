#!/bin/sh
# Installs `git open` by linking bin/git-open into a directory on your PATH.
# Usage: sh install.sh [target-dir]
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Git Face needs Node.js 18 or newer, and 'node' was not found." >&2
  echo "Install it from https://nodejs.org (or 'brew install node'), then run this again." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Git Face needs Node.js 18 or newer (you have $(node -v))." >&2
  exit 1
fi

# The zip may have lost the executable bit, and macOS may quarantine downloads.
chmod +x "$DIR/bin/git-open" 2>/dev/null || true
if command -v xattr >/dev/null 2>&1; then xattr -dr com.apple.quarantine "$DIR" 2>/dev/null || true; fi

# Pick a target: argument, else a writable directory already on PATH, else ~/.local/bin.
TARGET="$1"
if [ -z "$TARGET" ]; then
  for d in "$HOME/.local/bin" "$HOME/bin" /opt/homebrew/bin /usr/local/bin; do
    case ":$PATH:" in *":$d:"*) if [ -d "$d" ] && [ -w "$d" ]; then TARGET="$d"; break; fi ;; esac
  done
fi
[ -z "$TARGET" ] && TARGET="$HOME/.local/bin"

mkdir -p "$TARGET"
ln -sf "$DIR/bin/git-open" "$TARGET/git-open"
echo "Linked $TARGET/git-open -> $DIR/bin/git-open"

case ":$PATH:" in
  *":$TARGET:"*)
    echo "Done. Run 'git open' inside any repository." ;;
  *)
    case "$(basename "${SHELL:-sh}")" in
      zsh) RC="$HOME/.zshrc" ;;
      bash) if [ "$(uname)" = Darwin ]; then RC="$HOME/.bash_profile"; else RC="$HOME/.bashrc"; fi ;;
      *) RC="$HOME/.profile" ;;
    esac
    LINE="export PATH=\"$TARGET:\$PATH\""
    if ! grep -qsF "$LINE" "$RC"; then
      printf '\n# Added by Git Face installer\n%s\n' "$LINE" >> "$RC"
      echo "Added $TARGET to your PATH in $RC"
    fi
    echo "Done. Open a new terminal (or run: source $RC), then run 'git open' in any repository." ;;
esac
