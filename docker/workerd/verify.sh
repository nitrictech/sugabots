#!/usr/bin/env bash
# Run from the checkout root. Never use an installation's environment or volumes.
set -euo pipefail
unset COMPOSE_PROFILES COMPOSE_ENV_FILES DATABASE_DIRECT_URL
export COMPOSE_PROJECT_NAME="sugabots-workerd-$(node -p 'crypto.randomUUID()')"
# Keep the verifier's database address stable across a real PostgreSQL
# shutdown. Docker chooses a new port on each start for a port bound to 0.
POSTGRES_PORT="$(node -e '
  const server = require("node:net").createServer()
  server.listen(0, "127.0.0.1", () => {
    console.log(server.address().port)
    server.close()
  })
')"
export POSTGRES_PORT WORKERD_PORT=0 POSTGRES_USER=sugabots POSTGRES_DB=sugabots
export POSTGRES_PASSWORD="$(node -p 'crypto.randomUUID()')"
export BETTER_AUTH_SECRET="$(node -p 'crypto.randomUUID()')"
export SECRETS_ENCRYPTION_KEY="$(node -p 'crypto.getRandomValues(Buffer.alloc(32)).toString("base64")')"
compose_proof() {
	docker compose --env-file /dev/null -p "$COMPOSE_PROJECT_NAME" -f compose.yml -f docker/workerd/compose.yml "$@"
}
cleanup_proof() {
	if [ "$?" -ne 0 ]; then compose_proof logs --tail 80 workerd; fi
	compose_proof down --volumes --rmi local --timeout 2
}
trap cleanup_proof EXIT
compose_proof up -d --build workerd
export DATABASE_URL="postgresql://sugabots:$POSTGRES_PASSWORD@$(compose_proof port postgres 5432)/sugabots"
export WORKERD_TEST_CONTAINER="$(compose_proof ps -q workerd)"
export WORKERD_TEST_POSTGRES="$(compose_proof ps -q postgres)"
node_modules/.bin/vitest run --config docker/workerd/vitest.config.ts --reporter verbose
