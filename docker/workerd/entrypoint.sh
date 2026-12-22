#!/bin/sh
set -eu
umask 077
# workerd's local alarm index and file store need one owner. The lock
# remains held across exec and is released by the kernel even on SIGKILL.
exec 9>>/data/server.lock
if ! flock -n 9; then
  echo "This volume already has a server or does not support file locks." >&2
  exit 1
fi
mkdir -p /data/state /data/files

# Each object has its own SQLite file, alongside the namespace alarm index.
# Never turn a partial restore into an empty directory open for first signup.
has_objects() {
  for db in "$1"/*.sqlite; do
    if [ -f "$db" ] && [ "${db##*/}" != metadata.sqlite ]; then return 0; fi
  done
  return 1
}
if has_objects /data/state/workspaces && ! has_objects /data/state/sugabots; then
  echo "Workspace data exists without the account directory. Restore the entire volume." >&2
  exit 1
fi

# Generate keys once on a fresh volume. A hard link publishes the complete
# file without ever replacing a key from an earlier start.
key() {
  path=/data/"$1"
  if [ ! -f "$path" ]; then
    if [ -d /data/state/sugabots ] || [ -d /data/state/workspaces ]; then
      echo "Missing $1. Restore it from backup or set it in the environment." >&2
      return 1
    fi
    echo "Generating $1 in /data. Protect the volume and encrypt backups, which include this key." >&2
    temporary=$(mktemp /data/secret.XXXXXXXX)
    head -c 32 /dev/urandom | base64 > "$temporary"
    ln "$temporary" "$path" || { rm -f "$temporary"; return 1; }
    rm "$temporary"
  fi
  cat "$path"
}
: "${PORT:=3000}"
: "${PUBLIC_URL:=http://localhost:$PORT}"
if [ "${EMAIL_PROVIDER:-console}" = console ]; then
  : "${EMAIL_TRANSACTIONAL_FROM:=Sugabots <sugabots@localhost>}"
  export EMAIL_TRANSACTIONAL_FROM
fi
if [ -z "${BETTER_AUTH_SECRET:-}" ]; then BETTER_AUTH_SECRET=$(key BETTER_AUTH_SECRET); fi
if [ -z "${SECRETS_ENCRYPTION_KEY:-}" ]; then SECRETS_ENCRYPTION_KEY=$(key SECRETS_ENCRYPTION_KEY); fi
# The first health request schedules each local database to reopen once.
SUGABOTS_BOOT_ID=$(head -c 16 /dev/urandom | base64)
export PUBLIC_URL BETTER_AUTH_SECRET SECRETS_ENCRYPTION_KEY SUGABOTS_BOOT_ID
exec workerd serve docker/workerd/config.capnp --socket-addr "http=*:$PORT"
