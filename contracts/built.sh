#!/bin/sh
# Prints the files in the repository that build.sh writes. CI deletes them before it builds.
set -eu
cd "$(dirname "$0")/.."
git ls-files contracts/engine contracts/stellar contracts/sources.txt sdk/src/bindings
# Also one whose contract is gone. Of those kept from an older contract, the first line says something else.
git ls-files "apps/*.ts" | while read -r file; do if head -n 1 "$file" | grep -q "^// Generated from "; then echo "$file"; fi; done
