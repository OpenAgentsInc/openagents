#!/usr/bin/env bash
# Deploys the stateless zero-DB, zero-KV, zero-payload-log E2EE push notification relay
# (`oa-notify-relay` + `oa-notify-relay-staging`) to GCP Cloud Run (`openagentsgemini` / `us-central1`)
# and wires Serverless NEGs + `notify.openagents.com` / `notify-staging.openagents.com` host rules.
set -euo pipefail

if [[ -z "${CLOUDSDK_CONFIG:-}" && -d "${HOME:-}/work/.secrets/gcloud-sa-config" ]]; then
  export CLOUDSDK_CONFIG="${HOME}/work/.secrets/gcloud-sa-config"
fi

PROJECT="${OA_GCP_PROJECT:-openagentsgemini}"
REGION="${OA_GCP_REGION:-us-central1}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/oa-notify-relay-build.XXXXXX")"
chmod 0700 "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT

cat > "$WORK_DIR/entry.ts" <<EOF
import http from "node:http"
import { createStatelessNotifyRelayFromEnv } from "${REPO_ROOT}/packages/shared/src/node/notify-relay-node.ts"

const MAX_BODY_BYTES = 64 * 1024
const port = Number.parseInt(process.env["PORT"] ?? "8080", 10)
const relay = createStatelessNotifyRelayFromEnv(process.env)

