#!/usr/bin/env bash
# Makes apps/demo/snapshot in a container that has FFmpeg and espeak-ng, so the result does not depend on this computer.
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm -v "$PWD:/repo:ro" -v "$PWD/apps/demo:/out" node:24-alpine sh -ec '
  apk add --no-cache ffmpeg espeak-ng font-liberation >/dev/null
  mkdir /work && cd /repo
  tar -c --exclude=node_modules --exclude=.next --exclude=.git --exclude=data --exclude=dist --exclude=.env --exclude=snapshot . | tar -x -C /work
  cd /work && npm i -g pnpm@9.15.0 >/dev/null 2>&1 && pnpm install --frozen-lockfile >/dev/null
  CAPTION_FONT="Liberation Sans" pnpm --filter @cutpilot/demo snapshot
  rm -rf /out/snapshot && cp -r apps/demo/snapshot /out/snapshot
'
