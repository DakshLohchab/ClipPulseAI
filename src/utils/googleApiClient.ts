import { DRIVE_CHUNK_BYTES, resumeVideoUpload } from './resumableUpload';
import firebaseConfig from '../../firebase-applet-config.json';
import { clearDriveToken, clearYouTubeToken } from '../lib/firebase';
import type { DriveFileItem, PrivacyStatus } from '../types/studio';
import {
  buildYouTubePublishPayload,
  hasYouTubeUploadScope,
  normalizeUploadVideoMimeType,
} from './studioLogic';
import type { RenderProgressEvent } from './renderProgress';

export class ServerRelayNotFoundError extends Error {
  readonly status = 404;
  constructor(message = 'Server Drive-to-YouTube relay endpoint not found.') {
    super(message);
    this.name = 'ServerRelayNotFoundError';
  }
}

export const OAUTH_GCP_PROJECT_ID = firebaseConfig.projectId || 'gen-lang-client-0353381833';
export const YOUTUBE_API_ENABLE_URL = `https://console.cloud.google.com/apis/library/youtube.googleapis.com?project=${encodeURIComponent(
  OAUTH_GCP_PROJECT_ID
)}`;

export interface YouTubeChannelVerification {
  channelId: string;
  channelTitle: string;
  customUrl: string;
  thumbnailUrl: string;
  hasUploadScope: boolean;
}

export interface DirectYouTubeUploadResult {
  mode: 'youtube';
  uploadedToYouTube: true;
  status: 'published' | 'scheduled';
  youtubeVideoId: string;
  requestLog: string;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  stepLabel: string,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new DOMException(`${stepLabel} cancelled.`, 'AbortError');
  }
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw new DOMException(`${stepLabel} cancelled.`, 'AbortError');
      }
      throw new Error(`${stepLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Please retry.`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export function formatYouTubeClientError(status: number, rawBody: string, stepLabel: string): string {
  let reason = '';
  let parsedMsg = '';
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    reason = parsed?.error?.errors?.[0]?.reason || '';
    parsedMsg = parsed?.error?.message || parsed?.error?.errors?.[0]?.message || '';
  } catch {
    parsedMsg = rawBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  if (status === 401 || reason === 'authError') {
    return 'Your YouTube Google session expired. Click "Connect YouTube" again and retry.';
  }
  if (reason === 'accessNotConfigured' || /has not been used in project|not enabled/i.test(parsedMsg)) {
    return `YouTube Data API v3 is not enabled on this app's Google Cloud project (${OAUTH_GCP_PROJECT_ID}). Switch the top Google Cloud project dropdown to "${OAUTH_GCP_PROJECT_ID}", enable YouTube Data API v3 there, wait 30 seconds, and click Connect YouTube again.`;
  }
  if (reason === 'youtubeSignupRequired') {
    return 'The selected Google account does not have a YouTube channel yet. Pick the Google account that owns your YouTube channel when connecting.';
  }
  if (reason === 'insufficientPermissions' || /insufficient.*scope/i.test(parsedMsg)) {
    return 'YouTube upload permission was not granted on the Google consent screen. Click "Connect YouTube" and check ALL YouTube permission boxes.';
  }
  if (reason === 'uploadLimitExceeded' || /exceeded the number of videos/i.test(parsedMsg)) {
    return 'Your YouTube channel has reached its daily upload limit. Try again later or verify your channel in YouTube Studio.';
  }
  return parsedMsg
    ? `YouTube ${stepLabel} failed (HTTP ${status}): ${parsedMsg.slice(0, 260)}`
    : `YouTube ${stepLabel} failed (HTTP ${status}).`;
}

/**
 * Verifies the user's YouTube OAuth access token directly against Google's CORS-enabled APIs
 * (avoids Cloud Run Authorization header interception and reverse-proxy custom header stripping).
 */
export async function verifyYouTubeChannelAccess(
  accessToken: string
): Promise<YouTubeChannelVerification> {
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw new Error('No YouTube OAuth access token was received from Google sign-in. Please retry.');
  }

  // 1. Check granted scopes via Google OAuth2 tokeninfo (non-blocking 5s timeout)
  let hasUploadScope: boolean | null = null;
  try {
    const tiRes = await fetchWithTimeout(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(cleanToken)}`,
      { method: 'GET' },
      5000,
      'YouTube scope verification'
    );
    if (tiRes.ok) {
      const tiJson = (await tiRes.json().catch(() => ({}))) as { scope?: string };
      hasUploadScope = hasYouTubeUploadScope(tiJson.scope);
    }
  } catch {
    // Proceed to channel check if tokeninfo is transiently unavailable
  }

  if (hasUploadScope === false) {
    throw new Error(
      'YouTube upload permission (youtube.upload) was not checked on the Google consent screen. Click "Connect YouTube" and check ALL YouTube permission boxes.'
    );
  }

  // 2. Verify connected channel directly against YouTube Data API v3
  const chRes = await fetchWithTimeout(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${cleanToken}` },
    },
    12000,
    'YouTube channel lookup'
  );
  const rawText = await chRes.text();

  if (!chRes.ok) {
    // If youtube.upload scope IS confirmed granted and only readonly listing lacked permission,
    // allow direct uploads without blocking the user.
    let reason = '';
    try {
      const parsed = JSON.parse(rawText) as { error?: { errors?: Array<{ reason?: string }> } };
      reason = parsed?.error?.errors?.[0]?.reason || '';
    } catch {
      // ignore
    }
    if (hasUploadScope === true && reason === 'insufficientPermissions') {
      return {
        channelId: '',
        channelTitle: 'Connected YouTube Channel',
        customUrl: '',
        thumbnailUrl: '',
        hasUploadScope: true,
      };
    }
    throw new Error(formatYouTubeClientError(chRes.status, rawText, 'channel verification'));
  }

  let data: {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: { default?: { url?: string } };
      };
    }>;
  } = {};
  try {
    data = JSON.parse(rawText);
  } catch {
    // ignore
  }

  const ch = data.items?.[0];
  if (!ch?.id) {
    throw new Error(
      'No YouTube channel was found on the selected Google account. Pick the Google account or Brand Account that owns your YouTube channel.'
    );
  }

  return {
    channelId: ch.id,
    channelTitle: ch.snippet?.title || 'Connected YouTube Channel',
    customUrl: ch.snippet?.customUrl || '',
    thumbnailUrl: ch.snippet?.thumbnails?.default?.url || '',
    hasUploadScope: hasUploadScope ?? true,
  };
}

