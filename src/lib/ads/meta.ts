import { createHmac } from "node:crypto";
import { ApiError } from "@/lib/api/response";
import type { MetaAdAccount, MetaCampaignPage } from "./types";

const version = "v26.0";
const graph = `https://graph.facebook.com/${version}/`;
export const META_ADS_OAUTH = "meta_ads";
export const META_ADS_CALLBACK = "/api/v1/ads/meta/callback";

type Insight = { spend?: string; impressions?: string; clicks?: string; cpc?: string };
type GraphPage<T> = { data: T[]; paging?: { next?: string; cursors?: { after?: string } } };

function applicationCredentials() {
  const id = process.env.META_APP_ID;
  const secret = process.env.META_APP_SECRET;
  return id && secret ? { id, secret } : null;
}

export function metaAdsConfigured() {
  return Boolean(applicationCredentials());
}

export function metaAdsManagementEnabled() {
  return process.env.META_ADS_ENABLE_MANAGEMENT === "true";
}

export function metaAdsAuthorizationUrl(redirectUri: string, state: string) {
  const credentials = applicationCredentials();
  if (!credentials) throw new ApiError(422, "NOT_SUPPORTED", "Configure the Meta app credentials first.");
  const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
  url.search = new URLSearchParams({
    client_id: credentials.id,
    redirect_uri: redirectUri,
    state,
    response_type: "code",
    scope: metaAdsManagementEnabled() ? "ads_read,ads_management" : "ads_read",
    auth_type: "rerequest",
  }).toString();
  return url.href;
}

async function graphRequest<T>(
  path: string, params: Record<string, string>, token?: string, method: "GET" | "POST" = "GET"
): Promise<T> {
  const url = new URL(path, graph);
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
    const credentials = applicationCredentials();
    if (credentials) params = {
      ...params,
      appsecret_proof: createHmac("sha256", credentials.secret).update(token).digest("hex"),
    };
  }
  const parameters = new URLSearchParams(params);
  if (method === "GET") url.search = parameters.toString();

  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      method,
      body: method === "POST" ? parameters : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(502, "INTERNAL_ERROR", "Meta could not be reached. Try again.");
  }
  const payload = await response.json().catch(() => null);
  if (payload?.error?.code === 190) {
    throw new ApiError(401, "UNAUTHORIZED", "Meta authorization expired or was revoked. Reconnect Meta Ads.");
  }
  if (response.status === 429 || [4, 17, 32, 613].includes(payload?.error?.code)) {
    throw new ApiError(429, "RATE_LIMITED", "Meta is limiting requests. Try again later.");
  }
  if (response.status === 403 || [10, 200].includes(payload?.error?.code)) {
    throw new ApiError(403, "FORBIDDEN", "Meta denied access. Check the app’s approved advertising scopes and ad account permissions.");
  }
  if (!response.ok || !payload || payload.error) {
    throw new ApiError(502, "INTERNAL_ERROR", "Meta rejected the request. Check the Meta app configuration and account access.");
  }
  return payload as T;
}

function nextCursor<T>(page: GraphPage<T>) {
  return page.paging?.next ? page.paging.cursors?.after ?? null : null;
}

