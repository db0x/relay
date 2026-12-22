#!/bin/bash
# Baut die signierte APK und legt sie dorthin, wo Relay sie ausliefert
# (backend/routes/androidapp.js): <STATE_DIR>/app/ — ueber den laufenden
# Backend-Container, denn der State-Ordner gehoert auf dem Host root.
#   tools/release.sh                      in das lokale Relay
#   tools/release.sh nutzer@host          in das Relay eines Servers (per SSH)
# Heisst der Container anders als relay-backend-1: RELAY_CONTAINER=... davor.
# Vorher versionCode und versionName in app/build.gradle.kts hochzaehlen.
set -euo pipefail
cd "$(dirname "$0")/.."
host="${1:-}"
c="${RELAY_CONTAINER:-relay-backend-1}"
# Ein Shell-Befehl im Backend-Container, hier oder auf dem Server; stdin geht mit
im_container() {
  if [ -n "$host" ]; then ssh "$host" "docker exec -i $c sh -c '$1'"
  else docker exec -i "$c" sh -c "$1"; fi
}
[ -f keystore.properties ] || { echo "keystore.properties fehlt - ohne Signatur keine Auslieferung (README)" >&2; exit 1; }

./gradlew :app:assembleRelease
out=app/build/outputs/apk/release
dir=/data/state/app

# Erst daneben, dann umbenennen: so liefert Relay nie eine halbe Datei aus.
# Die Versionsangabe zuletzt, sonst boete es eine APK an, die noch nicht da ist.
im_container "mkdir -p $dir && cat > $dir/neu.apk && mv $dir/neu.apk $dir/circle.apk" < "$out/app-release.apk"
im_container "cat > $dir/neu.json && mv $dir/neu.json $dir/output-metadata.json" < "$out/output-metadata.json"
echo "Bereitgestellt: $(grep -o '"versionName": *"[^"]*"' "$out/output-metadata.json")"