// Start once via the same-origin proxy. Send binary chunks and query the same session after interruptions.
export async function uploadShortToYouTubeDirect(params: {
  accessToken: string;
  title: string;
  description: string;
  hashtags: string[];
  privacyStatus: PrivacyStatus;
  scheduledFor?: string;
  renderedBlob: Blob;
  videoMimeType?: string;
  signal?: AbortSignal;
  phasePercentStart?: number;
  sourceLabel?: string;
  onProgress?: (stage: string) => void;
  onProgressEvent?: (ev: RenderProgressEvent) => void;
}): Promise<DirectYouTubeUploadResult> {
  const {
    accessToken,
    title,
    description,
    hashtags,
    privacyStatus,
    scheduledFor,
    renderedBlob,
    signal,
    phasePercentStart = 0,
    sourceLabel,
    onProgress,
    onProgressEvent,
  } = params;

  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw new Error('YouTube OAuth access token is missing. Click "Connect YouTube" first.');
  }
  if (!renderedBlob || renderedBlob.size < 100) {
    throw new Error('Rendered 9:16 video was empty. Please retry rendering.');
  }
  if (signal?.aborted) {
    throw new DOMException('YouTube upload cancelled.', 'AbortError');
  }

  const mapPhasePct = (rawPct: number) => {
    const start = Math.max(0, Math.min(80, phasePercentStart));
    return Math.min(100, Math.round(start + ((100 - start) * Math.max(0, Math.min(100, rawPct))) / 100));
  };

  const safeMime = normalizeUploadVideoMimeType(params.videoMimeType || renderedBlob.type);
  const payload = buildYouTubePublishPayload(
    { title, description, hashtags },
    { privacyStatus, scheduledFor }
  );
  if (scheduledFor && !(Date.parse(scheduledFor) > Date.now())) {
    throw new Error('The scheduled time has passed. Choose a future time.');
  }
  onProgress?.('Opening YouTube upload session…');
  onProgressEvent?.({
    phase: 'uploading',
    phasePercent: mapPhasePct(6),
    stageLabel: 'Opening YouTube upload session…',
    detailText: sourceLabel
      ? `Transferring ${sourceLabel} from Drive (${(renderedBlob.size / (1024 * 1024)).toFixed(2)} MB)`
      : `Preparing ${(renderedBlob.size / (1024 * 1024)).toFixed(2)} MB resumable transfer`,
    bytesUploaded: 0,
    bytesTotal: renderedBlob.size,
  });
  const headers = { 'X-Google-Access-Token': cleanToken };
  const init = await fetchWithTimeout(
    '/api/youtube/publish/init',
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        hashtags,
        privacyStatus,
        scheduledFor,
        videoSize: renderedBlob.size,
        videoMimeType: safeMime,
      }),
    },
    30000,
    'YouTube upload setup',
    signal
  );
  const session = await init.json().catch(() => null);
  if (!init.ok || session?.mode !== 'youtube' || !session.uploadSessionUrl) {
    if (init.status === 401) throw new Error('YouTube session expired. Reconnect YouTube.');
    throw new Error(session?.error || 'Could not open a YouTube upload session. Reconnect YouTube and check the server configuration.');
  }

  const youtubeVideoId = await resumeVideoUpload(
    renderedBlob,
    (range, body) =>
      fetchWithTimeout(
        '/api/youtube/publish/upload',
        {
          method: 'POST',
          headers: {
            ...headers,
            'Content-Type': 'application/octet-stream',
            'X-Video-Mime-Type': safeMime,
            'X-Upload-Session-Url': session.uploadSessionUrl,
            'X-Upload-Range': range,
          },
          body,
        },
        100000,
        'YouTube upload',
        signal
      ),
    (percent) => {
      onProgress?.(`Uploading to YouTube · ${percent}%`);
      onProgressEvent?.({
        phase: 'uploading',
        phasePercent: mapPhasePct(Math.max(8, percent)),
        stageLabel: sourceLabel
          ? `Uploading Drive MP4 to YouTube (${percent}%)`
          : `Uploading 9:16 Short to YouTube (${percent}%)`,
        detailText: sourceLabel
          ? `Sending "${sourceLabel}" from Google Drive via 1 MB YouTube chunks.`
          : 'Sending verified 1 MB resumable chunks directly to YouTube.',
        bytesUploaded: Math.round((renderedBlob.size * percent) / 100),
        bytesTotal: renderedBlob.size,
      });
    }
  );
  return {
    mode: 'youtube',
    uploadedToYouTube: true,
    status: scheduledFor ? 'scheduled' : 'published',
    youtubeVideoId,
    requestLog: JSON.stringify({
      mode: 'youtube_resumable', youtubeVideoId, bytesUploaded: renderedBlob.size,
      mimeType: safeMime, payload: payload.body,
    }, null, 2),
  };
}

