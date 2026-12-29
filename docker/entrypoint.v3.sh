#!/usr/bin/env bash
set -e

mkdir -p /config /recordings
/setuid.sh

# `gosu dashcam` (user form, NOT `dashcam:dashcam`): calls initgroups() so
# supplementary groups from /etc/group — including the GPU render group (e.g.
# Synology GID 937) added by setuid.sh — remain applied.
exec gosu dashcam node /app/apps/api/dist/main.js
