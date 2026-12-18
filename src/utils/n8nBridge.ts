import type { GeneratedClip, PrivacyStatus, VideoProject } from '../types/studio';

export const N8N_WEBHOOK_STORAGE_KEY = 'clippulse_n8n_webhook_url_v1';

export interface N8nWebhookClipPayload {
  title: string;
  description: string;
  hashtags: string[];
  startTime: number;
  endTime: number;
  hookOverlay: string;
  captions: Array<{
    start: number;
    end: number;
    text: string;
    highlightWord?: string;
  }>;
}

export interface N8nWebhookPayload {
  youtubeUrl: string;
  videoId: string;
  title: string;
  privacyStatus: PrivacyStatus;
  clips: N8nWebhookClipPayload[];
}

export interface N8nDispatchResult {
  ok: boolean;
  status: number;
  clipsSent: number;
  responsePreview?: string;
  error?: string;
}

export function isAllowedDriveUploadUrl(candidate: string): boolean {
  if (!candidate || !candidate.startsWith('https://www.googleapis.com/upload/drive/')) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'www.googleapis.com' &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      parsed.pathname.startsWith('/upload/drive/')
    );
  } catch {
    return false;
  }
}

export function isBlockedIpAddress(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16.0.0/12
    if (a === 192 && b === 168) return true; // private 192.168.0.0/16
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (host.includes(':')) {
    const compact = host.replace(/^0+:0+:0+:0+:0+:0+:0+:/, '::');
    if (host === '::' || host === '::1' || compact === '::1' || compact === '::0' || /^0(:0)*$/.test(host)) {
      return true;
    }
    if (host.startsWith('::ffff:') || host.startsWith('0:0:0:0:0:ffff:')) {
      const tail = host.split(':').slice(-2);
      // Could be dotted ipv4 or hex pairs like 7f00:1
      const lastPart = host.slice(host.lastIndexOf(':') + 1);
      if (lastPart.includes('.') && isBlockedIpAddress(lastPart)) {
        return true;
      }
      if (tail.length === 2 && /^[0-9a-f]{1,4}$/i.test(tail[0]) && /^[0-9a-f]{1,4}$/i.test(tail[1])) {
        const hi = parseInt(tail[0], 16);
        const lo = parseInt(tail[1], 16);
        const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIpAddress(v4);
      }
      return true;
    }
    if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^f[cd][0-9a-f]{0,2}:/i.test(host)) return true; // fc00::/7
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true; // fe80::/10
    if (/^ff[0-9a-f]{2}:/i.test(host)) return true; // multicast
    return false;
  }

  return false;
}

export function validateN8nWebhookUrl(
  rawUrl: string,
  options: { isProd?: boolean } = {}
): { valid: boolean; normalizedUrl?: string; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'n8n Webhook URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Enter a valid https:// n8n webhook URL.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Webhook URL must not contain embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isProd = Boolean(options.isProd);
  const isExplicitLocalhost = host === 'localhost';

  if (isExplicitLocalhost) {
    if (isProd) {
      return { valid: false, error: 'Localhost webhook URLs are not allowed in production.' };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, error: 'Webhook URL must use https:// (or http://localhost in development).' };
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Webhook URL must start with https://.' };
  }

  if (
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    isBlockedIpAddress(host)
  ) {
    return { valid: false, error: 'Private, loopback, and internal webhook addresses are blocked.' };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

export function loadN8nWebhookUrl(): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    return String(localStorage.getItem(N8N_WEBHOOK_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveN8nWebhookUrl(url: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const clean = String(url || '').trim();
    if (clean) {
      localStorage.setItem(N8N_WEBHOOK_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(N8N_WEBHOOK_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function buildN8nWebhookPayload(params: {
  project?: Partial<VideoProject> | null;
  clips: Array<Partial<GeneratedClip>>;
  privacyStatus?: PrivacyStatus;
}): N8nWebhookPayload {
  const privacy: PrivacyStatus =
    params.privacyStatus === 'private' ||
    params.privacyStatus === 'unlisted' ||
    params.privacyStatus === 'public'
      ? params.privacyStatus
      : 'public';

  const mappedClips: N8nWebhookClipPayload[] = (Array.isArray(params.clips) ? params.clips : []).map(
    (clip) => ({
      title: String(clip.title || 'Untitled Short #Shorts').trim(),
      description: String(clip.description || ''),
      hashtags: Array.isArray(clip.hashtags)
        ? clip.hashtags.map((t) => String(t || '').trim()).filter(Boolean)
        : ['#Shorts'],
      startTime: Number(clip.startTime) || 0,
      endTime: Number(clip.endTime) || 30,
      hookOverlay: String(clip.hookOverlay || ''),
      captions: Array.isArray(clip.captions)
        ? clip.captions.map((c) => ({
            start: Number(c.start) || 0,
            end: Number(c.end) || 0,
            text: String(c.text || ''),
            ...(c.highlightWord ? { highlightWord: String(c.highlightWord) } : {}),
          }))
        : [],
    })
  );

  return {
    youtubeUrl: String(params.project?.youtubeUrl || ''),
    videoId: String(params.project?.youtubeVideoId || ''),
    title: String(params.project?.title || mappedClips[0]?.title || 'ClipPulse AI Project'),
    privacyStatus: privacy,
    clips: mappedClips,
  };
}

export async function sendClipsToN8nWebhook(params: {
  webhookUrl: string;
  project?: Partial<VideoProject> | null;
  clips: GeneratedClip[];
  privacyStatus?: PrivacyStatus;
}): Promise<N8nDispatchResult> {
  const isProd = typeof window !== 'undefined' && !['localhost', '127.0.0.1'].includes(window.location.hostname);
  const check = validateN8nWebhookUrl(params.webhookUrl, { isProd });
  if (!check.valid || !check.normalizedUrl) {
    throw new Error(check.error || 'Invalid n8n Webhook URL.');
  }
  if (!Array.isArray(params.clips) || params.clips.length === 0) {
    throw new Error('Generate or select at least one AI clip before sending to n8n.');
  }

  const res = await fetch('/api/automation/n8n-webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      webhookUrl: check.normalizedUrl,
      project: params.project
        ? {
            id: params.project.id,
            title: params.project.title,
            youtubeUrl: params.project.youtubeUrl,
            youtubeVideoId: params.project.youtubeVideoId,
          }
        : null,
      clips: params.clips,
      privacyStatus: params.privacyStatus || 'public',
    }),
  });

  const data = (await res.json().catch(() => ({}))) as Partial<N8nDispatchResult> & {
    error?: string;
  };
  if (!res.ok || data.ok === false) {
    throw new Error(
      data.error || `n8n webhook dispatch failed (HTTP ${data.status || res.status}).`
    );
  }

  return {
    ok: true,
    status: Number(data.status || res.status),
    clipsSent: Number(data.clipsSent ?? params.clips.length),
    responsePreview: data.responsePreview,
  };
}
