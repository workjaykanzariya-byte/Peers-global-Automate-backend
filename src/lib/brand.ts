/**
 * Centralized brand configuration.
 * Change `name`, `shortMark`, `logoUrl`, or `tagline` here to rebrand the entire application.
 */
export const BRAND = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME || "Peers Automate",
  shortMark: process.env.NEXT_PUBLIC_BRAND_MARK || "PA",
  logoUrl: "/brand/peers-automate-logo.jpg",
  iconUrl: "/brand/peers-automate-icon.jpg",
  faviconUrl: "/brand/peers-automate-favicon.png",
  tagline: "Connect • Automate • Grow",
  supportEmail: "support@peersautomate.local",
} as const;