export async function transferDriveFileToYouTubeViaServer(params: {
  youtubeAccessToken: string;
  driveAccessToken?: string | null;
  driveFileId: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus: PrivacyStatus;
  scheduledFor?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  fileName?: string;
  signal?: AbortSignal;
  phasePercentStart?: number;
  onProgress?: (stage: string) => void;
  onProgressEvent?: (ev: RenderProgressEvent) => void;
}): Promise<DirectYouTubeUploadResult> {
  const {
    youtubeAccessToken,
    driveAccessToken,
    driveFileId,
    title,
    description,
    tags,
    privacyStatus,
    scheduledFor,
    mimeType,
    fileSizeBytes,
    fileName,
    signal,
    phasePercentStart = 0,
    onProgress,
    onProgressEvent,
  } = params;

  const cleanYtToken = String(youtubeAccessToken || '').trim();
  if (!cleanYtToken) {
    throw new Error('YouTube OAuth access token is missing. Click "Connect YouTube" first.');
  }
  const cleanDriveToken = String(driveAccessToken || '').trim();
  if (scheduledFor && !(Date.parse(scheduledFor) > Date.now())) {
    throw new Error('The scheduled time has passed. Choose a future time.');
  }
  if (signal?.aborted) {
    throw new DOMException('Drive-to-YouTube upload cancelled.', 'AbortError');
  }

  const mapPhasePct = (rawPct: number) => {
    const start = Math.max(0, Math.min(80, phasePercentStart));
    return Math.min(
      100,
      Math.round(start + ((100 - start) * Math.max(0, Math.min(100, rawPct))) / 100)
    );
  };

  onProgress?.('Streaming Drive file directly to YouTube...');
  onProgressEvent?.({
    phase: 'uploading',
    phasePercent: mapPhasePct(4),
    stageLabel: 'Connecting Drive -> YouTube relay...',
    detailText: fileName
      ? `Streaming "${fileName}" directly between Google servers.`
      : 'Opening server-side Drive -> YouTube resumable transfer.',
    bytesUploaded: 0,
    bytesTotal: fileSizeBytes,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Google-Access-Token': cleanYtToken,
  };
  if (cleanDriveToken) {
    headers['X-Drive-Access-Token'] = cleanDriveToken;
  }

  const res = await fetch('/api/drive/to-youtube', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      driveFileId,
      title,
      description,
      tags,
      privacyStatus,
      scheduledFor,
      mimeType,
    }),
    signal,
  });

  if (res.status === 404) {
    throw new ServerRelayNotFoundError();
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let errMsg = '';
    try {
      errMsg = (JSON.parse(raw) as { error?: string }).error || '';
    } catch {
      errMsg = raw.slice(0, 240);
    }
    if (res.status === 401) {
      if (/drive/i.test(errMsg)) {
        clearDriveToken();
      } else {
        clearYouTubeToken();
      }
    }
    throw new Error(errMsg || `Drive-to-YouTube relay failed (HTTP ${res.status}).`);
  }

  if (!res.body || typeof res.body.getReader !== 'function') {
    throw new Error('Server relay response did not provide a readable event stream.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  type RelayDonePayload = {
    youtubeVideoId: string;
    youtubeShortUrl?: string;
    bytesUploaded?: number;
    bytesTotal?: number;
  };
  const state: { donePayload: RelayDonePayload | null } = { donePayload: null };

  const processEventBlock = (block: string) => {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    const rawJson = dataLines.join('\n');
    let evt: {
      type?: string;
      phase?: string;
      phasePercent?: number;
      bytesUploaded?: number;
      bytesTotal?: number;
      message?: string;
      youtubeVideoId?: string;
      youtubeShortUrl?: string;
      status?: number;
      error?: string;
    } | null = null;
    try {
      evt = JSON.parse(rawJson);
    } catch {
      return;
    }
    if (!evt) return;

    if (evt.type === 'progress') {
      const pct = Number.isFinite(evt.phasePercent) ? Number(evt.phasePercent) : 0;
      const msg = evt.message || `Uploading to YouTube · ${pct}%`;
      onProgress?.(msg);
      onProgressEvent?.({
        phase: 'uploading',
        phasePercent: mapPhasePct(Math.max(4, pct)),
        stageLabel: msg,
        detailText: fileName
          ? `Server relay streaming "${fileName}" to YouTube.`
          : 'Streaming 4 MB chunks directly from Google Drive to YouTube.',
        bytesUploaded: evt.bytesUploaded,
        bytesTotal: evt.bytesTotal ?? fileSizeBytes,
      });
    } else if (evt.type === 'error') {
      const msg = evt.error || `Drive-to-YouTube relay error (HTTP ${evt.status || 500}).`;
      if (evt.status === 401) {
        if (/drive/i.test(msg)) {
          clearDriveToken();
        } else {
          clearYouTubeToken();
        }
      }
      throw new Error(msg);
    } else if (evt.type === 'done' && evt.youtubeVideoId) {
      state.donePayload = {
        youtubeVideoId: evt.youtubeVideoId,
        youtubeShortUrl: evt.youtubeShortUrl,
        bytesUploaded: evt.bytesUploaded,
        bytesTotal: evt.bytesTotal ?? fileSizeBytes,
      };
    }
  };

  try {
    while (true) {
      if (signal?.aborted) {
        void reader.cancel().catch(() => {});
        throw new DOMException('Drive-to-YouTube upload cancelled.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';
        for (const part of parts) {
          if (part.trim()) processEventBlock(part);
        }
      }
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          processEventBlock(buffer);
        }
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const finalDone = state.donePayload;
  if (!finalDone) {
    throw new Error('Drive-to-YouTube upload stream ended before YouTube confirmed completion.');
  }

  onProgressEvent?.({
    phase: 'uploading',
    phasePercent: 100,
    stageLabel: 'YouTube upload complete',
    detailText: `Video ID: ${finalDone.youtubeVideoId}`,
    bytesUploaded: finalDone.bytesUploaded ?? finalDone.bytesTotal ?? fileSizeBytes,
    bytesTotal: finalDone.bytesTotal ?? fileSizeBytes,
  });

  const safeMime = normalizeUploadVideoMimeType(mimeType);
  const payload = buildYouTubePublishPayload(
    { title, description, hashtags: tags },
    { privacyStatus, scheduledFor }
  );
  return {
    mode: 'youtube',
    uploadedToYouTube: true,
    status: scheduledFor ? 'scheduled' : 'published',
    youtubeVideoId: finalDone.youtubeVideoId,
    requestLog: JSON.stringify(
      {
        mode: 'server_drive_to_youtube_sse',
        youtubeVideoId: finalDone.youtubeVideoId,
        youtubeShortUrl: finalDone.youtubeShortUrl,
        bytesUploaded: finalDone.bytesUploaded,
        bytesTotal: finalDone.bytesTotal,
        mimeType: safeMime,
        payload: payload.body,
      },
      null,
      2
    ),
  };
}

/**
 * Direct browser Google Drive API helpers (per Google Workspace React SPA pattern — zero proxy header issues).
 */
export async function listDriveFilesDirect(accessToken: string): Promise<DriveFileItem[]> {
  const q = encodeURIComponent(
    "trashed = false and (mimeType contains 'video/' or fileExtension = 'mp4' or fileExtension = 'webm' or fileExtension = 'mov' or mimeType = 'application/json' or mimeType = 'text/plain' or name contains 'ClipPulse')"
  );
  const fields = encodeURIComponent(
    'files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink)'
  );
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files?pageSize=30&orderBy=modifiedTime%20desc&q=${q}&fields=${fields}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    15000,
    'Google Drive file list'
  );
  const rawText = await res.text();
  let data: { files?: DriveFileItem[]; error?: { message?: string } } = {};
  try {
    data = JSON.parse(rawText);
  } catch {
    // ignore
  }
  if (!res.ok) {
    if (res.status === 401) {
      clearDriveToken();
      throw new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.');
    }
    throw new Error(data?.error?.message || `Unable to list Google Drive files (HTTP ${res.status}).`);
  }
  return Array.isArray(data.files) ? data.files : [];
}

export async function uploadDriveFileDirect(
  accessToken: string,
  fileName: string,
  content: string,
  mimeType = 'text/plain'
): Promise<DriveFileItem> {
  const boundary = `clippulse_drive_${Date.now().toString(36)}`;
  const metadata = JSON.stringify({
    name: fileName.trim().slice(0, 120),
    mimeType,
  });
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    `Content-Type: ${mimeType}; charset=UTF-8`,
    '',
    content,
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetchWithTimeout(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
    20000,
    'Google Drive upload'
  );
  const rawText = await res.text();
  let data: DriveFileItem & { error?: { message?: string } } = {} as DriveFileItem & {
    error?: { message?: string };
  };
  try {
    data = JSON.parse(rawText);
  } catch {
    // ignore
  }
  if (!res.ok) {
    if (res.status === 401) {
      clearDriveToken();
      throw new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.');
    }
    throw new Error(data?.error?.message || `Failed to save file to Google Drive (HTTP ${res.status}).`);
  }
  return data;
}

export async function uploadDriveBinaryFileDirect(
  accessToken: string,
  fileName: string,
  blob: Blob,
  mimeType = 'video/mp4',
  options?: {
    signal?: AbortSignal;
    onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void;
  }
): Promise<DriveFileItem> {
  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw new Error('Google Drive OAuth access token is missing. Click "Connect Google Drive" first.');
  }
  if (options?.signal?.aborted) {
    throw new DOMException('Google Drive upload cancelled.', 'AbortError');
  }
  if (!blob || blob.size <= 0) {
    throw new Error('Cannot upload an empty video file to Google Drive.');
  }
  const cleanMime = (mimeType || blob.type || 'video/mp4').split(';')[0].trim() || 'video/mp4';
  const safeName = fileName.trim().slice(0, 140) || 'ClipPulse_Short.mp4';

  options?.onProgress?.({ percent: 2, loadedBytes: 0, totalBytes: blob.size });

  // 1. Initiate Google Drive resumable upload session via same-origin server proxy
  const initRes = await fetchWithTimeout(
    '/api/drive/upload/init',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Google-Access-Token': cleanToken,
      },
      body: JSON.stringify({
        fileName: safeName,
        mimeType: cleanMime,
        fileSize: blob.size,
      }),
    },
    25000,
    'Google Drive upload setup',
    options?.signal
  );

  if (initRes.status === 401) {
    clearDriveToken();
    throw new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.');
  }

  const initJson = (await initRes.json().catch(() => null)) as {
    uploadSessionUrl?: string;
    error?: string;
  } | null;

  if (!initRes.ok || !initJson?.uploadSessionUrl) {
    throw new Error(
      initJson?.error || `Failed to start Google Drive upload session (HTTP ${initRes.status}).`
    );
  }

  const uploadSessionUrl = initJson.uploadSessionUrl;

  // 2. Upload 2 MiB chunks through same-origin /api/drive/upload/chunk (avoids browser CORS/308 failures)
  let offset = 0;
  let stalledAttempts = 0;

  while (offset < blob.size) {
    if (options?.signal?.aborted) {
      throw new DOMException('Google Drive upload cancelled.', 'AbortError');
    }
    const end = Math.min(offset + DRIVE_CHUNK_BYTES, blob.size);
    const chunk = blob.slice(offset, end);
    const contentRange = `bytes ${offset}-${end - 1}/${blob.size}`;

    const chunkResult = await new Promise<
      { done: true; file: DriveFileItem } | { done: false; nextOffset: number }
    >((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/drive/upload/chunk');
      xhr.timeout = 95000;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Google-Access-Token', cleanToken);
      xhr.setRequestHeader('X-Upload-Session-Url', uploadSessionUrl);
      xhr.setRequestHeader('X-Upload-Range', contentRange);
      xhr.setRequestHeader('X-Video-Mime-Type', cleanMime);

      const onAbort = () => {
        try {
          xhr.abort();
        } catch {
          // ignore
        }
        reject(new DOMException('Google Drive upload cancelled.', 'AbortError'));
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        options?.signal?.removeEventListener('abort', onAbort);
      };

      xhr.upload.onprogress = (ev) => {
        const chunkLoaded = ev.lengthComputable && ev.total > 0 ? ev.loaded : chunk.size;
        const totalLoaded = Math.min(blob.size, offset + chunkLoaded);
        const pct = Math.max(2, Math.min(99, Math.round((totalLoaded / blob.size) * 100)));
        options?.onProgress?.({
          percent: pct,
          loadedBytes: totalLoaded,
          totalBytes: blob.size,
        });
      };

      xhr.onload = () => {
        cleanup();
        let data: {
          done?: boolean;
          nextOffset?: number;
          file?: DriveFileItem;
          error?: string;
        } = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch {
          // non-JSON response
        }

        if (xhr.status === 401) {
          clearDriveToken();
          reject(
            new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.')
          );
          return;
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          if (data.done === true && data.file) {
            options?.onProgress?.({
              percent: 100,
              loadedBytes: blob.size,
              totalBytes: blob.size,
            });
            resolve({ done: true, file: data.file });
            return;
          }
          if (data.done === false && typeof data.nextOffset === 'number') {
            resolve({ done: false, nextOffset: data.nextOffset });
            return;
          }
          reject(new Error(data.error || 'Google Drive upload proxy returned an invalid chunk response.'));
          return;
        }

        reject(
          new Error(data.error || `Failed to save MP4 to Google Drive (HTTP ${xhr.status}).`)
        );
      };

      xhr.onerror = () => {
        cleanup();
        reject(new Error('Network error while uploading MP4 to Google Drive.'));
      };

      xhr.ontimeout = () => {
        cleanup();
        reject(new Error('Google Drive MP4 upload timed out after 95s. Please retry.'));
      };

      xhr.onabort = () => {
        cleanup();
        reject(new DOMException('Google Drive upload cancelled.', 'AbortError'));
      };

      xhr.send(chunk);
    });

    if (chunkResult.done) {
      return chunkResult.file;
    }

    const nextOffset = chunkResult.nextOffset;
    if (
      !Number.isSafeInteger(nextOffset) ||
      nextOffset < offset ||
      nextOffset > end ||
      nextOffset >= blob.size
    ) {
      throw new Error('Google Drive upload proxy returned an unconfirmed byte offset.');
    }

    if (nextOffset === offset) {
      stalledAttempts += 1;
      if (stalledAttempts > 3) {
        throw new Error('Google Drive upload stalled without advancing confirmed bytes. Please retry.');
      }
      continue;
    }

    stalledAttempts = 0;
    offset = nextOffset;
    options?.onProgress?.({
      percent: Math.max(2, Math.min(99, Math.round((offset / blob.size) * 100))),
      loadedBytes: offset,
      totalBytes: blob.size,
    });
  }

  throw new Error('Google Drive upload ended unexpectedly without confirming file metadata.');
}

