#!/bin/sh
# tiny helper: fs.sh METHOD PATH [JSON]
API=${FLAGSMITH_API_URL:-http://localhost:8000/api/v1}
if [ -n "$3" ]; then
  curl -s -X "$1" "$API$2" -H "Authorization: Token $FS_TOKEN" -H 'Content-Type: application/json' -d "$3"
else
  curl -s -X "$1" "$API$2" -H "Authorization: Token $FS_TOKEN"
fi
