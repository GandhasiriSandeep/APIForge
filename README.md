# APIForge

An internal API client and collaboration platform: run, save, version and share API requests across teams.

| Path | What it is |
| --- | --- |
| `apps/web` | React 18 web app |
| `services/core-api` | Express API, plus the MySQL schema in `migrations/` |
| `services/runner` | Sends the requests people compose. Internal, has no database access |
| `services/grpc-runner` | The same for gRPC, written in Go |
| `deploy/k8s` | Kubernetes manifests (Kustomize) |

## Run it locally

You need Node 22, pnpm (`corepack enable`), Go 1.27 and Docker.

```sh
pnpm install
cp services/core-api/.env.example services/core-api/.env
cp services/runner/.env.example services/runner/.env
cp services/grpc-runner/.env.example services/grpc-runner/.env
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

The Core API tests use the MySQL from `docker compose`. Each test file creates its own database and drops it afterwards. Set `TEST_DATABASE_URL` to use another server. The tests of live editing also use the Redis from `docker compose`, or `TEST_REDIS_URL`.

## Change the schema

Add a new numbered file to `services/core-api/migrations`. Never edit one that has been applied: the migration run stops if it finds a changed file.

## Sending requests

The web app posts a request to `POST /api/v1/runs`. The Core API adds auth and body headers and passes it to the runner, which sends it and returns the response.

The runner refuses private, loopback and cloud metadata addresses, also when a DNS name or a redirect leads there. To let people call APIs on your own network, list the ranges in `OPEN_PRIVATE_CIDRS`, and open them in the NetworkPolicy in `deploy/k8s/runner.yaml` too. A request may take 30 seconds (`TIMEOUT_MS`) and return 5 MB (`MAX_RESPONSE_BYTES`); a longer response is cut off.

Files in form-data, or a file as the whole body, can have up to 10 MB together. They go straight from the browser to the target and are not stored: saved requests and history keep only their names, so people choose the file again before they send.

### gRPC

Choose `gRPC` as the method, enter `host:port` and load the methods. They come from the server when it has [reflection](https://grpc.io/docs/guides/reflection/) switched on, and otherwise from `.proto` files you choose, which are saved with the request (up to 1 MB). Port 443 uses TLS and other ports do not; write `grpcs://` or `grpc://` in front to decide yourself.

All four kinds of method work. For one that takes a stream, write the messages as a JSON list; they are sent one after the other. The messages of an answer are shown together when it ends, or when the time or size limit is reached.

The gRPC runner has the same settings and blocks the same addresses as the HTTP runner. Its NetworkPolicy is in `deploy/k8s/grpc-runner.yaml`.

## Teams

| | Owner | Admin | Member | Viewer |
| --- | --- | --- | --- | --- |
| Use what the team shares | yes | yes | yes | yes |
| Edit it | yes | yes | yes | |
| Rename the team, manage people | yes | yes, except owners | | |
| Delete the team | yes | | | |

A team always has at least one owner. People can be added once they have signed in to APIForge.

## Notifications

Owners and admins of a team add Slack webhooks and email addresses under "Notifications" in the team, and can send a test message. When someone saves a version marked as breaking, a message goes to the team that the collection belongs to and to every team it is shared with. It has the names of the request, the collection and the person, the comment and a link, but nothing from the request itself. Nobody is notified about personal collections that are not shared with a team, and people a collection is shared with directly are not notified either.

Webhooks and addresses are stored encrypted. Slack works without any setting on the server, which must be able to reach `hooks.slack.com`. For email, set `SMTP_URL` and `MAIL_FROM`. `APP_URL` is used for the links.

Messages wait in the MySQL table `notification_deliveries`, and every Core API pod sends from it. A failed message is tried again after 1, 5, 30 and 120 minutes. In rare cases, such as a pod that stops while sending, a message can arrive twice.

## Audit log

The table `audit_log` records who created, changed, shared, forked, exported, published or deleted teams, collections and environments, who joined or left a team, and which secrets were sent where. It has the names of variables but never their values, and it keeps the name of something that was deleted. Saved versions of a request are not repeated here, because every version already has its author and comment.

Owners and admins of a team read its entries under "See activity" on the page of the team. Platform administrators have a section with everything, including personal collections and environments. Entries are never deleted.

## Collections

A collection belongs to one person or to a team, and the team roles above decide who may change it. Every save of a request adds a version with a comment, and earlier versions are kept. Under "See all versions", people can compare any two, comment on them, and open an earlier one to save it again as the newest.

An admin of a collection can share it with single people, or with a team they are in:

| | Viewer | Editor | Admin |
| --- | --- | --- | --- |
| Use and fork it | yes | yes | yes |
| Change it | | yes | yes |
| Share and delete it | | | yes |

In a team's own collections, owners and admins of the team are admins, members are editors and viewers are viewers. Whoever created a collection is its admin too. Sharing only adds to this, and viewers of a team stay viewers when their team is given more.

