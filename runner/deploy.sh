#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

PROJECT=your-project-id
REGION=us-central1
SERVICE=runner
REPO=runner
TAG=$(git rev-parse --short HEAD)$(git diff --quiet -- runner || echo "-dirty$(date +%s)")
IMAGE="$REGION-docker.pkg.dev/$PROJECT/$REPO/runner:$TAG"
FUNCTIONS_SA=YOUR_PROJECT_NUMBER-compute@developer.gserviceaccount.com
RUNNER_SA="runner-agent@$PROJECT.iam.gserviceaccount.com"

# One-time setup (accounts and permissions), only with RUNNER_SETUP=1: an ordinary deploy changes no IAM (AGENTS.md rule 5).
if [ "${RUNNER_SETUP:-0}" = 1 ]; then
# One-time setup, idempotent: the registry repo, the service account, its two secrets.
gcloud artifacts repositories describe "$REPO" --project "$PROJECT" --location "$REGION" >/dev/null 2>&1 ||
  gcloud artifacts repositories create "$REPO" --project "$PROJECT" --location "$REGION" \
    --repository-format docker --description "bloomwinnow runner images"
gcloud iam service-accounts describe "$RUNNER_SA" --project "$PROJECT" >/dev/null 2>&1 ||
  gcloud iam service-accounts create runner-agent --project "$PROJECT" \
    --display-name "bloomwinnow runner (agent CLIs; reads two secrets only)"
for SECRET in RUNNER_API_KEY OPENROUTER_KEY ZAI_API_KEY; do
  gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT" \
    --member "serviceAccount:$RUNNER_SA" --role roles/secretmanager.secretAccessor --quiet >/dev/null
done
fi

# Free fallbacks, best first, and the extra hosts' sources for them (runner/fallbacks.mjs
# from system/catalog; proxy.mjs moves a call to them on a 429, a 5xx, a missing model,
# no response, or reasoning with no answer). Extra hosts: RUNNER_HOSTS, default z.ai only
# (kilo.ai and AI Studio may train on prompts; Groq's 8k TPM and Cloudflare's shared daily
# Neurons do not fit agent runs: docs/run-contract.md §11.4).
RUNNER_HOSTS=${RUNNER_HOSTS:-z.ai}
export RUNNER_HOSTS
FB_JSON=$(node runner/fallbacks.mjs)
FALLBACKS=$(printf '%s' "$FB_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).fallbacks.join(",")))')
SOURCES=$(printf '%s' "$FB_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(JSON.parse(s).sources)))')
echo "fallbacks: $FALLBACKS"
echo "sources: $SOURCES"

# The provider registry the proxy forwards user-key runs with (§12.2), from the Functions source.
npm run --silent runner:providers

gcloud builds submit runner --project "$PROJECT" --region "$REGION" --tag "$IMAGE"

gcloud run deploy "$SERVICE" \
  --project "$PROJECT" --region "$REGION" \
  --image "$IMAGE" \
  --platform managed \
  --no-allow-unauthenticated \
  --service-account "$RUNNER_SA" \
  --port 8080 \
  --cpu 2 --memory 4Gi --cpu-boost \
  --concurrency 8 --min-instances 0 --max-instances 2 \
  --timeout 600 \
  --execution-environment gen2 \
  --set-env-vars "^@^RUNNER_RUN_SECONDS=230@RUNNER_UIDS=2001-2008@RUNNER_FALLBACKS=$FALLBACKS@RUNNER_SOURCES=$SOURCES@RUNNER_HOSTS=$RUNNER_HOSTS@RUNNER_USER_KEYS=1" \
  --set-secrets "RUNNER_API_KEY=RUNNER_API_KEY:latest,OPENROUTER_KEY=OPENROUTER_KEY:latest,ZAI_API_KEY=ZAI_API_KEY:latest"

if [ "${RUNNER_SETUP:-0}" = 1 ]; then
# Only the Functions runtime may call it.
gcloud run services add-iam-policy-binding "$SERVICE" \
  --project "$PROJECT" --region "$REGION" \
  --member "serviceAccount:$FUNCTIONS_SA" --role roles/run.invoker --quiet >/dev/null
fi

gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
