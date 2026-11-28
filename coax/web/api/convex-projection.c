// Best-effort post-commit projections from oa-api (Cloud SQL oa_analytics) into self-hosted Convex
// accountBalances and referralStats (OpenAgentsInc/openagents.com#7, Phase 5A).
// Postgres remains the sole financial/referral system of record; Convex receives read-only reactive
// snapshots guarded by monotonic updatedMs so Web, iOS, and Desktop HUDs update in <1s.
#include "api.h"
#include "http_client.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static bool convex_projection_config(const char **url_out, const char **secret_out) {
  const char *url = getenv("OA_CONVEX_HTTP_URL");
  const char *secret = getenv("OA_CONVEX_INTERNAL_SECRET");
  if (!url || !*url || !secret || !*secret) return false;
  *url_out = url;
  *secret_out = secret;
  return true;
}

static bool convex_resolve_account(PGconn *db, const char *account_or_key, char out[65]) {
  out[0] = 0;
  if (!db || !account_or_key || !*account_or_key) return false;
  if (!strncmp(account_or_key, "acct_", 5)) {
    snprintf(out, 65, "%s", account_or_key);
    return true;
  }
  const char *v[1] = {account_or_key};
  PGresult *r = PQexecParams(
      db,
      "SELECT account FROM auth.nostr_keys WHERE pubkey = $1 ORDER BY created_at ASC LIMIT 1",
      1, NULL, v, NULL, NULL, 0);
  bool found = false;
  if (r && PQresultStatus(r) == PGRES_TUPLES_OK && PQntuples(r) == 1 && *PQgetvalue(r, 0, 0)) {
    snprintf(out, 65, "%s", PQgetvalue(r, 0, 0));
    found = true;
  }
  if (r) PQclear(r);
  if (!found) {
    snprintf(out, 65, "%s", account_or_key);
  }
  return out[0] != 0;
}

static void convex_post_projection(const char *base_url, const char *secret,
                                   const char *path, const char *json_body) {
  if (!base_url || !secret || !path || !json_body || !*json_body) return;
  size_t blen = strlen(base_url);
  while (blen > 0 && base_url[blen - 1] == '/') blen--;
  char url[512];
  if (blen + strlen(path) + 1 >= sizeof url) return;
  snprintf(url, sizeof url, "%.*s%s", (int)blen, base_url, path);

  char secret_hdr[320];
  snprintf(secret_hdr, sizeof secret_hdr, "x-oa-convex-secret: %s", secret);
  const char *headers[] = {
      "Content-Type: application/json",
      "Accept: application/json",
      secret_hdr,
      NULL,
  };

  http_client_req req;
  memset(&req, 0, sizeof req);
  req.method = "POST";
  req.url = url;
  req.body = json_body;
  req.body_len = strlen(json_body);
  req.headers = headers;
  req.connect_timeout_ms = 500;
  req.total_timeout_ms = 1500;
  req.max_response_bytes = 4096;
  req.allow_http_local = true;

  http_client_res res;
  http_client_send(&req, &res);
  if (res.status < 200 || res.status >= 300) {
    api_log("convex-projection: POST %s status=%ld", path, res.status);
  }
  http_client_res_free(&res);
}