const server = http.createServer((req, res) => {
  void (async () => {
    const method = req.method ?? "GET"
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v)
      else if (Array.isArray(v)) headers.set(k, v.join(", "))
    }

    let bodyBytes: Uint8Array | undefined
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const chunks: Array<Buffer> = []
      let total = 0
      for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer)
        total += buf.byteLength
        if (total > MAX_BODY_BYTES) {
          res.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" })
          res.end(JSON.stringify({ error: "Payload too large" }))
          return
        }
        chunks.push(buf)
      }
      if (total > 0) {
        bodyBytes = Buffer.concat(chunks)
      }
    }

    try {
      const webReq = new Request(\`http://127.0.0.1:\${port}\${req.url ?? "/"}\`, {
        method,
        headers,
        ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {})
      })
      const webRes = await relay.handle(webReq)
      const outHeaders: Record<string, string> = {}
      webRes.headers.forEach((v, k) => {
        outHeaders[k] = v
      })
      res.writeHead(webRes.status, outHeaders)
      const ab = await webRes.arrayBuffer()
      res.end(Buffer.from(ab))
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" })
      }
      res.end(JSON.stringify({ error: "Internal relay error" }))
    }
  })()
})

const shutdown = (): void => {
  server.close(() => {
    void relay.close().finally(() => process.exit(0))
  })
}
process.once("SIGTERM", shutdown)
process.once("SIGINT", shutdown)

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(\`oa-notify-relay listening on :\${port} (storage=none, payloadLogs=0)\\n\`)
})
EOF

echo "==> [1/4] Bundling self-contained zero-DB notify relay (serve.mjs)..."
bun build --target=node --outfile="$WORK_DIR/serve.mjs" "$WORK_DIR/entry.ts"

cat > "$WORK_DIR/Dockerfile" <<'EOF'
FROM node:24-slim
WORKDIR /app
COPY serve.mjs /app/serve.mjs
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "/app/serve.mjs"]
EOF

cat > "$WORK_DIR/.gcloudignore" <<'EOF'
entry.ts
EOF

RUNTIME_SA="oa-notify-relay@${PROJECT}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "$RUNTIME_SA" --project="$PROJECT" >/dev/null 2>&1; then
  gcloud iam service-accounts create oa-notify-relay \
    --display-name="Stateless E2EE Push Relay (Zero DB)" \
    --project="$PROJECT" >/dev/null || RUNTIME_SA="157437760789-compute@developer.gserviceaccount.com"
fi

for sec in oa-notify-seal-key oa-notify-seal-key-previous oa-notify-staging-seal-key oa-notify-staging-seal-key-previous; do
  for attempt in 1 2 3 4 5; do
    if gcloud secrets add-iam-policy-binding "$sec" \
      --member="serviceAccount:${RUNTIME_SA}" \
      --role="roles/secretmanager.secretAccessor" \
      --project="$PROJECT" >/dev/null 2>&1; then
      break
    fi
    if [[ "$attempt" == "5" ]]; then
      echo "Failed to bind Secret Manager IAM on $sec for $RUNTIME_SA" >&2
      exit 1
    fi
    sleep 2
  done
done

AR_IMAGE="us-central1-docker.pkg.dev/${PROJECT}/cloud-run-source-deploy/oa-notify-relay:$(date -u +%Y%m%dT%H%M%SZ)"
BUILD_SA="projects/${PROJECT}/serviceAccounts/oa-mvp-automation@${PROJECT}.iam.gserviceaccount.com"
cat > "$WORK_DIR/cloudbuild.yaml" <<YAML
steps:
- name: gcr.io/cloud-builders/docker
  args: [build, -t, "${AR_IMAGE}", .]
images: ["${AR_IMAGE}"]
options:
  logging: CLOUD_LOGGING_ONLY
timeout: 600s
YAML

echo "==> [2/4] Building container image $AR_IMAGE via Cloud Build..."
gcloud builds submit "$WORK_DIR" \
  --config="$WORK_DIR/cloudbuild.yaml" \
  --service-account="$BUILD_SA" \
  --default-buckets-behavior=REGIONAL_USER_OWNED_BUCKET \
  --project="$PROJECT" \
  --region="$REGION" \
  --quiet

echo "==> [3/4] Deploying Cloud Run services oa-notify-relay & oa-notify-relay-staging..."
gcloud run deploy oa-notify-relay \
  --image="$AR_IMAGE" \
  --project="$PROJECT" \
  --region="$REGION" \
  --platform=managed \
  --service-account="$RUNTIME_SA" \
  --allow-unauthenticated \
  --port=8080 \
  --cpu=1 \
  --memory=256Mi \
  --min-instances=0 \
  --max-instances=10 \
  --concurrency=80 \
  --timeout=30s \
  --set-secrets="SEAL_KEY=oa-notify-seal-key:latest,SEAL_KEY_PREVIOUS=oa-notify-seal-key-previous:latest" \
  --quiet

gcloud run deploy oa-notify-relay-staging \
  --image="$AR_IMAGE" \
  --project="$PROJECT" \
  --region="$REGION" \
  --platform=managed \
  --service-account="$RUNTIME_SA" \
  --allow-unauthenticated \
  --port=8080 \
  --cpu=1 \
  --memory=256Mi \
  --min-instances=0 \
  --max-instances=5 \
  --concurrency=80 \
  --timeout=30s \
  --set-secrets="SEAL_KEY=oa-notify-staging-seal-key:latest,SEAL_KEY_PREVIOUS=oa-notify-staging-seal-key-previous:latest" \
  --quiet

echo "==> [4/4] Ensuring Serverless NEGs, BackendServices & oa-web-prod-url-map host rules..."
for item in "oa-notify-relay:oa-notify-relay-neg:oa-notify-relay-backend:notify.openagents.com:notify-relay" \
            "oa-notify-relay-staging:oa-notify-relay-staging-neg:oa-notify-relay-staging-backend:notify-staging.openagents.com:notify-relay-staging"; do
  IFS=":" read -r svc neg backend host matcher <<< "$item"
  if ! gcloud compute network-endpoint-groups describe "$neg" --region="$REGION" --project="$PROJECT" >/dev/null 2>&1; then
    gcloud compute network-endpoint-groups create "$neg" \
      --region="$REGION" \
      --network-endpoint-type=serverless \
      --cloud-run-service="$svc" \
      --project="$PROJECT" >/dev/null
  fi
  if ! gcloud compute backend-services describe "$backend" --global --project="$PROJECT" >/dev/null 2>&1; then
    gcloud compute backend-services create "$backend" \
      --global \
      --load-balancing-scheme=EXTERNAL_MANAGED \
      --project="$PROJECT" >/dev/null
    gcloud compute backend-services add-backend "$backend" \
      --global \
      --network-endpoint-group="$neg" \
      --network-endpoint-group-region="$REGION" \
      --project="$PROJECT" >/dev/null
  fi
done

# Idempotently add notify.openagents.com & notify-staging.openagents.com host rules to oa-web-prod-url-map
EXISTING_HOSTS="$(gcloud compute url-maps describe oa-web-prod-url-map --global --project="$PROJECT" --format='value(hostRules.hosts)' 2>/dev/null || true)"
if [[ "$EXISTING_HOSTS" != *"notify.openagents.com"* ]]; then
  gcloud compute url-maps add-path-matcher oa-web-prod-url-map \
    --global \
    --path-matcher-name=notify-relay \
    --default-service=oa-notify-relay-backend \
    --new-hosts=notify.openagents.com \
    --project="$PROJECT" \
    --quiet
fi
if [[ "$EXISTING_HOSTS" != *"notify-staging.openagents.com"* ]]; then
  gcloud compute url-maps add-path-matcher oa-web-prod-url-map \
    --global \
    --path-matcher-name=notify-relay-staging \
    --default-service=oa-notify-relay-staging-backend \
    --new-hosts=notify-staging.openagents.com \
    --project="$PROJECT" \
    --quiet
fi

echo "Deployed oa-notify-relay & oa-notify-relay-staging cleanly."
