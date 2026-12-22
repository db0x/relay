#!/bin/bash
# Baut die signierte APK und legt sie dorthin, wo Relay sie ausliefert
# (backend/routes/androidapp.js): <STATE_DIR>/app/ — ueber den laufenden
# Backend-Container, denn der State-Ordner gehoert auf dem Host root.
#   tools/release.sh                      in das lokale Relay
#   tools/release.sh ssh://nutzer@host    in das Relay eines Servers
# Heisst der Container anders als relay-backend-1: RELAY_CONTAINER=... davor.
# Vorher versionCode und versionName in app/build.gradle.kts hochzaehlen.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -n "${1:-}" ] && export DOCKER_HOST="$1"
c="${RELAY_CONTAINER:-relay-backend-1}"
[ -f keystore.properties ] || { echo "keystore.properties fehlt - ohne Signatur keine Auslieferung (README)" >&2; exit 1; }

./gradlew :app:assembleRelease
out=app/build/outputs/apk/release
dir=/data/state/app

# Erst daneben, dann umbenennen: so liefert Relay nie eine halbe Datei aus.
# Die Versionsangabe zuletzt, sonst boete es eine APK an, die noch nicht da ist.
docker exec "$c" mkdir -p "$dir"
docker cp "$out/app-release.apk" "$c:$dir/circle.apk.neu"
docker cp "$out/output-metadata.json" "$c:$dir/output-metadata.json.neu"
docker exec "$c" sh -c "cd $dir && chmod 644 *.neu && mv circle.apk.neu circle.apk && mv output-metadata.json.neu output-metadata.json"
echo "Bereitgestellt: $(grep -o '"versionName": *"[^"]*"' "$out/output-metadata.json")"
