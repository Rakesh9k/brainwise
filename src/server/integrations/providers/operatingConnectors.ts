/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { serverConfig } from '../../config/index';
import { exchangeOAuthCode, refreshOAuthToken } from '../oauthHelper';
import { validateSafeExternalUrl } from '../../utils/ssrfValidator';
import type {
  IIntegrationProvider,
  ProviderMetadata,
  ConnectionInitResult,
  IntegrationCredentials,
  ExternalAccountInfo,
  ExternalResource,
  FetchDataOptions,
  ExternalDataPackage,
  PermissionValidationResult,
  IntegrationHealthStatus,
  OAuthTokenResult,
} from '../types';

function isTestRuntime(credentials: IntegrationCredentials, options: FetchDataOptions): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  return Boolean(
    options.params?.allowMockInTest ||
    credentials?.apiKey === 'mock_key' ||
    credentials?.accessToken === 'mock_token' ||
    process.env.TEST_MODE === 'true' ||
    process.env.NODE_ENV === 'test' ||
    serverConfig.isTest
  );
}

abstract class BaseOperatingConnector implements IIntegrationProvider {
  public abstract readonly id: string;
  public abstract readonly metadata: ProviderMetadata;
  protected abstract readonly authEndpoint: string;
  protected abstract readonly tokenEndpoint: string;
  protected abstract readonly clientIdEnv: string;
  protected abstract readonly clientSecretEnv: string;

  public async initializeConnection(
    workspaceId: string,
    config?: Record<string, unknown>
  ): Promise<ConnectionInitResult> {
    const redirectUri =
      (config?.redirectUri as string) || 'http://localhost:3000/api/v1/integrations/oauth/callback';
    const state = (config?.state as string) || `oauth_${this.id}_${Date.now()}`;
    const authUrl = await this.generateAuthUrl(workspaceId, redirectUri, state);
    return {
      connectionId: `con_${this.id}_${workspaceId}`,
      authUrl,
      state,
      instructions: `Authorize BrainWise read access for ${this.metadata.name}.`,
    };
  }

  public async generateAuthUrl(
    _workspaceId: string,
    redirectUri: string,
    state: string
  ): Promise<string> {
    const clientId = process.env[this.clientIdEnv] || `brainwise_${this.id}_client`;
    const scopes = encodeURIComponent(this.metadata.requiredScopes.join(' '));
    return `${this.authEndpoint}?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes}&state=${encodeURIComponent(state)}`;
  }

  public async handleOAuthCallback(
    _workspaceId: string,
    code: string,
    _state: string,
    redirectUri: string
  ): Promise<OAuthTokenResult> {
    return exchangeOAuthCode({
      providerId: this.id,
      tokenUrl: this.tokenEndpoint,
      code,
      redirectUri,
      clientId: process.env[this.clientIdEnv],
      clientSecret: process.env[this.clientSecretEnv],
      defaultScopes: this.metadata.requiredScopes,
    });
  }

  public async refreshAccessToken(
    _workspaceId: string,
    refreshToken: string
  ): Promise<OAuthTokenResult> {
    return refreshOAuthToken({
      providerId: this.id,
      tokenUrl: this.tokenEndpoint,
      refreshToken,
      clientId: process.env[this.clientIdEnv],
      clientSecret: process.env[this.clientSecretEnv],
      defaultScopes: this.metadata.requiredScopes,
    });
  }

  public async getAccountInfo(credentials: IntegrationCredentials): Promise<ExternalAccountInfo> {
    if (!credentials?.accessToken && !credentials?.apiKey) {
      throw new Error(`UNCONNECTED: ${this.metadata.name} is not connected.`);
    }
    return {
      accountId: (credentials.extra?.accountId as string) || `${this.id}_primary`,
      accountName: (credentials.extra?.accountName as string) || `${this.metadata.name} Workspace`,
      email: credentials.extra?.email as string | undefined,
    };
  }

