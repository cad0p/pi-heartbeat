#!/usr/bin/env bash
# Build what Pi Roam and bb load on a piercloud: pi-heartbeat-<version>-pc.tar.gz and its .sha256.
#
# Everything goes out as source. Four files take the place of the lines in pc/ that name them, or of the package
# import that does: neither app has this package's src/ or @cad0p/pi-background-work.
#
# Reproducible: sorted names, fixed owner, mode and mtime, gzip without a name.
#
#   pack-pc.sh [outdir] [version]            the archive
#   pack-pc.sh --folder <folder> [version]   the same files as a folder: npm packs it with the package
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
folder=""
if [[ "${1:-}" == --folder ]]; then folder=${2:?--folder needs a folder}; shift; fi
out=${1:-$root/dist/pc}
version=${2:-$(node -p "require('$root/package.json').version")}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "pack-pc: '$version' is not a version" >&2; exit 2; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cd "$root"
mkdir "$stage/durable"
cp pc/*.ts pc/*.tsx pc/*.css pc/*.json LICENSE "$stage/"
cp pc/durable/*.ts "$stage/durable/"
rm "$stage/css.d.ts"
cp src/words.ts "$stage/words.ts"
sed 's#"@cad0p/pi-background-work/policy"#"./policy.ts"#' src/wait-limit.ts > "$stage/wait-limit.ts"
for name in footer policy; do cp "node_modules/@cad0p/pi-background-work/src/$name.ts" "$stage/$name.ts"; done
# A type is gone once the host has read the file, and node's own modules are there (the page loads neither file that
# uses them); anything else these import would be missing.
if (cd "$stage" && grep -HnE '^(import|export|\}) .*from' words.ts wait-limit.ts footer.ts policy.ts) |
  grep -vE ':import type |from "node:|from "\./policy\.ts"'; then
  echo "pack-pc: a shared file imports what no host has" >&2
  exit 1
fi
node -e '
const fs = require("fs");
const [dir, version] = process.argv.slice(1);
for (const name of ["plugin.json", "package.json"]) {
  const file = dir + "/" + name;
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version }, null, 2) + "\n");
}' "$stage" "$version"
if [[ -n "$folder" ]]; then
  rm -rf "${root:?}/$folder"
  mkdir -p "$root/$folder"
  cp -R "$stage/." "$root/$folder/"
  exit 0
fi
mkdir -p "$out"
name="pi-heartbeat-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
