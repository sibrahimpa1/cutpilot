#!/usr/bin/env sh
set -e
# Fetch the local Whisper model on first start (≈148 MB, kept in the data volume).
if [ "${WHISPER_AUTO_DOWNLOAD:-1}" = "1" ] && [ ! -f "${WHISPER_MODEL:-$DATA_DIR/models/ggml-base.en.bin}" ]; then
  bash /app/scripts/download-whisper-model.sh || echo "Whisper model download failed; transcription will be disabled."
fi
# Started directly, not through pnpm, so SIGTERM reaches the process and it can shut down cleanly.
case "$1" in
  web) cd /app/apps/web && exec node node_modules/next/dist/bin/next start -H 0.0.0.0 -p 3210 ;;
  worker) cd /app/apps/worker && exec node --import tsx src/index.ts ;;
  *) exec "$@" ;;
esac