export async function exchangeMetaAdsCode(code: string, redirectUri: string) {
  const credentials = applicationCredentials();
  if (!credentials) throw new ApiError(422, "NOT_SUPPORTED", "Configure the Meta app credentials first.");
  const client = { client_id: credentials.id, client_secret: credentials.secret };
  const shortLived = await graphRequest<{ access_token?: string }>("oauth/access_token", {
    ...client, code, redirect_uri: redirectUri,
  });
  if (!shortLived.access_token) throw new ApiError(502, "INTERNAL_ERROR", "Meta did not return an access token.");

  const longLived = await graphRequest<{ access_token?: string; expires_in?: number }>("oauth/access_token", {
    ...client, grant_type: "fb_exchange_token", fb_exchange_token: shortLived.access_token,
  });
  const token = longLived.access_token;
  if (!token) throw new ApiError(502, "INTERNAL_ERROR", "Meta did not return a long-lived access token.");
  const permissions = await graphRequest<GraphPage<{ permission: string; status: string }>>("me/permissions", {}, token);
  if (!permissions.data.some((permission) => permission.permission === "ads_read" && permission.status === "granted")) {
    throw new ApiError(403, "FORBIDDEN", "Grant ads_read to connect Meta Ads.");
  }

  return {
    token,
    expiresAt: longLived.expires_in ? new Date(Date.now() + longLived.expires_in * 1000) : null,
    canManageCampaigns: permissions.data.some(({ permission, status }) =>
      permission === "ads_management" && status === "granted"
    ),
  };
}

export async function getMetaAdAccounts(token: string, after?: string) {
  const page = await graphRequest<GraphPage<{
    id: string;
    name?: string;
    currency?: string;
    timezone_name?: string;
    account_status?: number;
    insights?: GraphPage<Insight>;
  }>>("me/adaccounts", {
    fields: "id,name,currency,timezone_name,account_status,insights.date_preset(last_30d){spend}",
    limit: "25",
    ...(after ? { after } : {}),
  }, token);

  const accounts: MetaAdAccount[] = page.data.map((account) => ({
    id: account.id, name: account.name || account.id,
    currency: account.currency ?? "", timezone: account.timezone_name ?? "",
    status: account.account_status ?? null, spend: account.insights?.data[0]?.spend ?? null,
  }));
  return { accounts, nextAccountCursor: nextCursor(page) };
}

export async function getMetaCampaigns(token: string, accountId: string, after?: string): Promise<Omit<MetaCampaignPage, "canManageCampaigns">> {
  const page = await graphRequest<GraphPage<{
    id: string;
    name?: string;
    effective_status?: string;
    status?: string;
    objective?: string;
    start_time?: string;
    stop_time?: string;
    insights?: GraphPage<Insight>;
  }>>(`${accountId}/campaigns`, {
    fields: "id,name,status,effective_status,objective,start_time,stop_time,insights.date_preset(last_30d){spend,impressions,clicks,cpc}",
    limit: "25",
    ...(after ? { after } : {}),
  }, token);

  return {
    campaigns: page.data.map((campaign) => {
      const metrics = campaign.insights?.data[0];
      return {
        id: campaign.id, name: campaign.name || campaign.id, status: campaign.effective_status ?? "UNKNOWN",
        configuredStatus: campaign.status ?? null,
        objective: campaign.objective ?? null, start: campaign.start_time ?? null, end: campaign.stop_time ?? null,
        metrics: metrics ? {
          spend: metrics.spend ?? null, impressions: metrics.impressions ?? null,
          clicks: metrics.clicks ?? null, cpc: metrics.cpc ?? null,
        } : null,
      };
    }),
    nextCursor: nextCursor(page),
  };
}

export async function setMetaCampaignStatus(
  token: string, accountId: string, campaignId: string, status: "PAUSED" | "ACTIVE"
) {
  const campaign = await graphRequest<{ account_id?: string; status?: string }>(
    campaignId, { fields: "account_id,status" }, token
  );
  if (`act_${campaign.account_id}` !== accountId) {
    throw new ApiError(404, "NOT_FOUND", "Campaign not found in the selected ad account.");
  }
  if (campaign.status === status) return false;
  if (campaign.status !== "ACTIVE" && campaign.status !== "PAUSED") {
    throw new ApiError(409, "CONFLICT", "Meta only supports this action on active or paused campaigns.");
  }
  const result = await graphRequest<{ success?: boolean }>(campaignId, { status }, token, "POST");
  if (result.success !== true) throw new ApiError(502, "INTERNAL_ERROR", "Meta did not confirm the campaign change.");
  return true;
}
