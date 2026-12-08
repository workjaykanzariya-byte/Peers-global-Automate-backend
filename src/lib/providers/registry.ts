import { SandboxSocialAdapter } from "./sandbox";
import { BlueskyAdapter } from "./bluesky";
import { YouTubeAdapter } from "./youtube";
import { InstagramAdapter } from "./instagram";
import { MetaFacebookAdapter } from "./meta_facebook";
import { LinkedInAdapter } from "./linkedin";
import { UnityAppAdapter } from "./unity_app";
import { SocialProviderAdapter } from "./types";

export interface ProviderCatalogEntry {
  key: string;
  name: string;
  isSandbox: boolean;
  configured: boolean;
  requiredEnvVars: string[];
  potentialCoverage: string[];
  docsUrl: string;
}

export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    key: "sandbox_social",
    name: "Sandbox Social (Dev / Test)",
    isSandbox: true,
    configured: process.env.ENABLE_SANDBOX_PROVIDER !== "false",
    requiredEnvVars: [],
    potentialCoverage: ["Publishing (sandbox)", "Scheduling (sandbox)"],
    docsUrl: "",
  },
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
      process.env.META_APP_ID && process.env.META_APP_SECRET
    ),
    requiredEnvVars: ["META_APP_ID", "META_APP_SECRET"],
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
    key: "tiktok",
    name: "TikTok",
    isSandbox: false,
    configured: Boolean(
      process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET
    ),
    requiredEnvVars: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    potentialCoverage: ["Content Posting API"],
    docsUrl: "https://developers.tiktok.com/",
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
    key: "bluesky",
    name: "Bluesky (AT Protocol)",
    isSandbox: false,
    configured: Boolean(
      process.env.BLUESKY_HANDLE && process.env.BLUESKY_APP_PASSWORD
    ),
    requiredEnvVars: ["BLUESKY_HANDLE", "BLUESKY_APP_PASSWORD"],
    potentialCoverage: ["AT Protocol posting", "Public interactions"],
    docsUrl: "https://atproto.com/",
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
];

const ADAPTERS: Record<string, SocialProviderAdapter> = {
  sandbox_social: new SandboxSocialAdapter(),
  bluesky: new BlueskyAdapter(),
  youtube: new YouTubeAdapter(),
  instagram: new InstagramAdapter(),
  meta_facebook: new MetaFacebookAdapter(),
  linkedin: new LinkedInAdapter(),
  unity_app: new UnityAppAdapter(),
};

export function getProviderAdapter(
  providerKey: string
): SocialProviderAdapter | null {
  return ADAPTERS[providerKey] ?? null;
}

export function getProviderCatalogEntry(
  providerKey: string
): ProviderCatalogEntry | null {
  return PROVIDER_CATALOG.find((p) => p.key === providerKey) ?? null;
}
