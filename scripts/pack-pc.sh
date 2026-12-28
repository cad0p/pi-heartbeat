#!/usr/bin/env bash
# Build what Pi Roam and bb load on a piercloud: pi-heartbeat-<version>-pc.tar.gz and its .sha256.
#
# Everything goes out as source. The two words files take the place of the lines in pc/ that name them: neither app
# has this package's src/ or @cad0p/pi-background-work.
#
# Reproducible: sorted names, fixed owner, mode and mtime, gzip without a name.
#
#   pack-pc.sh [outdir] [version]
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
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
cp node_modules/@cad0p/pi-background-work/src/footer.ts "$stage/footer.ts"
# A type is gone once the host has read the file; anything else these two import would be missing there.
if grep -HnE '^(import|export) .*from' "$stage/words.ts" "$stage/footer.ts" | grep -vE ':import type '; then
  echo "pack-pc: a words file imports what no host has" >&2
  exit 1
fi
node -e '
const fs = require("fs");
const [dir, version] = process.argv.slice(1);
for (const name of ["plugin.json", "package.json"]) {
  const file = dir + "/" + name;
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version }, null, 2) + "\n");
}' "$stage" "$version"
mkdir -p "$out"
name="pi-heartbeat-$version-pc.tar.gz"
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime='@0' --mode='u=rwX,go=rX' -C "$stage" -cf - . | gzip -9 -n > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
echo "$out/$name"
