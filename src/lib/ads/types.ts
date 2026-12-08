export type MetaAdAccount = {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  status: number | null;
  spend: string | null;
};

export type MetaCampaign = {
  id: string;
  name: string;
  status: string;
  configuredStatus: string | null;
  objective: string | null;
  start: string | null;
  end: string | null;
  metrics: {
    spend: string | null;
    impressions: string | null;
    clicks: string | null;
    cpc: string | null;
  } | null;
};

export type MetaAdsConnection = {
  configured: boolean;
  canManage: boolean;
  status: "disconnected" | "connected" | "expired";
  accounts: MetaAdAccount[];
  nextAccountCursor: string | null;
  accountError?: string;
};

export type MetaCampaignPage = {
  campaigns: MetaCampaign[];
  nextCursor: string | null;
  canManageCampaigns: boolean;
};