export async function downloadDriveFileBlobDirect(
  accessToken: string,
  fileId: string,
  options?: {
    signal?: AbortSignal;
    onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void;
  }
): Promise<Blob> {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    90000,
    'Google Drive video download',
    options?.signal
  );
  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    let msg = '';
    try {
      msg = (JSON.parse(rawText) as { error?: { message?: string } })?.error?.message || '';
    } catch {
      msg = rawText.slice(0, 200);
    }
    if (res.status === 401) {
      clearDriveToken();
      throw new Error('Your Google Drive session expired. Reconnect Google Drive and retry.');
    }
    throw new Error(msg || `Unable to download video from Google Drive (HTTP ${res.status}).`);
  }

  const totalBytes = Number(res.headers.get('Content-Length') || 0);
  const contentType = res.headers.get('Content-Type') || 'video/mp4';
  if (!res.body || typeof res.body.getReader !== 'function') {
    const blob = await res.blob();
    options?.onProgress?.({ percent: 100, loadedBytes: blob.size, totalBytes: blob.size });
    return blob;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;
  while (true) {
    if (options?.signal?.aborted) {
      void reader.cancel().catch(() => {});
      throw new DOMException('Google Drive download cancelled.', 'AbortError');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loadedBytes += value.byteLength;
      const pct =
        totalBytes > 0
          ? Math.max(5, Math.min(98, Math.round((loadedBytes / totalBytes) * 100)))
          : 55;
      options?.onProgress?.({ percent: pct, loadedBytes, totalBytes: totalBytes || loadedBytes });
    }
  }
  const finalBlob = new Blob(chunks as BlobPart[], { type: contentType });
  options?.onProgress?.({
    percent: 100,
    loadedBytes: finalBlob.size,
    totalBytes: finalBlob.size,
  });
  return finalBlob;
}

