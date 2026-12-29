export interface WebhookEventPayload {
  event: string;
  title: string;
  message: string;
  instance: string;
  timestamp: number;
}

export interface FormattedWebhookRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * Formats outgoing webhook notifications for Discord, Pushover, or ntfy/generic JSON.
 * Returns null for empty or non-HTTP(S) URLs.
 */
export function formatWebhookRequest(
  rawUrl: string,
  payload: WebhookEventPayload,
): FormattedWebhookRequest | null {
  const url = rawUrl.trim();
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase();
  if (host.includes('discord.com') || host.includes('discordapp.com')) {
    return {
      url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: payload.instance || 'ViofoSync',
        content: `**${payload.title}**\n${payload.message}`,
      }),
    };
  }
  if (host.includes('pushover.net')) {
    return {
      url,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `${payload.instance}: ${payload.title}`,
        message: payload.message,
      }),
    };
  }
  return {
    url,
    headers: {
      'Content-Type': 'application/json',
      Title: payload.title,
      'X-ViofoSync-Event': payload.event,
    },
    body: JSON.stringify(payload),
  };
}