Requests and folders can be moved to another folder of the same collection on its page. Folders nest up to 10 levels.

A fork is a separate copy with the newest version of every request.

Requests are stored as typed, so a token typed under Auth is visible to everyone who can open the collection. Use a secret variable instead; the app says so when you save.

"Import a collection" reads files up to 10 MB. The variables go into a new environment with the same owner, and the result lists what could not be brought over and for which requests.

- **Postman**, exported as v2.0 or v2.1: folders, requests, auth and variables. Scripts, OAuth and other unsupported auth are left out, and files have to be chosen again.
- **OpenAPI 3.0 and 3.1, and Swagger 2.0**, as JSON or YAML: each operation becomes a request in a folder for its first tag, with example values from the file. The address of the API becomes the variable `baseUrl`, and auth uses empty variables to fill in. References to other files are not followed.

"Export" on the page of a collection downloads the newest version of every request. Everyone who can open the collection can do this. Environments, files and gRPC requests are not in either format.

- **Postman v2.1**: everything else, including credentials typed into a request.
- **OpenAPI 3.0**, as JSON: folders become tags, `{{variables}}` in a path become parameters, and what was typed becomes the examples. Schemas are guessed from the JSON in a request, and responses are not described. Credentials typed under Auth or in headers are left out; anything else in a URL or body is shown. OpenAPI can describe a path and method only once, so further requests to the same one are left out and listed after the download.

To open a cURL command as a request, paste it into the URL field. "Copy as cURL" does the reverse, for Unix shells (on Windows, use Git Bash or WSL). Variables are filled in, except secret ones, which stay as `{{name}}`.

## Marketplace

Admins of a collection can publish it from its page. Everyone who is signed in can then find it in the marketplace, open its requests as unsaved copies, and fork or export it. They get the newest version of every request, also of those saved later, but no earlier versions and no comments, and they cannot change anything. Credentials typed under Auth or in headers are left out for them; anything else in a URL or body is shown. Nothing is in the marketplace by default, and a fork of a published collection is not published itself.

## History

Every request that is sent is kept for 30 days, with its response, the active environments and the variables it used. People see only their own. Secret values are masked, also where the response repeats them, and credentials typed into a request and the contents of files are not kept. Request bodies over 256 KB are left out, longer responses are cut off, and binary responses are not kept. The Core API deletes expired entries every hour.

## Editing together

People who have the same saved request open edit it together: they see who else is there, and each change as it is typed. The method, URL, headers, auth, body and gRPC method are separate parts, and the last write to each wins. Unsaved edits are shared until the last person closes the request, and a new version still takes a save with a comment. Viewers follow along but cannot change anything for others. "Edit on your own" leaves the shared draft.

Credentials typed under Auth or in headers are not shared until someone saves them. Names, folders and versions that others change appear in the sidebar by themselves.

The web app connects to `/api/v1/live` with a WebSocket, so a proxy in front has to allow that and keep connections open for at least 30 seconds without traffic. Several API servers find each other through Redis (`REDIS_URL`), which holds only unsaved drafts and who is present. When Redis is away, everything but live editing keeps working.

## Environments

Write `{{name}}` in a request to use a variable. A person can have one personal and one team environment active at a time, and the global environment always applies. If a variable is in more than one, personal wins over team, and team wins over global.

Secret variables are encrypted with AES-256-GCM and never sent back to the browser. Each use is recorded in the audit log.

Only platform administrators can create and change the global environment. To make someone an administrator, run `UPDATE users SET is_platform_admin = TRUE WHERE email = '...'`.

## Sign-in

With `AUTH_MODE=sso`, the web app sends people to `SSO_LOGIN_URL?redirect_uri=<app URL>` and expects them back at `<app URL>#token=<JWT>`. The API checks the token's signature, issuer, audience and expiry, then creates or updates the matching user. `services/core-api/.env.example` lists every setting.

`AUTH_MODE=dev` lets anyone sign in as anyone and does not start with `NODE_ENV=production`.

## Deploy

1. Replace the `example.com` values in `deploy/k8s/kustomization.yaml` and `deploy/k8s/ingress.yaml`.
2. Create the secret the API reads its database address, encryption key and Redis address from. Keep a copy of the key somewhere safe: without it, stored secret variables cannot be recovered.

   ```sh
   kubectl -n apiforge create secret generic core-api \
     --from-literal=DATABASE_URL='mysql://user:password@host:3306/apiforge' \
     --from-literal=ENCRYPTION_KEY="$(openssl rand -base64 32)" \
     --from-literal=REDIS_URL='rediss://user:password@host:6380'
   ```

   To send email, add `SMTP_URL` here too, and `MAIL_FROM` in `kustomization.yaml`.

3. Run `kubectl apply -k deploy/k8s`. Each API pod applies pending migrations before it starts.
