#!/bin/sh
set -eu
cd "${BACKUP_DIR:-/backups}"
test -s .stockpilot-backup-status
grep -qx 'status=created' .stockpilot-backup-status
timestamp="$(sed -n 's/^timestamp=//p' .stockpilot-backup-status)"
archive="$(sed -n 's/^archive=//p' .stockpilot-backup-status)"
case "$timestamp" in ''|*[!0-9]*) exit 1;; esac
case "$archive" in stockpilot-*.dump) ;; *) exit 1;; esac
case "$archive" in */*) exit 1;; esac
test -s "$archive"
test -s "$archive.sha256"
now="$(date +%s)"
test "$timestamp" -le "$now"
test "$((now - timestamp))" -le "$((${BACKUP_INTERVAL_SECONDS:-86400} + 7200))"