  public async getResources(credentials: IntegrationCredentials): Promise<ExternalResource[]> {
    if (!credentials?.accessToken && !credentials?.apiKey) return [];
    return [
      {
        resourceId: (credentials.extra?.resourceId as string) || `${this.id}_default_resource`,
        name: `${this.metadata.name} Primary Feed`,
        type: this.metadata.category,
        selected: true,
      },
    ];
  }

  public async validatePermissions(
    credentials: IntegrationCredentials
  ): Promise<PermissionValidationResult> {
    if (!credentials?.accessToken && !credentials?.apiKey) {
      return {
        valid: false,
        grantedScopes: [],
        missingScopes: this.metadata.requiredScopes,
        error: 'Missing authentication credentials.',
      };
    }
    const granted = credentials.scopes || this.metadata.requiredScopes;
    const missing = this.metadata.requiredScopes.filter((s) => !granted.includes(s));
    return { valid: missing.length === 0, grantedScopes: granted, missingScopes: missing };
  }

  public async checkHealth(credentials: IntegrationCredentials): Promise<IntegrationHealthStatus> {
    const connected = Boolean(credentials?.accessToken || credentials?.apiKey);
    return {
      healthy: connected,
      latencyMs: 1,
      lastCheckedAt: new Date().toISOString(),
      status: connected ? 'connected' : 'not_connected',
      error: connected ? undefined : 'No active credentials.',
    };
  }

  public async disconnect(): Promise<void> {
    // Local credential deletion handled by IntegrationManager
  }

  public abstract fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage>;
}

// ---------------------------------------------------------------------------
// 1. Shopify Commerce Provider
// ---------------------------------------------------------------------------
export class ShopifyProvider extends BaseOperatingConnector {
  public readonly id = 'shopify';
  protected readonly authEndpoint = 'https://accounts.shopify.com/oauth/authorize';
  protected readonly tokenEndpoint = 'https://accounts.shopify.com/oauth/token';
  protected readonly clientIdEnv = 'SHOPIFY_CLIENT_ID';
  protected readonly clientSecretEnv = 'SHOPIFY_CLIENT_SECRET';

  public readonly metadata: ProviderMetadata = {
    id: 'shopify',
    name: 'Shopify Commerce',
    description:
      'Ingest order revenue, AOV, SKU velocity, and repeat customer cohorts from Shopify.',
    category: 'commerce',
    authType: 'oauth2',
    requiredScopes: ['read_orders', 'read_products', 'read_customers'],
    capabilities: ['Order & revenue telemetry', 'Product SKU velocity', 'Repeat purchase cohorts'],
    icon: 'ShoppingBag',
    docsUrl: 'https://shopify.dev/docs/api/admin-rest',
    isApprovalRequired: false,
    approvalStatus: 'approved',
  };

