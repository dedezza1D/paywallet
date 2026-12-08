#!/usr/bin/env bash
# Wipes the demo's data and starts it again with only the seeded contacts. Postgres, Redis, MongoDB, Kafka and the
# file store go together, so none of them keeps references to data the others lost; the KMS key and the certificates
# stay.
set -euo pipefail

home=/opt/paywallet
repo="$home/repo"
env_file="$home/.env"

main() {
  TAG=$(cat "$home/deployed")
  export TAG
  local compose=(docker compose --project-directory "$repo/deploy/vm" -f "$repo/deploy/vm/compose.yml"
                 --env-file "$env_file")

  "${compose[@]}" stop app
  "${compose[@]}" rm --force --stop postgres redis mongo kafka files
  docker volume rm paywallet-demo_pgdata paywallet-demo_redisdata paywallet-demo_mongodata paywallet-demo_kafkadata \
    paywallet-demo_filesdata
  rotate_jwt_key
  "${compose[@]}" up -d --wait --wait-timeout 300
  echo "Demo data reset"
}

# User ids start over after the wipe, so a token signed with the old key would act as whoever gets its id next.
rotate_jwt_key() {
  local key tmp
  key=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 | tr -d '\n')
  tmp=$(mktemp "$env_file.XXXXXX")
  grep -v '^JWT_PRIVATE_KEY=' "$env_file" > "$tmp"
  printf "JWT_PRIVATE_KEY='%s'\n" "$key" >> "$tmp"
  mv "$tmp" "$env_file"
}

main "$@"
