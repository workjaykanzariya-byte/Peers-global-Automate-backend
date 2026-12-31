import { PinterestAdapter, pinterestSandbox } from "./pinterest";
import { SandboxSocialAdapter } from "./sandbox";
import { BlueskyAdapter } from "./bluesky";
import { YouTubeAdapter } from "./youtube";
import { InstagramAdapter } from "./instagram";
import { MetaFacebookAdapter } from "./meta_facebook";
import { LinkedInAdapter } from "./linkedin";
import { UnityAppAdapter } from "./unity_app";
import { XAdapter } from "./x";
import { GoogleBusinessAdapter } from "./google_business";
import { SocialProviderAdapter } from "./types";

export interface ProviderCatalogEntry {
  key: string;
  name: string;
  isSandbox: boolean;
  configured: boolean;
  authMethods?: {
    instagramLogin: boolean;
    facebookLogin: boolean;
    instagramUnified: boolean;
  };
  adapterAvailable?: boolean;
  supportedActions?: {
    oauth: boolean;
    publish: boolean;
    reply: boolean;
    metrics: boolean;
  };
  requiredEnvVars: string[];
  potentialCoverage: string[];
  docsUrl: string;
}

export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    key: "meta_facebook",
    name: "Meta / Facebook Pages",
    isSandbox: false,
    configured: Boolean(
      process.env.META_APP_ID && process.env.META_APP_SECRET
    ),
    requiredEnvVars: ["META_APP_ID", "META_APP_SECRET"],
    potentialCoverage: ["Page publishing", "Comments", "Messaging", "Insights"],
    docsUrl: "https://developers.facebook.com/docs/",
  },
  {
    key: "instagram",
    name: "Instagram Professional",
    isSandbox: false,
    configured: Boolean(
      (process.env.META_APP_ID && process.env.META_APP_SECRET) ||
        (process.env.INSTAGRAM_CONFIG_ID &&
          process.env.META_APP_ID &&
          process.env.META_APP_SECRET) ||
        (process.env.INSTAGRAM_CLIENT_ID &&
          process.env.INSTAGRAM_CLIENT_SECRET)
    ),
    requiredEnvVars: [
      "INSTAGRAM_CLIENT_ID and INSTAGRAM_CLIENT_SECRET",
      "META_APP_ID and META_APP_SECRET for Facebook Login",
    ],
    potentialCoverage: ["Publishing", "Comments", "Messaging", "Insights"],
    docsUrl: "https://developers.facebook.com/docs/instagram-platform/",
  },
  {
    key: "linkedin",
    name: "LinkedIn",
    isSandbox: false,
    configured: Boolean(
      process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET
    ),
    requiredEnvVars: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    potentialCoverage: ["Member & Organization publishing"],
    docsUrl: "https://learn.microsoft.com/linkedin/",
  },
  {
    key: "x",
    name: "X",
    isSandbox: false,
    configured: Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET),
    requiredEnvVars: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
    potentialCoverage: ["Posts", "Permitted read/engagement"],
    docsUrl: "https://developer.x.com/en/docs",
  },
  {
    key: "pinterest",
    name: "Pinterest",
    isSandbox: pinterestSandbox,
    configured: Boolean(
      process.env.PINTEREST_CLIENT_ID && process.env.PINTEREST_CLIENT_SECRET
    ),
    requiredEnvVars: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"],
    potentialCoverage: ["Boards", "Pins", "Scheduling"],
    docsUrl: "https://developers.pinterest.com/",
  },
  {
    key: "youtube",
    name: "YouTube",
    isSandbox: false,
    configured: Boolean(
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ),
    requiredEnvVars: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    potentialCoverage: ["Video upload", "Comments", "Channel analytics"],
    docsUrl: "https://developers.google.com/youtube/v3",
  },
  {
    key: "google_business",
    name: "Google Business Profile",
    isSandbox: false,
    configured: Boolean(
      process.env.GOOGLE_BUSINESS_CLIENT_ID &&
        process.env.GOOGLE_BUSINESS_CLIENT_SECRET
    ),
    requiredEnvVars: [
      "GOOGLE_BUSINESS_CLIENT_ID",
      "GOOGLE_BUSINESS_CLIENT_SECRET",
      "GOOGLE_BUSINESS_REDIRECT_URI",
      "GOOGLE_BUSINESS_SCOPES",
    ],
    potentialCoverage: ["Locations"],
    docsUrl: "https://developers.google.com/my-business",
  },
  {
    key: "unity_app",
    name: "Peers Global Unity",
    isSandbox: false,
    configured: Boolean(
      process.env.UNITY_APP_TOKEN ||
        (process.env.UNITY_APP_EMAIL && process.env.UNITY_APP_PASSWORD)
    ),
    requiredEnvVars: ["UNITY_APP_URL", "UNITY_APP_EMAIL", "UNITY_APP_PASSWORD"],
    potentialCoverage: ["Community posting", "Public & Circle visibility"],
    docsUrl: "",
  },
  {
    key: "unity_app_dev",
    name: "Peers Global Unity (Dev)",
    isSandbox: false,
    configured: Boolean(
      process.env.UNITY_APP_DEV_TOKEN ||
        process.env.UNITY_APP_TOKEN ||
        ((process.env.UNITY_APP_DEV_EMAIL || process.env.UNITY_APP_EMAIL) &&
          (process.env.UNITY_APP_DEV_PASSWORD || process.env.UNITY_APP_PASSWORD))
    ),
    requiredEnvVars: ["UNITY_APP_DEV_URL", "UNITY_APP_DEV_TOKEN"],
    potentialCoverage: ["Community posting", "Public & Circle visibility"],
    docsUrl: "",
  },
];