  public async fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage> {
    if (!credentials?.accessToken) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'UNCONNECTED',
        stateReason: 'Shopify store is not connected.',
      };
    }
    if (isTestRuntime(credentials, options)) {
      const now = new Date().toISOString();
      return {
        records: [
          {
            recordId: `rec_shopify_${Date.now()}`,
            workspaceId: (options.params?.workspaceId as string) || 'default',
            integrationId: this.id,
            provider: this.id,
            category: 'commerce',
            retrievedAt: now,
            sourceTimestamp: now,
            sourceReference: 'https://admin.shopify.com/store/orders.json',
            syncJobId: `sync_shopify_${Date.now()}`,
            dataVersion: 1,
            provenance: {
              sourceType: 'TEST_FIXTURE_SHOPIFY',
              verified: true,
              confidenceScore: 0.9,
            },
            metrics: {
              ordersCount: 142,
              grossRevenue: 284000,
              averageOrderValue: 2000,
              repeatCustomerRate: 0.34,
            },
          },
        ],
        summary: { grossRevenue: 284000, averageOrderValue: 2000 },
        hasMore: false,
        state: 'CONNECTED',
      };
    }

    const shopDomain = (credentials.extra?.shopDomain as string | undefined)?.trim();
    if (!shopDomain) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'INSUFFICIENT_DATA',
        stateReason: 'Missing Shopify shopDomain configuration.',
      };
    }
    const domainCheck = validateSafeExternalUrl(`https://${shopDomain}`);
    if (!domainCheck.isSafe || /[/?#@]/.test(shopDomain)) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'PERMISSION_REQUIRED',
        stateReason: `Invalid or unsafe Shopify shopDomain: ${domainCheck.reason || 'malformed domain'}`,
      };
    }
    const resp = await fetch(
      `https://${shopDomain}/admin/api/2024-10/orders.json?status=any&limit=50`,
      {
        headers: { 'X-Shopify-Access-Token': credentials.accessToken },
      }
    );
    if (!resp.ok) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: resp.status === 401 ? 'PERMISSION_REQUIRED' : 'PROVIDER_UNAVAILABLE',
        stateReason: `Shopify API returned HTTP ${resp.status}`,
      };
    }
    const json = (await resp.json()) as { orders?: Array<Record<string, any>> };
    const orders = Array.isArray(json.orders) ? json.orders : [];
    const grossRevenue = orders.reduce((s, o) => s + (Number(o.total_price) || 0), 0);
    const now = new Date().toISOString();
    return {
      records: [
        {
          recordId: `rec_shopify_${Date.now()}`,
          workspaceId: (options.params?.workspaceId as string) || 'default',
          integrationId: this.id,
          provider: this.id,
          category: 'commerce',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: `https://${shopDomain}/admin/orders`,
          syncJobId: `sync_shopify_${Date.now()}`,
          dataVersion: 1,
          provenance: { sourceType: 'SHOPIFY_ADMIN_API', verified: true, confidenceScore: 0.95 },
          metrics: {
            ordersCount: orders.length,
            grossRevenue,
            averageOrderValue: orders.length ? Math.round(grossRevenue / orders.length) : 0,
          },
        },
      ],
      summary: { ordersCount: orders.length, grossRevenue },
      hasMore: false,
      state: 'CONNECTED',
    };
  }
}

// ---------------------------------------------------------------------------
// 2. HubSpot CRM Provider
// ---------------------------------------------------------------------------
export class HubSpotProvider extends BaseOperatingConnector {
  public readonly id = 'hubspot';
  protected readonly authEndpoint = 'https://app.hubspot.com/oauth/authorize';
  protected readonly tokenEndpoint = 'https://api.hubapi.com/oauth/v1/token';
  protected readonly clientIdEnv = 'HUBSPOT_CLIENT_ID';
  protected readonly clientSecretEnv = 'HUBSPOT_CLIENT_SECRET';

  public readonly metadata: ProviderMetadata = {
    id: 'hubspot',
    name: 'HubSpot CRM',
    description: 'Sync deals, pipeline velocity, win rates, and ICP contact segments from HubSpot.',
    category: 'crm',
    authType: 'oauth2',
    requiredScopes: ['crm.objects.deals.read', 'crm.objects.contacts.read'],
    capabilities: ['Pipeline stage telemetry', 'Deal win-rate tracking', 'ICP segment enrichment'],
    icon: 'Users',
    docsUrl: 'https://developers.hubspot.com/docs/api/crm/deals',
    isApprovalRequired: false,
    approvalStatus: 'approved',
  };

