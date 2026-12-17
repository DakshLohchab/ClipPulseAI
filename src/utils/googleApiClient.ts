import firebaseConfig from '../../firebase-applet-config.json';
import type { DriveFileItem, PrivacyStatus } from '../types/studio';
import {
  buildYouTubePublishPayload,
  hasYouTubeUploadScope,
  normalizeUploadVideoMimeType,
} from './studioLogic';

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
  stepLabel: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`${stepLabel} timed out after ${Math.round(timeoutMs / 1000)}s. Please retry.`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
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

async function blobToBase64Client(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Failed to encode rendered video for fallback upload.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Uploads a rendered 9:16 video directly from the browser to YouTube Data API v3
 * via single-request multipart/related upload (full CORS, zero proxy header issues).
 * Automatically falls back to JSON-body server upload only if browser network/CORS fails.
 */
export async function uploadShortToYouTubeDirect(params: {
  accessToken: string;
  title: string;
  description: string;
  hashtags: string[];
  privacyStatus: PrivacyStatus;
  scheduledFor?: string;
  renderedBlob: Blob;
  videoMimeType?: string;
  onProgress?: (stage: string) => void;
}): Promise<DirectYouTubeUploadResult> {
  const {
    accessToken,
    title,
    description,
    hashtags,
    privacyStatus,
    scheduledFor,
    renderedBlob,
    onProgress,
  } = params;

  const cleanToken = String(accessToken || '').trim();
  if (!cleanToken) {
    throw new Error('YouTube OAuth access token is missing. Click "Connect YouTube" first.');
  }
  if (!renderedBlob || renderedBlob.size < 100) {
    throw new Error('Rendered 9:16 video was empty. Please retry rendering.');
  }

  const safeMime = normalizeUploadVideoMimeType(params.videoMimeType || renderedBlob.type);
  const payload = buildYouTubePublishPayload(
    { title, description, hashtags },
    { privacyStatus, scheduledFor }
  );
  const sizeMb = (renderedBlob.size / (1024 * 1024)).toFixed(2);

  // Primary Path: Direct browser multipart/related upload to googleapis.com (1 request, raw binary Blob)
  onProgress?.(`Step 2/3 · Uploading ${sizeMb} MB 9:16 Short directly to YouTube...`);
  try {
    const boundary = `clippulse_yt_${Date.now().toString(36)}`;
    const metadataPart =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(payload.body)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${safeMime}\r\n\r\n`;
    const closingPart = `\r\n--${boundary}--\r\n`;
    const multipartBlob = new Blob([metadataPart, renderedBlob, closingPart], {
      type: `multipart/related; boundary=${boundary}`,
    });

    const uploadRes = await fetchWithTimeout(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBlob,
      },
      90000,
      'Direct YouTube upload'
    );

    const rawText = await uploadRes.text();
    let ytJson: { id?: string } = {};
    try {
      ytJson = JSON.parse(rawText);
    } catch {
      // non-JSON
    }

    if (!uploadRes.ok || !ytJson.id) {
      throw new Error(formatYouTubeClientError(uploadRes.status || 502, rawText, 'video upload'));
    }

    onProgress?.('Step 3/3 · Finalizing YouTube Short record...');
    const realId = String(ytJson.id);
    return {
      mode: 'youtube',
      uploadedToYouTube: true,
      status: scheduledFor ? 'scheduled' : 'published',
      youtubeVideoId: realId,
      requestLog: JSON.stringify(
        {
          mode: 'youtube_multipart_v3_direct_browser_uploaded',
          youtubeVideoId: realId,
          youtubeUrl: `https://www.youtube.com/shorts/${realId}`,
          studioUrl: `https://studio.youtube.com/video/${realId}/edit`,
          bytesUploaded: renderedBlob.size,
          mimeType: safeMime,
          payload: payload.body,
        },
        null,
        2
      ),
    };
  } catch (directErr) {
    // Only fall back to server JSON-body relay on browser network/CORS TypeError; rethrow real YouTube API errors
    if (!(directErr instanceof TypeError)) {
      throw directErr;
    }
  }

  // Fallback Path: Same-origin Express JSON POST (token inside JSON body — immune to proxy header stripping!)
  onProgress?.(`Step 3/3 · Relaying ${sizeMb} MB video through server fallback...`);
  const videoBase64 = await blobToBase64Client(renderedBlob);
  const fallbackRes = await fetchWithTimeout(
    '/api/youtube/publish',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accessToken: cleanToken,
        title,
        description,
        hashtags,
        privacyStatus,
        scheduledFor,
        videoBase64,
        videoMimeType: safeMime,
      }),
    },
    90000,
    'YouTube fallback upload'
  );
  const fbText = await fallbackRes.text();
  let fbData: { youtubeVideoId?: string; error?: string; requestLog?: string } = {};
  try {
    fbData = JSON.parse(fbText);
  } catch {
    // non-JSON
  }
  if (!fallbackRes.ok || !fbData.youtubeVideoId) {
    throw new Error(fbData.error || `YouTube upload failed (HTTP ${fallbackRes.status}).`);
  }
  return {
    mode: 'youtube',
    uploadedToYouTube: true,
    status: scheduledFor ? 'scheduled' : 'published',
    youtubeVideoId: String(fbData.youtubeVideoId),
    requestLog: String(fbData.requestLog || '{}'),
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
  mimeType = 'video/mp4'
): Promise<DriveFileItem> {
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

  const res = await fetchWithTimeout(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBlob,
    },
    90000,
    'Google Drive MP4 upload'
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
    throw new Error(data?.error?.message || `Failed to save MP4 to Google Drive (HTTP ${res.status}).`);
  }
  return data;
}

export async function downloadDriveFileBlobDirect(
  accessToken: string,
  fileId: string
): Promise<Blob> {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    },
    90000,
    'Google Drive video download'
  );
  if (!res.ok) {
    const rawText = await res.text().catch(() => '');
    let msg = '';
    try {
      msg = (JSON.parse(rawText) as { error?: { message?: string } })?.error?.message || '';
    } catch {
      msg = rawText.slice(0, 200);
    }
    throw new Error(msg || `Unable to download video from Google Drive (HTTP ${res.status}).`);
  }
  return await res.blob();
}

export async function transcodeVideoToMp4(
  inputBlob: Blob,
  onProgress?: (stage: string) => void
): Promise<{ blob: Blob; mimeType: string }> {
  const baseMime = (inputBlob.type || 'video/webm').split(';')[0].trim().toLowerCase();
  if (baseMime === 'video/mp4') {
    return { blob: inputBlob, mimeType: 'video/mp4' };
  }
  try {
    onProgress?.('Converting rendered clip to universal H.264 .mp4...');
    const res = await fetchWithTimeout(
      '/api/video/transcode-mp4',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: inputBlob,
      },
      45000,
      'MP4 conversion'
    );
    if (!res.ok) {
      return { blob: inputBlob, mimeType: baseMime || 'video/webm' };
    }
    const mp4Blob = await res.blob();
    if (!mp4Blob || mp4Blob.size < 200) {
      return { blob: inputBlob, mimeType: baseMime || 'video/webm' };
    }
    return {
      blob: new Blob([mp4Blob], { type: 'video/mp4' }),
      mimeType: 'video/mp4',
    };
  } catch {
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