const ADAPTERS: Record<string, SocialProviderAdapter> = {
  sandbox_social: new SandboxSocialAdapter(),
  bluesky: new BlueskyAdapter(),
  youtube: new YouTubeAdapter(),
  instagram: new InstagramAdapter(),
  meta_facebook: new MetaFacebookAdapter(),
  linkedin: new LinkedInAdapter(),
  x: new XAdapter(),
  pinterest: new PinterestAdapter(),
  google_business: new GoogleBusinessAdapter(),
  unity_app: new UnityAppAdapter("prod"),
  unity_app_dev: new UnityAppAdapter("dev"),
};

export function getProviderAdapter(
  providerKey: string
): SocialProviderAdapter | null {
  return ADAPTERS[providerKey] ?? null;
}

export function getProviderCatalogEntry(
  providerKey: string
): ProviderCatalogEntry | null {
  const entry = PROVIDER_CATALOG.find((p) => p.key === providerKey);
  if (!entry) return null;
  const adapter = ADAPTERS[entry.key] ?? null;
  const envConfigured =
    entry.key === "google_business"
      ? Boolean(
          process.env.GOOGLE_BUSINESS_CLIENT_ID &&
            process.env.GOOGLE_BUSINESS_CLIENT_SECRET
        )
      : entry.configured;
  return {
    ...entry,
    adapterAvailable: Boolean(adapter),
    configured: Boolean(adapter) && envConfigured,
    ...(entry.key === "instagram"
      ? {
          authMethods: {
            instagramLogin: Boolean(
              process.env.INSTAGRAM_CLIENT_ID &&
                process.env.INSTAGRAM_CLIENT_SECRET
            ),
            facebookLogin: Boolean(
              process.env.META_APP_ID && process.env.META_APP_SECRET
            ),
            instagramUnified: Boolean(
              process.env.INSTAGRAM_CONFIG_ID &&
                process.env.META_APP_ID &&
                process.env.META_APP_SECRET
            ),
          },
        }
      : {}),
    supportedActions: {
      oauth: Boolean(adapter),
      publish: Boolean(adapter?.publish),
      reply: Boolean(adapter?.sendReply),
      metrics: Boolean(adapter?.fetchMetrics),
    },
  };
}

export function listProviderCatalog(): ProviderCatalogEntry[] {
  return PROVIDER_CATALOG.map((entry) => getProviderCatalogEntry(entry.key)!);
}
