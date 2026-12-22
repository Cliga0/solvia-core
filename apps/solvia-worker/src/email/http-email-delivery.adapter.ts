import {
  EmailDeliveryPort,
  EmailDeliveryResult,
  LifecycleEmailMessage,
} from '@solvia/identity-access';

export type HttpEmailDeliveryConfiguration = {
  endpoint: string;
  apiKey: string;
  fromAddress: string;
  publicAppUrl: string;
  timeoutMilliseconds?: number;
};

type ProviderRequest = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};

export class HttpEmailDeliveryAdapter implements EmailDeliveryPort {
  private readonly endpoint: URL | undefined;
  private readonly appUrl: URL | undefined;
  private readonly timeoutMilliseconds: number;

  constructor(
    private readonly configuration?: HttpEmailDeliveryConfiguration,
  ) {
    this.timeoutMilliseconds = configuration?.timeoutMilliseconds ?? 10_000;
    if (
      !Number.isInteger(this.timeoutMilliseconds) ||
      this.timeoutMilliseconds < 100 ||
      this.timeoutMilliseconds > 30_000
    ) {
      throw new Error('Email provider timeout is outside the allowed range');
    }
    if (!configuration) return;

    const endpoint = parseHttpsUrl(configuration.endpoint);
    const appUrl = parseHttpsUrl(configuration.publicAppUrl);
    if (
      configuration.apiKey.trim().length === 0 ||
      configuration.fromAddress.trim().length === 0 ||
      configuration.fromAddress.length > 320
    ) {
      throw new Error('Email provider configuration is invalid');
    }
    this.endpoint = endpoint;
    this.appUrl = appUrl;
  }

  isAvailable(): boolean {
    return this.configuration !== undefined;
  }

  async send(message: LifecycleEmailMessage): Promise<EmailDeliveryResult> {
    if (!this.configuration || !this.endpoint || !this.appUrl) {
      return { status: 'UNAVAILABLE' };
    }

    const request = renderProviderRequest(
      this.configuration.fromAddress,
      this.appUrl,
      message,
    );
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.configuration.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': message.idempotencyKey,
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(this.timeoutMilliseconds),
        redirect: 'error',
      });
      if (response.ok) return { status: 'ACCEPTED' };
      if (response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500) {
        return {
          status: 'RETRYABLE_FAILURE',
          errorCode: 'PROVIDER_RETRYABLE',
        };
      }
      return {
        status: 'PERMANENT_FAILURE',
        errorCode: 'PROVIDER_PERMANENT',
      };
    } catch (error) {
      const timedOut =
        typeof error === 'object' &&
        error !== null &&
        'name' in error &&
        error.name === 'TimeoutError';
      return {
        status: 'RETRYABLE_FAILURE',
        errorCode: timedOut ? 'DELIVERY_TIMEOUT' : 'PROVIDER_RETRYABLE',
      };
    }
  }
}

function parseHttpsUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Email provider configuration is invalid');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new Error('Email provider URLs must use HTTPS without credentials');
  }
  return parsed;
}

function renderProviderRequest(
  fromAddress: string,
  appUrl: URL,
  message: LifecycleEmailMessage,
): ProviderRequest {
  const actionUrl = new URL(
    message.kind === 'EMAIL_VERIFICATION' ? 'verify-email' : 'reset-password',
    ensureTrailingSlash(appUrl),
  );
  actionUrl.hash = `token=${encodeURIComponent(message.token)}`;
  const action =
    message.kind === 'EMAIL_VERIFICATION' ? 'verify your email' : 'reset your password';
  const subject =
    message.kind === 'EMAIL_VERIFICATION'
      ? 'Verify your Solvia email address'
      : 'Reset your Solvia password';
  const expiry = message.expiresAt.toISOString();
  const text = `Use this secure link to ${action}: ${actionUrl.toString()}\n\nThis link expires at ${expiry}. If you did not request this, ignore this email.`;
  const safeUrl = escapeHtml(actionUrl.toString());
  const safeAction = escapeHtml(action);
  const html = `<p>Use this secure link to ${safeAction}:</p><p><a href="${safeUrl}">${safeAction}</a></p><p>This link expires at ${escapeHtml(expiry)}. If you did not request this, ignore this email.</p>`;
  return {
    from: fromAddress,
    to: message.recipient,
    subject,
    text,
    html,
  };
}

function ensureTrailingSlash(value: URL): URL {
  const normalized = new URL(value);
  if (!normalized.pathname.endsWith('/')) {
    normalized.pathname += '/';
  }
  return normalized;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
