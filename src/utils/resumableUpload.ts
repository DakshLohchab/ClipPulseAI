// Keep a single session in memory. A lost final response must never start another videos.insert.
export const CHUNK_BYTES = 1024 * 1024;
export const DRIVE_CHUNK_BYTES = 2 * 1024 * 1024;

export function parseRetryAfterSeconds(headerValue: string | null | undefined, nowMs = Date.now()): number {
  const raw = String(headerValue || '').trim();
  if (!raw) return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) ? Math.max(0, Math.min(60, secs)) : 0;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const deltaSecs = Math.ceil((dateMs - nowMs) / 1000);
    return Math.max(0, Math.min(60, deltaSecs));
  }
  return 0;
}

export function validUploadRange(
  range: string,
  length: number,
  maxChunkBytes = CHUNK_BYTES
): boolean {
  const match = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(range);
  if (!match || !Number.isSafeInteger(+match[3]) || +match[3] < 1) return false;
  if (!match[1]) return length === 0;
  const start = +match[1], end = +match[2], total = +match[3];
  return start <= end && end < total && end - start + 1 === length &&
    (length === maxChunkBytes || (length <= maxChunkBytes && end + 1 === total));
}

export function confirmedBytes(range: string | null): number {
  if (!range) return 0;
  const match = /^bytes=0-(\d+)$/i.exec(range);
  if (!match || !Number.isSafeInteger(+match[1] + 1)) throw new Error('Invalid upload acknowledgement.');
  return +match[1] + 1;
}

type Send = (range: string, body: Blob) => Promise<Response>;

export async function resumeVideoUpload(
  video: Blob, send: Send, progress?: (percent: number) => void,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
): Promise<string> {
  let offset = 0, attempts = 0, sentThrough = 0;
  let probe = false;
  const retry = async (seconds = 0) => {
    if (++attempts > 4) {
      throw new Error('Could not confirm upload progress. Check YouTube Studio before retrying to avoid duplicates.');
    }
    const clampedSec = Math.max(0, Math.min(60, Number.isFinite(seconds) ? seconds : 0));
    await wait(Math.max(1000 * 2 ** (attempts - 1), clampedSec * 1000));
    probe = true;
  };
  while (offset < video.size) {
    const end = Math.min(offset + CHUNK_BYTES, video.size);
    const range = probe ? 'bytes */' + video.size : 'bytes ' + offset + '-' + (end - 1) + '/' + video.size;
    if (!probe) sentThrough = end;
    let response: Response;
    let data: { error?: string; youtubeVideoId?: string; nextOffset?: number; uploadedToYouTube?: boolean };
    try {
      response = await send(range, probe ? new Blob() : video.slice(offset, end));
      data = await response.json().catch(() => ({}));
    } catch (err) {
      if ((err instanceof DOMException && err.name === 'AbortError') || (err instanceof Error && err.name === 'AbortError')) {
        throw err;
      }
      await retry();
      continue;
    }
    if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
      await retry(parseRetryAfterSeconds(response.headers.get('Retry-After')));
      continue;
    }
    if (!response.ok) {
      if (response.status === 401) throw new Error('YouTube session expired. Reconnect YouTube.');
      throw new Error(data.error || 'YouTube upload failed (HTTP ' + response.status + '). Check YouTube Studio before retrying.');
    }
    if (data.uploadedToYouTube && data.youtubeVideoId && sentThrough === video.size) {
      progress?.(100);
      return data.youtubeVideoId;
    }
    const next = data.nextOffset;
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next < offset || next > sentThrough || next >= video.size) {
      throw new Error('Unconfirmed upload. Check YouTube Studio before retrying.');
    }
    if (next === offset && !probe) {
      await retry();
      continue;
    }
    if (next > offset) attempts = 0;
    probe = false;
    offset = next;
    progress?.(Math.floor(offset * 100 / video.size));
  }
  throw new Error('The video is empty.');
}
