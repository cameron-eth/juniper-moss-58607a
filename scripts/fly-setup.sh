#!/usr/bin/env bash
# One-time move of the Sleeper Rank worker from this computer to Fly.io (CLOUD.md). Run it from
# the repository folder, with the local worker STOPPED. Afterwards nothing runs on this computer.
#
#   scripts/fly-setup.sh [path-to-local-database] [volume-size-gb]
#
# It creates the app and its volume (if missing), copies .env.sync into Fly secrets, deploys, then
# uploads the local PGlite database and swaps it in whole. The cloud worker waits until then
# (scripts/cloud-start.js), so it never starts on a half-copied or empty database.
set -euo pipefail

APP=sleeper-rank-worker
REGION=sjc
SOURCE=${1:-${SLEEPER_RANK_DATA_DIR:-$HOME/.local/share/sleeper-rank/rebuilt}}
SIZE_GB=${2:-40}
ARCHIVE=sleeper-rank-db.tgz

[ -d "$SOURCE" ] || SOURCE=data/live
[ -f "$SOURCE/PG_VERSION" ] || { echo "No database at $SOURCE: pass its path as the first argument."; exit 1; }
[ -f .env.sync ] || { echo "Run this from the sleeper-rank folder (no .env.sync here)."; exit 1; }
command -v fly >/dev/null || { echo "Install flyctl first: https://fly.io/docs/flyctl/install/"; exit 1; }
fly auth whoami >/dev/null || { echo "Log in first: fly auth login"; exit 1; }
if pgrep -f "src/server.js" >/dev/null; then
  echo "The local worker is still running. Stop it first (and its supervisor, scripts/run-worker.py)."
  exit 1
fi

echo "== Database: $SOURCE ($(du -sh "$SOURCE" | cut -f1))"

if ! fly status -a "$APP" >/dev/null 2>&1; then
  echo "== Creating app $APP"
  fly apps create "$APP"
fi
if ! fly volumes list -a "$APP" | grep -q sleeper_data; then
  echo "== Creating ${SIZE_GB} GB volume in $REGION"
  fly volumes create sleeper_data --size "$SIZE_GB" --region "$REGION" -a "$APP" --yes
fi

echo "== Copying .env.sync into Fly secrets"
fly secrets import -a "$APP" --stage < .env.sync

echo "== Deploying (the worker waits for its database)"
fly deploy -a "$APP" --ha=false

echo "== Packing the database"
rm -f "$ARCHIVE"
tar -czf "$ARCHIVE" -C "$(dirname "$SOURCE")" "$(basename "$SOURCE")"
LOCAL_BYTES=$(wc -c < "$ARCHIVE" | tr -d ' ')
echo "   $ARCHIVE: $LOCAL_BYTES bytes"

echo "== Uploading"
fly ssh console -a "$APP" -C "rm -f /data/$ARCHIVE"
printf 'put %s /data/%s\n' "$ARCHIVE" "$ARCHIVE" | fly sftp shell -a "$APP"
REMOTE_BYTES=$(fly ssh console -a "$APP" -C "stat -c %s /data/$ARCHIVE" | tr -dc '0-9')
if [ "$REMOTE_BYTES" != "$LOCAL_BYTES" ]; then
  echo "Upload incomplete ($REMOTE_BYTES of $LOCAL_BYTES bytes). Nothing was changed; run this again."
  exit 1
fi

echo "== Unpacking beside the live path, then swapping it in"
fly ssh console -a "$APP" -C "sh -c 'set -e; rm -rf /data/incoming; mkdir /data/incoming; tar -xzf /data/$ARCHIVE -C /data/incoming; test ! -e /data/live; mv /data/incoming/$(basename "$SOURCE") /data/live; rm -rf /data/incoming /data/$ARCHIVE'"

echo "== Done. The worker starts within a minute. Follow it with: fly logs -a $APP"
echo "   Keep $ARCHIVE (and $SOURCE) as a backup until the first ranking publishes from the cloud."
