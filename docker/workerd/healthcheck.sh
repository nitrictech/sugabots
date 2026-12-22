#!/bin/bash
# Opening the directory schedules repair of local alarm indexes once per boot.
set -eu
port=${PORT:-3000}
origin=${PUBLIC_URL:-http://localhost:$port}
host=${origin#*://}
exec 3<>"/dev/tcp/127.0.0.1/$port"
printf 'GET /api/health HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n' "${host%%/*}" >&3
read -r -t 8 _ status _ <&3
test "$status" = 200
