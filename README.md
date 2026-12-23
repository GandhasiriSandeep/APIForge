# APIForge

An internal API client and collaboration platform: run, save, version and share API requests across teams.

| Path | What it is |
| --- | --- |
| `apps/web` | React 18 web app |
| `services/core-api` | Express API, plus the MySQL schema in `migrations/` |
| `services/runner` | Sends the requests people compose. Internal, has no database access |
| `deploy/k8s` | Kubernetes manifests (Kustomize) |

## Run it locally

You need Node 22, pnpm (`corepack enable`) and Docker.

```sh
pnpm install
cp services/core-api/.env.example services/core-api/.env
cp services/runner/.env.example services/runner/.env
docker compose up -d --wait
pnpm migrate
pnpm dev
```

Open http://localhost:5173 and sign in with any email address.

## Test

```sh
pnpm typecheck
pnpm test
```

The Core API tests use the MySQL from `docker compose`. Each test file creates its own database and drops it afterwards. Set `TEST_DATABASE_URL` to use another server.

## Change the schema

Add a new numbered file to `services/core-api/migrations`. Never edit one that has been applied: the migration run stops if it finds a changed file.

## Sending requests

The web app posts a request to `POST /api/v1/runs`. The Core API adds auth and body headers and passes it to the runner, which sends it and returns the response.

The runner refuses private, loopback and cloud metadata addresses, also when a DNS name or a redirect leads there. To let people call APIs on your own network, list the ranges in `OPEN_PRIVATE_CIDRS`, and open them in the NetworkPolicy in `deploy/k8s/runner.yaml` too. A request may take 30 seconds (`TIMEOUT_MS`) and return 5 MB (`MAX_RESPONSE_BYTES`); a longer response is cut off.

## Sign-in

With `AUTH_MODE=sso`, the web app sends people to `SSO_LOGIN_URL?redirect_uri=<app URL>` and expects them back at `<app URL>#token=<JWT>`. The API checks the token's signature, issuer, audience and expiry, then creates or updates the matching user. `services/core-api/.env.example` lists every setting.

`AUTH_MODE=dev` lets anyone sign in as anyone and does not start with `NODE_ENV=production`.

## Deploy

1. Replace the `example.com` values in `deploy/k8s/kustomization.yaml` and `deploy/k8s/ingress.yaml`.
2. Create the secret the API reads its database address from:

   ```sh
   kubectl -n apiforge create secret generic core-api --from-literal=DATABASE_URL='mysql://user:password@host:3306/apiforge'
   ```

3. Run `kubectl apply -k deploy/k8s`. Each API pod applies pending migrations before it starts.
