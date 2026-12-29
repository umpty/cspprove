#!/usr/bin/env bash
# Proves the tool on real applications, in containers. The code, the browsers' work and the
# results live in a Docker volume, nothing of the machine is mounted, and every step cleans up.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
image=mcr.microsoft.com/playwright:v1.66.1-noble
volume=cspprove-prove-work
network=cspprove-prove-net
apps=${APPS:-memos gitea forgejo linkding}

declare -A source=(
  [memos]=neosmemo/memos:stable
  [gitea]=gitea/gitea:latest
  [forgejo]=codeberg.org/forgejo/forgejo:12
  [linkding]=sissbruecker/linkding:latest
)
declare -A port=([memos]=5230 [gitea]=3000 [forgejo]=3000 [linkding]=9090)
declare -A shrunk=([memos]=chromium,firefox,webkit [gitea]=chromium,firefox [forgejo]=chromium,firefox [linkding]=chromium,firefox,webkit)

cleanup() {
  docker rm -f cspprove-prove-app cspprove-prove-proxy > /dev/null 2>&1 || true
  docker volume rm "$volume" > /dev/null 2>&1 || true
  docker network rm "$network" > /dev/null 2>&1 || true
}
trap cleanup EXIT

runner() {
  docker run --rm --network "$network" --cpus 2 --memory 1200m --pids-limit 1024 \
    -v "$volume":/work -w /work/cspprove "$@"
}

docker network create "$network" > /dev/null
docker volume create "$volume" > /dev/null
(cd "$here" && git ls-files -z | COPYFILE_DISABLE=1 xargs -0 tar cf -) 2> /dev/null |
  docker run -i --rm -v "$volume":/work "$image" bash -c 'mkdir -p /work/cspprove && tar xf - -C /work/cspprove 2> /dev/null && cd /work/cspprove && npm ci --ignore-scripts --no-audit --no-fund > /dev/null 2>&1'

for app in $apps; do
  echo "== $app"
  docker pull -q "${source[$app]}" > /dev/null
  extra=()
  case $app in
    gitea) extra=(-e GITEA__security__INSTALL_LOCK=true -e GITEA__database__DB_TYPE=sqlite3 -e GITEA__server__ROOT_URL=http://cspprove-prove-app:3000/ -e GITEA__server__DOMAIN=cspprove-prove-app) ;;
    linkding) extra=(-e LD_SUPERUSER_NAME=prover -e LD_SUPERUSER_PASSWORD=Prover-pass-1 -e LD_CSRF_TRUSTED_ORIGINS=http://cspprove-prove-proxy:8080) ;;
    forgejo) extra=(-e FORGEJO__security__INSTALL_LOCK=true -e FORGEJO__database__DB_TYPE=sqlite3 -e FORGEJO__server__ROOT_URL=http://cspprove-prove-app:3000/ -e FORGEJO__server__DOMAIN=cspprove-prove-app) ;;
  esac
  docker run -d --name cspprove-prove-app --network "$network" --cpus 1 --memory 700m --pids-limit 512 \
    "${extra[@]}" "${source[$app]}" > /dev/null
  site=http://cspprove-prove-app:${port[$app]}
  runner "$image" node -e "
    const stop = Date.now() + 120000;
    (async () => { while (Date.now() < stop) { try { if ((await fetch('$site/')).status < 500) return; } catch {} await new Promise((r) => setTimeout(r, 1000)); } process.exit(1); })();"
  case $app in
    gitea) docker exec -u git cspprove-prove-app gitea admin user create --admin --username prover --password 'Prover-pass-1' --email prover@example.test --must-change-password=false > /dev/null ;;
    forgejo) docker exec -u git cspprove-prove-app forgejo admin user create --admin --username prover --password 'Prover-pass-1' --email prover@example.test --must-change-password=false > /dev/null ;;
  esac
  tool=(node src/cli.ts)
  common=(--site "$site" --allow-host cspprove-prove-app --policy "prove/$app/policy.txt" --scripts "prove/$app" --config "prove/$app/playwright.config.ts" --out "/work/out-$app")
  echo "-- run, in three browsers"
  runner "$image" "${tool[@]}" run "${common[@]}" || echo "exit $?"
  echo "-- shrink, where the run is proven"
  runner "$image" "${tool[@]}" shrink "${common[@]}" --browsers "${shrunk[$app]}" --repeat 1 || echo "exit $?"
  if runner "$image" test -s "/work/out-$app/policy.min.txt"; then
    echo "-- the smallest policy on a real server, in front of the application"
    docker run -d --name cspprove-prove-proxy --network "$network" --cpus 0.5 --memory 100m \
      -v "$volume":/work "$image" node /work/cspprove/prove/proxy.mjs "$site" 8080 "/work/out-$app/policy.min.txt" > /dev/null
    sleep 2
    projects=(); for one in ${shrunk[$app]//,/ }; do projects+=(--project "$one"); done
    runner -e SITE=http://cspprove-prove-proxy:8080 "$image" npx playwright test --config "prove/$app/playwright.config.ts" "${projects[@]}" --workers 1 --reporter line || echo "exit $?"
    runner "$image" node -e "fetch('http://cspprove-prove-proxy:8080/__csp-count').then((r) => r.json()).then((list) => console.log('refusals reported by the browsers:', list.length, list.slice(0, 3)))"
    docker rm -f cspprove-prove-proxy > /dev/null
  fi
  docker rm -f cspprove-prove-app > /dev/null
  docker rmi "${source[$app]}" > /dev/null 2>&1 || true
done
