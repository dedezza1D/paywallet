#!/usr/bin/env bash
# Dumps Postgres and MongoDB, encrypts them for an age key kept off the VM and uploads them to an S3-compatible
# bucket outside the cloud account that hosts the VM. Keeps 14 days.
set -euo pipefail

set -a
. /opt/paywallet/backup.env
set +a

stamp=$(date -u +%Y%m%dT%H%M%SZ)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

docker exec paywallet-demo-postgres-1 pg_dump -U paywallet -Fc paywallet \
  | age -r "$BACKUP_AGE_RECIPIENT" > "$work/postgres-$stamp.dump.age"
docker exec paywallet-demo-mongo-1 mongodump --quiet --archive --gzip --db paywallet \
  | age -r "$BACKUP_AGE_RECIPIENT" > "$work/mongo-$stamp.archive.gz.age"

rclone copy "$work" "backup:$BACKUP_BUCKET/paywallet"
rclone delete --min-age 14d "backup:$BACKUP_BUCKET/paywallet"
echo "Backup $stamp uploaded"