export async function transcodeVideoToMp4(
  inputBlob: Blob,
  onProgress?: (stage: string) => void,
  onProgressEvent?: (ev: RenderProgressEvent) => void,
  signal?: AbortSignal,
  onWarning?: (warning: string) => void
): Promise<{ blob: Blob; mimeType: string; warning?: string }> {
  if (signal?.aborted) {
    throw new DOMException('Render cancelled.', 'AbortError');
  }
  const baseMime = (inputBlob.type || 'video/webm').split(';')[0].trim().toLowerCase();
  if (baseMime === 'video/mp4') {
    onProgressEvent?.({
      phase: 'encoding',
      phasePercent: 100,
      stageLabel: 'Finalized H.264 MP4 container',
      detailText: `${(inputBlob.size / (1024 * 1024)).toFixed(2)} MB ready.`,
    });
    return { blob: inputBlob, mimeType: 'video/mp4' };
  }
  try {
    onProgress?.('Converting rendered clip to universal H.264 .mp4...');
    onProgressEvent?.({
      phase: 'encoding',
      phasePercent: 30,
      stageLabel: 'Encoding universal H.264 MP4…',
      detailText: 'Muxing 9:16 vertical video and ducked audio into .mp4',
    });
    const res = await fetchWithTimeout(
      '/api/video/transcode-mp4',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: inputBlob,
      },
      105000,
      'MP4 conversion',
      signal
    );
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      let errMsg = '';
      try {
        errMsg = (JSON.parse(errBody) as { error?: string }).error || '';
      } catch {
        errMsg = errBody.slice(0, 140);
      }
      const warning = errMsg
        ? `MP4 transcode skipped (${errMsg}); kept original WebM recording.`
        : `MP4 transcode returned HTTP ${res.status}; kept original WebM recording.`;
      onWarning?.(warning);
      return { blob: inputBlob, mimeType: baseMime || 'video/webm', warning };
    }
    onProgressEvent?.({
      phase: 'encoding',
      phasePercent: 85,
      stageLabel: 'Verifying MP4 stream…',
      detailText: 'Finalizing encoded video file.',
    });
    const mp4Blob = await res.blob();
    if (!mp4Blob || mp4Blob.size < 200) {
      const warning = 'MP4 transcode returned an empty stream; kept original WebM recording.';
      onWarning?.(warning);
      return { blob: inputBlob, mimeType: baseMime || 'video/webm', warning };
    }
    onProgressEvent?.({
      phase: 'encoding',
      phasePercent: 100,
      stageLabel: 'H.264 MP4 ready',
      detailText: `${(mp4Blob.size / (1024 * 1024)).toFixed(2)} MB encoded cleanly.`,
    });
    return {
      blob: new Blob([mp4Blob], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
    };
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new DOMException('Render cancelled.', 'AbortError');
    }
    const warning =
      err instanceof Error
        ? `MP4 transcode unavailable (${err.message}); kept original WebM recording.`
        : 'MP4 transcode unavailable; kept original WebM recording.';
    onWarning?.(warning);
    return { blob: inputBlob, mimeType: baseMime || 'video/webm', warning };
  }
}

export async function deleteDriveFileDirect(accessToken: string, fileId: string): Promise<void> {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    15000,
    'Google Drive delete'
  );
  if (!res.ok) {
    const rawText = await res.text();
    let msg = '';
    try {
      msg = (JSON.parse(rawText) as { error?: { message?: string } })?.error?.message || '';
    } catch {
      msg = rawText.slice(0, 200);
    }
    if (res.status === 401) {
      clearDriveToken();
      throw new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.');
    }
    throw new Error(msg || `Failed to delete file from Google Drive (HTTP ${res.status}).`);
  }
}