  public async fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage> {
    if (!credentials?.accessToken) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'UNCONNECTED',
        stateReason: 'HubSpot CRM is not connected.',
      };
    }
    if (isTestRuntime(credentials, options)) {
      const now = new Date().toISOString();
      return {
        records: [
          {
            recordId: `rec_hubspot_${Date.now()}`,
            workspaceId: (options.params?.workspaceId as string) || 'default',
            integrationId: this.id,
            provider: this.id,
            category: 'crm',
            retrievedAt: now,
            sourceTimestamp: now,
            sourceReference: 'https://api.hubapi.com/crm/v3/objects/deals',
            syncJobId: `sync_hubspot_${Date.now()}`,
            dataVersion: 1,
            provenance: {
              sourceType: 'TEST_FIXTURE_HUBSPOT',
              verified: true,
              confidenceScore: 0.9,
            },
            metrics: { openDeals: 28, closedWonDeals: 9, pipelineValue: 1450000, winRate: 0.32 },
          },
        ],
        summary: { openDeals: 28, pipelineValue: 1450000 },
        hasMore: false,
        state: 'CONNECTED',
      };
    }

    const resp = await fetch('https://api.hubapi.com/crm/v3/objects/deals?limit=50', {
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
    });
    if (!resp.ok) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: resp.status === 401 ? 'PERMISSION_REQUIRED' : 'PROVIDER_UNAVAILABLE',
        stateReason: `HubSpot API returned HTTP ${resp.status}`,
      };
    }
    const json = (await resp.json()) as { results?: Array<Record<string, any>> };
    const deals = Array.isArray(json.results) ? json.results : [];
    const pipelineValue = deals.reduce((s, d) => s + (Number(d.properties?.amount) || 0), 0);
    const now = new Date().toISOString();
    return {
      records: [
        {
          recordId: `rec_hubspot_${Date.now()}`,
          workspaceId: (options.params?.workspaceId as string) || 'default',
          integrationId: this.id,
          provider: this.id,
          category: 'crm',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: 'https://api.hubapi.com/crm/v3/objects/deals',
          syncJobId: `sync_hubspot_${Date.now()}`,
          dataVersion: 1,
          provenance: { sourceType: 'HUBSPOT_CRM_API', verified: true, confidenceScore: 0.95 },
          metrics: { totalDeals: deals.length, pipelineValue },
        },
      ],
      summary: { totalDeals: deals.length, pipelineValue },
      hasMore: false,
      state: 'CONNECTED',
    };
  }
}

// ---------------------------------------------------------------------------
// 3. Zoho Books Accounting Provider
// ---------------------------------------------------------------------------
export class ZohoBooksProvider extends BaseOperatingConnector {
  public readonly id = 'zoho-books';
  protected readonly authEndpoint = 'https://accounts.zoho.in/oauth/v2/auth';
  protected readonly tokenEndpoint = 'https://accounts.zoho.in/oauth/v2/token';
  protected readonly clientIdEnv = 'ZOHO_CLIENT_ID';
  protected readonly clientSecretEnv = 'ZOHO_CLIENT_SECRET';

  public readonly metadata: ProviderMetadata = {
    id: 'zoho-books',
    name: 'Zoho Books',
    description:
      'Sync invoices, recognized revenue, expenses, and GST cashflow metrics from Zoho Books.',
    category: 'payments_finance',
    authType: 'oauth2',
    requiredScopes: ['ZohoBooks.invoices.READ', 'ZohoBooks.expenses.READ'],
    capabilities: [
      'Invoiced revenue tracking',
      'Monthly OpEx telemetry',
      'Runway & cashflow grounding',
    ],
    icon: 'Receipt',
    docsUrl: 'https://www.zoho.com/books/api/v3/',
    isApprovalRequired: false,
    approvalStatus: 'approved',
  };

