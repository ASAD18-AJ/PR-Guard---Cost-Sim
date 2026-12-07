# PR-Guard & Cost-Sim

PR-Guard is a GitHub App that reviews pull requests for SQL performance regressions, API and schema compatibility, hardcoded credentials, and projected OpenAI, Anthropic, and Amazon Bedrock inference costs. It publishes one updatable Markdown comment per PR and records each analyzed revision in a React dashboard. Repositories can opt into a GitHub risk gate through the deployment configuration.

## Start the stack

Install Docker with Compose v2, open the repository root, and create your environment file.

```bash
cp .env.example .env
docker compose up --build
```

```powershell
Copy-Item .env.example .env
docker compose up --build
```

Open [the dashboard](http://localhost:3000) or [the product and sign-in page](http://localhost:3000/welcome). Without credentials the dashboard opens a sample workspace. Its data and example test stream run in the browser. The `migrate` container applies the Alembic revision before either application process starts. PostgreSQL 16 and Redis use named volumes. Only the frontend gateway publishes a host port.

## Connect a GitHub App

1. Register a GitHub App. Use the same App ID, slug, client ID, client secret, webhook secret, and RSA private key in `.env`. A PEM can be supplied as a single-line value with literal `\n` sequences in `GITHUB_PRIVATE_KEY`, or as a read-only file mounted into the `migrate`, `backend`, and `worker` services via `GITHUB_PRIVATE_KEY_FILE`.
2. Set `APP_ORIGIN` to your public HTTPS origin and `GITHUB_CALLBACK_URL` to that origin plus `/api/v1/auth/github/callback`. Register that callback on the GitHub App. Set its optional **Setup URL** to the same origin plus `/api/v1/auth/github/setup`. Keep **Request user authorization (OAuth) during installation** disabled so the setup redirect can start the signed OAuth flow. The webhook URL is your public origin plus `/api/v1/webhooks/github`. For local integration, route a public HTTPS tunnel to port 3000 and configure the App and environment with that exact origin.
3. Grant repository permissions **Metadata: read**, **Contents: read**, and **Pull requests: read and write**. Subscribe to **Pull request** events. GitHub sends installation lifecycle and repository-selection webhook events for the App automatically. Set the same webhook secret in GitHub and the service environment.
4. Recreate the containers after updating `.env`. Open `/welcome`, install the App on selected repositories, and sign in with GitHub. The app imports personal repositories and organization repositories that the signed-in user can administer. Each repository has one dashboard owner. The worker processes tracked repositories with monitoring enabled. To import newly selected organization repositories or refresh GitHub permissions, sign in again.
5. Open, synchronize, or reopen a pull request. The worker fetches the diff and posts its report on the PR. Revisions appear in the repository history.

[Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) · [GitHub App OAuth and PKCE](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) · [Installation authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation) · [Webhook events](https://docs.github.com/en/webhooks/webhook-events-and-payloads)

### Optional risk gate

Grant the App **Commit statuses: read and write**, reapprove permissions on existing installations, and set `GITHUB_RISK_GATE_ENABLED=true`. Configure your GitHub branch ruleset or branch protection to require the status context `PR Guard / Risk review` from this App. A completed analysis publishes a failing status for scores of 70 or greater. GitHub enforces the merge policy when the branch requires that status. The dashboard counts unique PRs whose latest completed revision published a risk-gate failure.

### Optional AI synthesis and generated tests

Set `OPENAI_API_KEY` and optionally change `OPENAI_MODEL` to a model that supports both Pydantic structured outputs and streaming chat completions. The default is `gpt-4o-mini`. The worker sends a bounded subset of flagged hunks and findings to OpenAI. Detected credentials are redacted in stored diffs, and hunks flagged for secrets are omitted from synthesis. Static review continues if the key is absent or synthesis fails. Test generation requires OpenAI and eligible findings. The dashboard streams Pytest or Jest source that can be copied for review and execution in the target repository. Generated imports and assumptions depend on the available hunk context. The service treats repository source as data and never executes it or the generated output.

[OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=chat)

## Analysis and metrics

- **SQL performance.** Python AST checks look for ORM and database calls in loops and comprehensions and unbounded queries in recognized route handlers. Diff rules catch unbounded `SELECT *` statements.
- **API and schema compatibility.** Checks cover recognized FastAPI and Express route removals or changes, added required Pydantic, Zod and OpenAPI fields, and destructive SQL migration statements. Dynamic registrations, runtime behavior, and provider-specific billing remain outside the static model's coverage.
- **Risk.** Severity and finding count establish a deterministic 0–100 score. Structured synthesis can raise that score and refine findings. High risk begins at 70.
- **Projected cost.** The simulator compares recognized added and removed calls. It estimates literal prompt tokens at approximately four characters per token and uses 300 input and 256 output tokens when the corresponding size is unavailable. Each call is assumed to run once per request per matching call site. It computes a 30-day delta at the repository's estimated daily traffic. Set `MODEL_PRICING` to a JSON object of USD per million input and output tokens keyed by `provider:model` or `provider:*`. Update the rates for your provider, region, and contract. These projections exclude caches, tiers, retries, auxiliary services, and actual usage.
- **Dashboard.** Scan counts and cost totals use the latest completed revision of each PR. Estimated monthly cost saved sums projected reductions. Charts show daily average risk or summed monthly deltas for analyzed PRs on each UTC day. Repository traffic changes apply to future analyses.

[OpenAI model rates](https://developers.openai.com/api/docs/models/compare?model=gpt-4o-mini) · [Anthropic rates](https://platform.claude.com/docs/en/about-claude/pricing) · [Bedrock rates](https://aws.amazon.com/bedrock/pricing/)

## API

The browser uses a same-origin HttpOnly JWT session. Mutating requests using the session cookie require the configured origin. Repository APIs scope queries to the authenticated owner. OpenAPI JSON is available at `/openapi.json`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/v1/auth/config` | Public GitHub and AI feature availability |
| GET | `/api/v1/auth/github/login` | Start GitHub OAuth with state and PKCE |
| GET | `/api/v1/auth/github/callback` | Exchange OAuth code and issue the session |
| GET / POST | `/api/v1/auth/me` / `/api/v1/auth/logout` | Read or revoke the active session |
| POST | `/api/v1/webhooks/github` | Verify the raw body signature and enqueue a delivery |
| GET | `/api/v1/repos` | List connected repositories and workspace metrics |
| GET | `/api/v1/repos/activity` | Read recent revisions across owned repositories |
| PATCH | `/api/v1/repos/{id}/settings` | Set `is_active` or `daily_request_estimate` |
| GET | `/api/v1/repos/{id}/analyses` | Filtered and paginated history, metrics, and trend |
| GET | `/api/v1/analyses/{id}` | Findings, severity, and redacted flagged diffs |
| POST | `/api/v1/analyses/{id}/generate-tests` | Stream `ready`, `token`, `done`, and `error` events using `{"language":"pytest"}` or `{"language":"jest"}` |
| GET | `/healthz` | PostgreSQL and Redis readiness |

History accepts `page`, `page_size`, `status`, `high_risk`, `search`, and `days`.

## Development and operations

```text
.
├── .github/workflows/ci.yml
├── .env.example
├── docker-compose.yml
├── backend/
│   ├── alembic/versions/
│   ├── app/{api/v1,core,models,schemas,services,workers}/
│   └── tests/
└── frontend/
    ├── src/
    ├── nginx.conf
    └── package-lock.json
```

Use Python 3.12 and Node 20.19+ or 22 locally. For local processes, set `DATABASE_URL` and `REDIS_URL` to reachable addresses. The Compose hostnames only resolve inside Compose. Vite proxies API traffic to `http://localhost:8000`; set `PR_GUARD_API_PROXY` to use a different origin.

```bash
cd backend
python -m pip install -r requirements-dev.txt
alembic upgrade head
python -m pytest -q
uvicorn app.main:app --reload
# In another terminal, from backend/
arq app.workers.jobs.WorkerSettings
```

```bash
cd frontend
npm ci
npm run dev
npm run build
```

Set `TEST_DATABASE_URL` to a migrated test database to include PostgreSQL-backed worker, dashboard and access-control tests. CI runs the integration tests on PostgreSQL 16, checks Alembic and the production frontend build, then smoke-tests Compose. A test run without `TEST_DATABASE_URL` still covers webhook signature validation, scanners, cost calculation, and mock GitHub posting.

The webhook receiver validates the exact body before processing it and acknowledges a delivery after Redis accepts it. The worker serializes analyses for the same PR, stores a unique result per head SHA, and updates its existing bot comment on redelivery. Worker logs identify failing repository and PR IDs. If enqueueing fails, GitHub receives a 503. After recovering the queue or App permissions, use the GitHub App's webhook delivery log to redeliver failed events. A superseded revision is retained as failed when the worker cannot analyze the original head.

For deployment, use `APP_ENV=production` with a unique JWT secret, valid GitHub credentials, and an HTTPS origin. Terminate TLS in front of the frontend gateway and keep PostgreSQL and Redis on private networks. Provision persistent storage and backups for PostgreSQL and Redis. Use `docker compose logs backend worker` for processing and readiness errors.
