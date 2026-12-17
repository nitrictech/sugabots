#!/bin/sh
set -eu
umask 077
mkdir -p /data/state /data/files

# Generate keys once on a fresh volume. A hard link publishes the complete
# file without ever replacing a key from an earlier start.
key() {
  path=/data/"$1"
  if [ ! -f "$path" ]; then
    if [ -d /data/state/sugabots ]; then
      echo "Missing $1. Restore it from backup or set it in the environment." >&2
      return 1
    fi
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
export PUBLIC_URL BETTER_AUTH_SECRET SECRETS_ENCRYPTION_KEY
exec workerd serve docker/workerd/config.capnp --socket-addr "http=*:$PORT"