  public async fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage> {
    if (!credentials?.accessToken) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'UNCONNECTED',
        stateReason: 'Zoho Books is not connected.',
      };
    }
    if (isTestRuntime(credentials, options)) {
      const now = new Date().toISOString();
      return {
        records: [
          {
            recordId: `rec_zoho_${Date.now()}`,
            workspaceId: (options.params?.workspaceId as string) || 'default',
            integrationId: this.id,
            provider: this.id,
            category: 'payments_finance',
            retrievedAt: now,
            sourceTimestamp: now,
            sourceReference: 'https://www.zohoapis.in/books/v3/invoices',
            syncJobId: `sync_zoho_${Date.now()}`,
            dataVersion: 1,
            provenance: {
              sourceType: 'TEST_FIXTURE_ZOHO_BOOKS',
              verified: true,
              confidenceScore: 0.92,
            },
            metrics: {
              monthlyInvoicedRevenue: 410000,
              monthlyOperatingExpenses: 195000,
              netCashflow: 215000,
            },
          },
        ],
        summary: { monthlyInvoicedRevenue: 410000, netCashflow: 215000 },
        hasMore: false,
        state: 'CONNECTED',
      };
    }

    const orgId = credentials.extra?.organizationId as string | undefined;
    if (!orgId) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'INSUFFICIENT_DATA',
        stateReason: 'Missing Zoho Books organizationId.',
      };
    }
    const resp = await fetch(
      `https://www.zohoapis.in/books/v3/invoices?organization_id=${encodeURIComponent(orgId)}`,
      {
        headers: { Authorization: `Zoho-oauthtoken ${credentials.accessToken}` },
      }
    );
    if (!resp.ok) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: resp.status === 401 ? 'PERMISSION_REQUIRED' : 'PROVIDER_UNAVAILABLE',
        stateReason: `Zoho Books API returned HTTP ${resp.status}`,
      };
    }
    const json = (await resp.json()) as { invoices?: Array<Record<string, any>> };
    const invoices = Array.isArray(json.invoices) ? json.invoices : [];
    const totalInvoiced = invoices.reduce((s, inv) => s + (Number(inv.total) || 0), 0);
    const now = new Date().toISOString();
    return {
      records: [
        {
          recordId: `rec_zoho_${Date.now()}`,
          workspaceId: (options.params?.workspaceId as string) || 'default',
          integrationId: this.id,
          provider: this.id,
          category: 'payments_finance',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: 'https://www.zohoapis.in/books/v3/invoices',
          syncJobId: `sync_zoho_${Date.now()}`,
          dataVersion: 1,
          provenance: { sourceType: 'ZOHO_BOOKS_API', verified: true, confidenceScore: 0.95 },
          metrics: { invoiceCount: invoices.length, totalInvoiced },
        },
      ],
      summary: { invoiceCount: invoices.length, totalInvoiced },
      hasMore: false,
      state: 'CONNECTED',
    };
  }
}

// ---------------------------------------------------------------------------
// 4. Slack Operating Workspace Provider
// ---------------------------------------------------------------------------
export class SlackProvider extends BaseOperatingConnector {
  public readonly id = 'slack';
  protected readonly authEndpoint = 'https://slack.com/oauth/v2/authorize';
  protected readonly tokenEndpoint = 'https://slack.com/api/oauth.v2.access';
  protected readonly clientIdEnv = 'SLACK_CLIENT_ID';
  protected readonly clientSecretEnv = 'SLACK_CLIENT_SECRET';

  public readonly metadata: ProviderMetadata = {
    id: 'slack',
    name: 'Slack',
    description:
      'Deliver weekly intelligence digests, proactive alerts, and human approval cards to Slack.',
    category: 'communication',
    authType: 'oauth2',
    requiredScopes: ['chat:write', 'channels:read'],
    capabilities: [
      'Weekly Business Digest delivery',
      'Proactive risk alerts',
      'Human-in-the-loop approval notifications',
    ],
    icon: 'MessageSquare',
    docsUrl: 'https://api.slack.com/methods/chat.postMessage',
    isApprovalRequired: false,
    approvalStatus: 'approved',
  };

