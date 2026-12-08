# Amplify Hosting setup (checklist)

Repo: https://github.com/apostergiakis/map-guesser  
Region: **us-east-1** only.

## Code modes

| Command | Backend |
| --- | --- |
| `npm run dev` | Express + Socket.io (local) |
| `npm run dev:amplify` / Hosting | AppSync + Lambdas (`VITE_BACKEND=amplify`) |

## A. Local sandbox (optional before Console)

**Prerequisite:** CDK bootstrap in `us-east-1` must exist. `your Amplify IAM user` may be denied CloudFormation create — if `npx ampx sandbox` says the region is not bootstrapped, an admin must run:

```bash
AWS_PROFILE=<admin> AWS_REGION=us-east-1 npx cdk bootstrap aws://ACCOUNT/us-east-1
```

Then:

```bash
export AWS_PROFILE=<your-amplify-profile>
export AWS_REGION=us-east-1
# Mapillary token from https://www.mapillary.com/dashboard/developers
source .env   # or export MAPILLARY_ACCESS_TOKEN=...

npm run amplify:sandbox
echo -n "$MAPILLARY_ACCESS_TOKEN" | npx ampx sandbox secret set MAPILLARY_ACCESS_TOKEN
cp amplify_outputs.json apps/web/public/amplify_outputs.json
npm run dev:amplify
```

Open http://localhost:5173 → Play solo.

## B. Amplify Console (GitHub)

1. Amplify Console → **N. Virginia (us-east-1)** → Create app → Host web app → GitHub.
2. Select `apostergiakis/map-guesser`, branch `main`.
3. App root = **repository root** (must see `amplify.yml`).
4. Service role: same AWS account as your Amplify IAM user; must allow Gen 2 (CFN, Lambda, AppSync, DynamoDB, IAM).
5. Deploy.
6. **Secrets:** add `MAPILLARY_ACCESS_TOKEN` (exact name) → redeploy if needed.
7. Open the Hosting URL → create room / join / start / street view.

### SPA deep links

Hosting must rewrite client routes to `index.html` with a **200** rule (not only `404-200`), or share links like `/r/CODE` and `/pool-health` break on refresh. Recommended rule:

```text
Source: </^[^.]+$|\.(?!(css|gif|ico|jpg|jpeg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>
Target: /index.html
Type: 200 (Rewrite)
```

## C. After code changes

```bash
git push origin main
```

Amplify rebuilds from `main`. Tags: `cbqr-playground=true`, `Project=map-guesser`.
