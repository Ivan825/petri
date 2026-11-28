#!/usr/bin/env bash
# Codespaces / Dev Containers: self-hosted Flagsmith with experimentation, set up
# with no clicks, plus Petri built from source and the demo shop's dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
export DJANGO_SECRET_KEY="${DJANGO_SECRET_KEY:-$(openssl rand -hex 32)}" WAREHOUSE_CREDENTIALS_SECRET="${WAREHOUSE_CREDENTIALS_SECRET:-$(openssl rand -hex 32)}"
docker compose -f selfhost/docker-compose.yml up -d
node selfhost/bootstrap.mjs --dir .
(cd extension && npm ci --no-audit --no-fund && npm run package)
(cd demo-app && npm ci --no-audit --no-fund)
cat <<MSG

Ready. Petri connects to the Flagsmith in this codespace on its own (reload the window if the sidebar says "Connect").
  Dashboard login: .petri/admin.json
  Demo shop:       cd demo-app && node --env-file=../flagsmith.env server.mjs   (port 3000)
  Send shoppers:   cd demo-app && node simulate.mjs --shoppers 300
MSG
