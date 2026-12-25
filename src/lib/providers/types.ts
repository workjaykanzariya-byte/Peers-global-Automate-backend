export interface CapabilitySet {
  canPublish: boolean;
  canSchedule: boolean;
  canInbox: boolean;
  canAnalytics: boolean;
  canListening: boolean;
  maxTextLength: number;
  supportedMediaTypes: string[];
  isSandbox: boolean;
}

export interface OAuthContext {
  workspaceId: string;
  userId: string;
  state: string;
  redirectUri: string;
  codeVerifier?: string;
  authMethod?: "instagram_login" | "facebook_login" | "instagram_unified";
}

export interface AuthorizationUrl {
  url: string;
  state: string;
  usesPkce: boolean;
}

export interface OAuthCallbackParams {
  code: string;
  state: string;
  redirectUri: string;
  codeVerifier?: string;
  authMethod?: "instagram_login" | "facebook_login" | "instagram_unified";
}

export interface CredentialResult {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
  grantedScopes: string[];
  authMethod?: "instagram_login" | "facebook_login" | "instagram_unified";
}

export interface ExternalAccount {
  externalAccountId: string;
  providerAccessToken?: string;
  pinterestProfileId?: string;
  displayName: string;
  handle: string;
  avatarUrl?: string;
  accountType: string;
  tasks?: string[];
  linkedPageId?: string;
  authMethod?: "instagram_login" | "facebook_login" | "instagram_unified";
}

export interface PostPayload {
  workspaceId?: string;
  text: string;
  instagramFormat?: "post" | "reel" | "story";
  youtubePostType?: "video" | "community";
  mediaMimeTypes: string[];
  mediaUrls?: string[];
  accessToken?: string;
  privacyStatus?: "public" | "private";
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface PublishResult {
  status: "PUBLISHED" | "FAILED" | "NOT_SUPPORTED";
  externalPostId?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
}

export interface PublishStatus {
  status: "PUBLISHED" | "PENDING" | "FAILED" | "NOT_SUPPORTED";
  externalPostId?: string;
}

export interface MetricPage {
  status: "OK" | "NOT_SUPPORTED";
  items: Array<Record<string, unknown>>;
  nextCursor?: string;
}

export interface NormalizedEvent {
  status: "OK" | "NOT_SUPPORTED";
  eventId?: string;
  type?: string;
}

export interface SendResult {
  status: "SENT" | "FAILED" | "NOT_SUPPORTED";
  externalMessageId?: string;
  errorMessage?: string;
}

export class ProviderOAuthError extends Error {
  readonly reason: string;
  readonly safeMessage: string;
  readonly providerCode?: string;
  readonly providerSubcode?: string;

  constructor(
    reason: string,
    safeMessage: string,
    providerCode?: string,
    providerSubcode?: string
  ) {
    super(safeMessage);
    this.name = "ProviderOAuthError";
    this.reason = reason;
    this.safeMessage = safeMessage;
    this.providerCode = providerCode;
    this.providerSubcode = providerSubcode;
  }
}

export interface SocialProviderAdapter {
  providerKey: string;
  getCapabilities(account: ExternalAccount): Promise<CapabilitySet>;
  beginOAuth(context: OAuthContext): Promise<AuthorizationUrl>;
  handleOAuthCallback(params: OAuthCallbackParams): Promise<CredentialResult>;
  revoke?(credential: CredentialResult): Promise<void>;
  listEligibleAccounts(credential: CredentialResult): Promise<ExternalAccount[]>;
  validatePost(account: ExternalAccount, post: PostPayload): Promise<ValidationResult>;
  publish?(
    account: ExternalAccount,
    post: PostPayload,
    idempotencyKey: string
  ): Promise<PublishResult>;
  getPublishStatus?(
    account: ExternalAccount,
    externalPostId: string
  ): Promise<PublishStatus>;
  fetchMetrics?(
    account: ExternalAccount,
    range: { from: string; to: string },
    cursor?: string,
    accessToken?: string
  ): Promise<MetricPage>;
  ingestWebhook?(request: Request): Promise<NormalizedEvent>;
  sendReply?(
    conversationId: string,
    message: string,
    idempotencyKey: string,
    accessToken?: string
  ): Promise<SendResult>;
}