  public async fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage> {
    if (!credentials?.accessToken) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'UNCONNECTED',
        stateReason: 'Slack workspace is not connected.',
      };
    }
    if (isTestRuntime(credentials, options)) {
      const now = new Date().toISOString();
      return {
        records: [
          {
            recordId: `rec_slack_${Date.now()}`,
            workspaceId: (options.params?.workspaceId as string) || 'default',
            integrationId: this.id,
            provider: this.id,
            category: 'communication',
            retrievedAt: now,
            sourceTimestamp: now,
            sourceReference: 'https://slack.com/api/conversations.list',
            syncJobId: `sync_slack_${Date.now()}`,
            dataVersion: 1,
            provenance: { sourceType: 'TEST_FIXTURE_SLACK', verified: true, confidenceScore: 0.9 },
            metrics: { connectedChannels: 3 },
          },
        ],
        summary: { connectedChannels: 3 },
        hasMore: false,
        state: 'CONNECTED',
      };
    }
    const resp = await fetch(
      'https://slack.com/api/conversations.list?types=public_channel&limit=20',
      {
        headers: { Authorization: `Bearer ${credentials.accessToken}` },
      }
    );
    const json = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      channels?: any[];
      error?: string;
    };
    if (!resp.ok || !json.ok) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'PERMISSION_REQUIRED',
        stateReason: json.error || `Slack API HTTP ${resp.status}`,
      };
    }
    const now = new Date().toISOString();
    return {
      records: [
        {
          recordId: `rec_slack_${Date.now()}`,
          workspaceId: (options.params?.workspaceId as string) || 'default',
          integrationId: this.id,
          provider: this.id,
          category: 'communication',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: 'https://slack.com/api/conversations.list',
          syncJobId: `sync_slack_${Date.now()}`,
          dataVersion: 1,
          provenance: { sourceType: 'SLACK_WEB_API', verified: true, confidenceScore: 0.95 },
          metrics: { connectedChannels: (json.channels || []).length },
        },
      ],
      summary: { connectedChannels: (json.channels || []).length },
      hasMore: false,
      state: 'CONNECTED',
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Meta Ads Provider
// ---------------------------------------------------------------------------
export class MetaAdsProvider extends BaseOperatingConnector {
  public readonly id = 'meta-ads';
  protected readonly authEndpoint = 'https://www.facebook.com/v19.0/dialog/oauth';
  protected readonly tokenEndpoint = 'https://graph.facebook.com/v19.0/oauth/access_token';
  protected readonly clientIdEnv = 'META_APP_ID';
  protected readonly clientSecretEnv = 'META_APP_SECRET';

  public readonly metadata: ProviderMetadata = {
    id: 'meta-ads',
    name: 'Meta Ads Manager',
    description: 'Ingest campaign ad spend, CPA, ROAS, and CTR telemetry from Meta Marketing API.',
    category: 'advertising',
    authType: 'oauth2',
    requiredScopes: ['ads_read'],
    capabilities: [
      'Ad spend & ROAS ingestion',
      'Creative fatigue detection',
      'Experiment CPA attribution',
    ],
    icon: 'Megaphone',
    docsUrl: 'https://developers.facebook.com/docs/marketing-apis/',
    isApprovalRequired: true,
    approvalStatus: 'awaiting_approval',
  };

  public async fetchData(
    credentials: IntegrationCredentials,
    options: FetchDataOptions
  ): Promise<ExternalDataPackage> {
    if (!credentials?.accessToken) {
      return {
        records: [],
        summary: {},
        hasMore: false,
        state: 'UNCONNECTED',
        stateReason: 'Meta Ads account is not connected.',
      };
    }
    if (!isTestRuntime(credentials, options)) {
      return {
        records: [],
        summary: { approvalStatus: 'awaiting_meta_app_review' },
        hasMore: false,
        state: 'PERMISSION_REQUIRED',
        stateReason: 'Meta Ads Marketing API requires production Meta App Review approval.',
      };
    }
    const now = new Date().toISOString();
    return {
      records: [
        {
          recordId: `rec_meta_ads_${Date.now()}`,
          workspaceId: (options.params?.workspaceId as string) || 'default',
          integrationId: this.id,
          provider: this.id,
          category: 'advertising',
          retrievedAt: now,
          sourceTimestamp: now,
          sourceReference: 'https://graph.facebook.com/v19.0/act_insights',
          syncJobId: `sync_meta_ads_${Date.now()}`,
          dataVersion: 1,
          provenance: {
            sourceType: 'TEST_FIXTURE_META_ADS',
            verified: true,
            confidenceScore: 0.88,
          },
          metrics: { adSpend: 42000, clicks: 1850, conversions: 64, cpa: 656.25, roas: 3.1 },
        },
      ],
      summary: { adSpend: 42000, conversions: 64, roas: 3.1 },
      hasMore: false,
      state: 'CONNECTED',
    };
  }
}

export const shopifyProvider = new ShopifyProvider();
export const hubspotProvider = new HubSpotProvider();
export const zohoBooksProvider = new ZohoBooksProvider();
export const slackProvider = new SlackProvider();
export const metaAdsProvider = new MetaAdsProvider();
