#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

PROJECT=your-project-id
REGION=us-central1
SERVICE=hermes
DIGEST=sha256:0dd31821db01611eaeedc44743260336c2d72bff47b9117b06313b29ca85ad76
IMAGE="$REGION-docker.pkg.dev/$PROJECT/dockerhub/nousresearch/hermes-agent@$DIGEST"
# The Functions runtime: the only caller allowed to invoke the service.
RUNTIME_SA=YOUR_PROJECT_NUMBER-compute@developer.gserviceaccount.com
# What the service runs as. The agent has a terminal and can read the metadata server's
# token, so this account may only read Hermes's own three secrets (which the agent already
# has in its env). Never the default compute account: that one is a project editor.
HERMES_SA="hermes-agent@$PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$HERMES_SA" --project "$PROJECT" >/dev/null 2>&1 ||
  gcloud iam service-accounts create hermes-agent --project "$PROJECT" \
    --display-name "Hermes Agent (Cloud Run, least privilege)" >/dev/null
for SECRET in HERMES_API_KEY OPENROUTER_KEY BRAVE_SEARCH_API_KEY; do
  gcloud secrets add-iam-policy-binding "$SECRET" --project "$PROJECT" \
    --member "serviceAccount:$HERMES_SA" --role roles/secretmanager.secretAccessor --quiet >/dev/null
done

# Env vars with newlines need the YAML file form; the shell inside the container writes
# the config and then replaces itself with the gateway (unsupervised: Cloud Run restarts
# the container if the gateway dies).
ENVFILE=$(mktemp)
trap 'rm -f "$ENVFILE"' EXIT
{
  echo "API_SERVER_ENABLED: 'true'"
  echo "API_SERVER_HOST: '0.0.0.0'"
  echo "API_SERVER_PORT: '8642'"
  echo "HERMES_GATEWAY_NO_SUPERVISE: '1'"
  echo "HERMES_CONFIG_YAML: |"
  sed 's/^/  /' hermes/config.yaml
  echo "HERMES_SOUL_MD: |"
  sed 's/^/  /' hermes/SOUL.md
} > "$ENVFILE"

gcloud run deploy "$SERVICE" \
  --project "$PROJECT" --region "$REGION" \
  --image "$IMAGE" \
  --platform managed \
  --no-allow-unauthenticated \
  --service-account "$HERMES_SA" \
  --port 8642 \
  --cpu 2 --memory 4Gi --cpu-boost \
  --concurrency 40 --min-instances 0 --max-instances 1 \
  --timeout 600 \
  --execution-environment gen2 \
  --command /opt/hermes/docker/entrypoint-dispatch.sh \
  --args 'sh,-c,printf "%s\n" "$HERMES_CONFIG_YAML" > /opt/data/config.yaml && printf "%s\n" "$HERMES_SOUL_MD" > /opt/data/SOUL.md && exec hermes gateway run --no-supervise' \
  --env-vars-file "$ENVFILE" \
  --set-secrets "API_SERVER_KEY=HERMES_API_KEY:latest,OPENROUTER_API_KEY=OPENROUTER_KEY:latest,BRAVE_SEARCH_API_KEY=BRAVE_SEARCH_API_KEY:latest"

# Only the Functions runtime may call it.
gcloud run services add-iam-policy-binding "$SERVICE" \
  --project "$PROJECT" --region "$REGION" \
  --member "serviceAccount:$RUNTIME_SA" --role roles/run.invoker --quiet >/dev/null

gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