void convex_projection_push_balance(PGconn *db, const char *account_or_key) {
  const char *base_url = NULL, *secret = NULL;
  if (!db || !account_or_key || !*account_or_key) return;
  if (!convex_projection_config(&base_url, &secret)) return;

  char acct[65];
  if (!convex_resolve_account(db, account_or_key, acct)) return;

  const char *v[2] = {acct, account_or_key};
  PGresult *r = PQexecParams(
      db,
      "SELECT row_to_json(t)::text FROM ("
      "  SELECT"
      "    $1::text AS \"accountId\","
      "    greatest(coalesce(("
      "      SELECT sum(c.msat) FROM inference.credit c"
      "      LEFT JOIN auth.nostr_keys k ON k.pubkey = c.pubkey"
      "      WHERE c.pubkey = $1 OR c.pubkey = $2 OR k.account = $1"
      "    ), 0), 0)::bigint AS \"paidMsat\","
      "    greatest(coalesce(("
      "      SELECT sum(pc.remaining_micros) FROM inference.promo_credit pc"
      "      WHERE pc.account_id = $1 AND pc.remaining_micros > 0"
      "        AND (pc.expires_at IS NULL OR pc.expires_at > now())"
      "    ), 0), 0)::bigint AS \"promoMicros\","
      "    ("
      "      SELECT CASE WHEN min(pc.expires_at) IS NOT NULL"
      "        THEN floor(extract(epoch FROM min(pc.expires_at)) * 1000)::bigint ELSE NULL END"
      "      FROM inference.promo_credit pc"
      "      WHERE pc.account_id = $1 AND pc.remaining_micros > 0"
      "        AND (pc.expires_at IS NULL OR pc.expires_at > now())"
      "    ) AS \"promoNearestExpiryMs\","
      "    floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS \"updatedMs\""
      ") t",
      2, NULL, v, NULL, NULL, 0);
  if (r && PQresultStatus(r) == PGRES_TUPLES_OK && PQntuples(r) == 1) {
    const char *body = PQgetvalue(r, 0, 0);
    if (body && *body) {
      convex_post_projection(base_url, secret, "/internal/projections/account-balance", body);
    }
  }
  if (r) PQclear(r);
}

void convex_projection_push_referral(PGconn *db, const char *account_or_key) {
  const char *base_url = NULL, *secret = NULL;
  if (!db || !account_or_key || !*account_or_key) return;
  if (!convex_projection_config(&base_url, &secret)) return;

  char acct[65];
  if (!convex_resolve_account(db, account_or_key, acct)) return;

  const char *v[1] = {acct};
  PGresult *r = PQexecParams(
      db,
      "SELECT row_to_json(t)::text FROM ("
      "  SELECT"
      "    c.owner_account_id AS \"accountId\","
      "    coalesce(nullif(trim(c.code_text), ''), nullif(trim(c.code_hint), ''), c.id::text) AS \"code\","
      "    CASE WHEN c.vanity_enabled AND nullif(trim(coalesce(c.vanity_handle, '')), '') IS NOT NULL"
      "      THEN trim(c.vanity_handle) ELSE NULL END AS \"vanityHandle\","
      "    coalesce((SELECT count(*) FROM referral.attributions a"
      "      WHERE a.inviter_account_id = $1 AND a.activated_at IS NULL), 0)::bigint AS \"pendingCount\","
      "    coalesce((SELECT count(*) FROM referral.attributions a"
      "      WHERE a.inviter_account_id = $1 AND a.activated_at IS NOT NULL), 0)::bigint AS \"activatedCount\","
      "    coalesce((SELECT sum(g.amount_micros) FROM referral.grants g"
      "      WHERE g.account_id = $1 AND g.status = 'granted' AND g.kind <> 'kickback'), 0)::bigint AS \"earnedMicros\","
      "    coalesce((SELECT sum(g.amount_micros) FROM referral.grants g"
      "      WHERE g.account_id = $1 AND g.status = 'granted' AND g.kind = 'kickback'), 0)::bigint AS \"kickbackMicros\","
      "    floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS \"updatedMs\""
      "  FROM referral.codes c"
      "  WHERE c.owner_account_id = $1 AND c.kind = 'personal' AND c.revoked_at IS NULL"
      "  ORDER BY c.created_at DESC, c.id DESC LIMIT 1"
      ") t",
      1, NULL, v, NULL, NULL, 0);
  if (r && PQresultStatus(r) == PGRES_TUPLES_OK && PQntuples(r) == 1) {
    const char *body = PQgetvalue(r, 0, 0);
    if (body && *body) {
      convex_post_projection(base_url, secret, "/internal/projections/referral-stats", body);
    }
  }
  if (r) PQclear(r);
}
