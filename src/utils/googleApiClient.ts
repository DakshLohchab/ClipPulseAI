import { resumeVideoUpload } from './resumableUpload';
import firebaseConfig from '../../firebase-applet-config.json';
import type { DriveFileItem, PrivacyStatus } from '../types/studio';
import {
  buildYouTubePublishPayload,
  hasYouTubeUploadScope,
  normalizeUploadVideoMimeType,
} from './studioLogic';
import type { RenderProgressEvent } from './renderProgress';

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
          ? `Sending "${sourceLabel}" from Google Drive via 4 MB YouTube chunks.`
          : 'Sending verified 4 MB resumable chunks directly to YouTube.',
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
  if (options?.signal?.aborted) {
    throw new DOMException('Google Drive upload cancelled.', 'AbortError');
  }
  const cleanMime = (mimeType || blob.type || 'video/mp4').split(';')[0].trim();
  const boundary = `clippulse_mp4_${Date.now().toString(36)}`;
  const metadataPart =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify({ name: fileName.trim().slice(0, 140), mimeType: cleanMime })}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${cleanMime}\r\n\r\n`;
  const closingPart = `\r\n--${boundary}--\r\n`;
  const multipartBlob = new Blob([metadataPart, blob, closingPart], {
    type: `multipart/related; boundary=${boundary}`,
  });

  return await new Promise<DriveFileItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,modifiedTime'
    );
    xhr.timeout = 95000;
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('Content-Type', `multipart/related; boundary=${boundary}`);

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
      const total = ev.lengthComputable && ev.total > 0 ? ev.total : multipartBlob.size;
      const loaded = Math.min(total, ev.loaded);
      const pct = total > 0 ? Math.max(1, Math.min(99, Math.round((loaded / total) * 100))) : 50;
      options?.onProgress?.({
        percent: pct,
        loadedBytes: Math.min(blob.size, Math.round((blob.size * pct) / 100)),
        totalBytes: blob.size,
      });
    };

    xhr.onload = () => {
      cleanup();
      let data: DriveFileItem & { error?: { message?: string } } = {} as DriveFileItem & {
        error?: { message?: string };
      };
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        // ignore
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        options?.onProgress?.({ percent: 100, loadedBytes: blob.size, totalBytes: blob.size });
        resolve(data);
      } else if (xhr.status === 401) {
        reject(new Error('Your Google Drive session expired. Click "Connect Google Drive" again and retry.'));
      } else {
        reject(new Error(data?.error?.message || `Failed to save MP4 to Google Drive (HTTP ${xhr.status}).`));
      }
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

    options?.onProgress?.({ percent: 2, loadedBytes: 0, totalBytes: blob.size });
    xhr.send(multipartBlob);
  });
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
  signal?: AbortSignal
): Promise<{ blob: Blob; mimeType: string }> {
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
      45000,
      'MP4 conversion',
      signal
    );
    if (!res.ok) {
      return { blob: inputBlob, mimeType: baseMime || 'video/webm' };
    }
    onProgressEvent?.({
      phase: 'encoding',
      phasePercent: 85,
      stageLabel: 'Verifying MP4 stream…',
      detailText: 'Finalizing encoded video file.',
    });
    const mp4Blob = await res.blob();
    if (!mp4Blob || mp4Blob.size < 200) {
      return { blob: inputBlob, mimeType: baseMime || 'video/webm' };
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
    return { blob: inputBlob, mimeType: baseMime || 'video/webm' };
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
    throw new Error(msg || `Failed to delete file from Google Drive (HTTP ${res.status}).`);
  }
}
