export const draftObjectives = [
  "Awareness", "Traffic", "Engagement", "Leads", "App promotion", "Sales",
] as const;

export type CampaignDraft = {
  id: string;
  name: string;
  objective: string;
  budgetAmount: string | null;
  currency: string | null;
  startDate: string | null;
  endDate: string | null;
  notes: string;
  version: number;
};
