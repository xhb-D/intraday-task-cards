#!/bin/bash
set -euo pipefail
umask 077

root="$(cd "$(dirname "$0")" && pwd)"
controller="$root/scripts/personal-chime-control.py"
if [[ "$#" -gt 1 ]]; then
  printf '%s\n' '用法：install-on-this-mac.sh [--resume | --update | --resume-update]' >&2
  exit 2
fi

case "${1:-}" in
  ""|--resume)
    requested="${1:-}"
    scratch="$(mktemp -d "${TMPDIR:-/tmp}/chime-helper-first-install.XXXXXX")"
    trap 'rm -f -- "$scratch/initial.json"; rmdir -- "$scratch"' EXIT
    /usr/bin/python3 "$root/scripts/make-empty-install-snapshot.py" "$scratch/initial.json"
    set -- install --snapshot "$scratch/initial.json"
    if [[ "$requested" == --resume ]]; then set -- "$@" --resume; fi
    ;;
  --update) set -- update ;;
  --resume-update) set -- resume-update ;;
  *)
    printf '%s\n' '用法：install-on-this-mac.sh [--resume | --update | --resume-update]' >&2
    exit 2
    ;;
esac

if [[ -x "$root/bin/chime-helper" ]]; then set -- "$@" --binary "$root/bin/chime-helper"; fi
/usr/bin/python3 "$controller" "$@"
