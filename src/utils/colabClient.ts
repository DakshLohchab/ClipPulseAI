import type { GeneratedClip, VideoProject } from '../types/studio';
import {
  MAX_COLAB_RELAY_BYTES,
  type ColabBridgeStatus,
  type ColabRenderJobRecord,
} from './colabMcpBridge';
import type { RenderProgressEvent } from './renderProgress';
import { buildDefaultCutList, computeEffectiveCutDuration } from './studioLogic';

const PREF_COLAB_GPU_KEY = 'clippulse_colab_prefer_gpu_v1';
const SESSION_PAIR_KEY = 'clippulse_colab_pair_session_v1';

interface StoredPairSession {
  sessionId: string;
  pairingToken: string;
}

let inMemoryPair: StoredPairSession | null = null;

function loadStoredPair(): StoredPairSession | null {
  if (inMemoryPair) return inMemoryPair;
  try {
    const raw = window.sessionStorage.getItem(SESSION_PAIR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPairSession>;
    if (typeof parsed.sessionId === 'string' && typeof parsed.pairingToken === 'string') {
      inMemoryPair = { sessionId: parsed.sessionId, pairingToken: parsed.pairingToken };
      return inMemoryPair;
    }
  } catch {
    // ignore storage restriction
  }
  return null;
}

function saveStoredPair(pair: StoredPairSession): void {
  inMemoryPair = pair;
  try {
    window.sessionStorage.setItem(SESSION_PAIR_KEY, JSON.stringify(pair));
  } catch {
    // ignore storage restriction
  }
}

export function getPreferColabGpu(): boolean {
  try {
    const val = window.localStorage.getItem(PREF_COLAB_GPU_KEY);
    return val === null ? true : val === '1';
  } catch {
    return true;
  }
}

export function setPreferColabGpu(enabled: boolean): void {
  try {
    window.localStorage.setItem(PREF_COLAB_GPU_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export async function ensureColabPairingSession(
  forceRotate = false
): Promise<{ status: ColabBridgeStatus; pairingToken: string }> {
  const existing = forceRotate ? null : loadStoredPair();
  const res = await fetch('/api/colab/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(
      forceRotate
        ? { rotate: true }
        : existing
          ? { sessionId: existing.sessionId, pairingToken: existing.pairingToken }
          : {}
    ),
  });
  const data = (await res.json().catch(() => ({}))) as ColabBridgeStatus & {
    pairingToken?: string;
    error?: string;
  };
  if (!res.ok || !data.pairingToken || !data.sessionId) {
    throw new Error(data.error || 'Unable to pair Google Colab GPU MCP Bridge.');
  }
  saveStoredPair({ sessionId: data.sessionId, pairingToken: data.pairingToken });
  return { status: data, pairingToken: data.pairingToken };
}

export async function fetchColabBridgeStatus(): Promise<{
  status: ColabBridgeStatus;
  pairingToken: string;
}> {
  const existing = loadStoredPair();
  if (!existing) {
    return ensureColabPairingSession(false);
  }
  const res = await fetch('/api/colab/status', {
    method: 'GET',
    headers: { 'X-ClipPulse-Token': existing.pairingToken },
  });
  if (res.status === 401) {
    return ensureColabPairingSession(false);
  }
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errJson.error || `Colab bridge status check failed (HTTP ${res.status}).`);
  }
  const status = (await res.json()) as ColabBridgeStatus;
  return { status, pairingToken: existing.pairingToken };
}

export async function callColabMcpRpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  tokenOverride?: string
): Promise<T> {
  const token = tokenOverride || (await ensureColabPairingSession(false)).pairingToken;
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-ClipPulse-Token': token,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    result?: T;
    error?: { code?: number; message?: string };
  };
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `MCP call failed (HTTP ${res.status}).`);
  }
  return (json.result ?? {}) as T;
}

export interface ColabMcpDiagnosticResult {
  ok: boolean;
  latencyMs: number;
  protocolVersion: string;
  serverName: string;
  toolNames: string[];
  status: ColabBridgeStatus;
}

export async function runColabMcpDiagnostics(): Promise<ColabMcpDiagnosticResult> {
  const t0 = performance.now();
  const { pairingToken } = await ensureColabPairingSession(false);
  const initRes = await callColabMcpRpc<{
    protocolVersion?: string;
    serverInfo?: { name?: string; version?: string };
  }>(
    'initialize',
    {
      protocolVersion: '2025-03-26',
      clientInfo: { name: 'clippulse-web-studio', version: '1.0.0' },
    },
    pairingToken
  );

  const listRes = await callColabMcpRpc<{
    tools?: Array<{ name: string }>;
  }>('tools/list', {}, pairingToken);

  const statusCall = await callColabMcpRpc<{
    content?: Array<{ type: string; text?: string }>;
  }>(
    'tools/call',
    { name: 'colab_get_gpu_status', arguments: {} },
    pairingToken
  );

  const statusText = statusCall.content?.[0]?.text || '{}';
  const parsedStatus = JSON.parse(statusText) as ColabBridgeStatus;
  const latencyMs = Math.max(1, Math.round(performance.now() - t0));

  return {
    ok: true,
    latencyMs,
    protocolVersion: initRes.protocolVersion || '2025-03-26',
    serverName: initRes.serverInfo?.name || 'clippulse-colab-mcp',
    toolNames: (listRes.tools || []).map((t) => t.name),
    status: parsedStatus,
  };
}

function uploadSourceBinaryWithProgress(
  jobId: string,
  pairingToken: string,
  blob: Blob,
  signal?: AbortSignal,
  onProgress?: (pct: number, loaded: number, total: number) => void
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Render cancelled.', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/colab/jobs/${encodeURIComponent(jobId)}/source`);
    xhr.timeout = 180_000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-ClipPulse-Token', pairingToken);

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        // ignore
      }
      reject(new DOMException('Render cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => signal?.removeEventListener('abort', onAbort);

    xhr.upload.onprogress = (ev) => {
      const total = ev.lengthComputable && ev.total > 0 ? ev.total : blob.size;
      const loaded = Math.min(total, ev.loaded);
      const pct = total > 0 ? Math.max(10, Math.min(98, Math.round((loaded / total) * 100))) : 50;
      onProgress?.(pct, loaded, total);
    };

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100, blob.size, blob.size);
        resolve();
      } else {
        reject(new Error(`Failed to stage source video for Colab GPU (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error while uploading source video to Colab GPU bridge.'));
    };

    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Source transfer to Colab GPU timed out.'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Render cancelled.', 'AbortError'));
    };

    xhr.send(blob);
  });
}

export async function tryRenderClipViaColabGpu(params: {
  clip: GeneratedClip;
  project?: VideoProject | null;
  sourceVideoUrl?: string | null;
  driveSourceFileId?: string;
  driveSourceFileName?: string;
  signal?: AbortSignal;
  onProgress?: (stage: string) => void;
  onProgressEvent?: (ev: RenderProgressEvent) => void;
}): Promise<{
  blob: Blob;
  mimeType: string;
  durationSec: number;
  sourceKind: 'real-mp4';
  engineLabel: string;
} | null> {
  if (!getPreferColabGpu()) return null;
  if (params.signal?.aborted) {
    throw new DOMException('Render cancelled.', 'AbortError');
  }

  let statusInfo: { status: ColabBridgeStatus; pairingToken: string };
  try {
    statusInfo = await fetchColabBridgeStatus();
  } catch {
    return null;
  }

  if (!statusInfo.status.worker.online) {
    return null;
  }

  const { status, pairingToken } = statusInfo;
  const gpuLabel = status.worker.gpuName || 'Colab GPU';
  const cuts = buildDefaultCutList(params.clip);
  const effectiveDur =
    computeEffectiveCutDuration(cuts) ||
    Math.max(5, (params.clip.endTime || 30) - (params.clip.startTime || 0));

  let localSourceBlob: Blob | null = null;
  if (params.sourceVideoUrl) {
    const srcResp = await fetch(params.sourceVideoUrl, { signal: params.signal }).catch(() => null);
    if (srcResp?.ok) {
      const candidate = await srcResp.blob();
      if (candidate.size >= 512 && candidate.size <= MAX_COLAB_RELAY_BYTES) {
        localSourceBlob = candidate;
      }
    }
  }

  const colabCanReadDriveDirectly = Boolean(params.driveSourceFileId && status.worker.driveMounted);

  // Need either a mounted-Drive file ID readable by Colab OR a local source blob within relay limits
  if (!colabCanReadDriveDirectly && !localSourceBlob) {
    return null;
  }

  params.onProgress?.(`Dispatching render to Google Colab (${gpuLabel})…`);
  params.onProgressEvent?.({
    phase: 'preparing',
    phasePercent: 25,
    stageLabel: `Connecting to Colab GPU (${gpuLabel})…`,
    detailText: status.worker.nvencAvailable
      ? `MCP Bridge active · NVIDIA ${gpuLabel} (h264_nvenc) ready`
      : `MCP Bridge active · ${gpuLabel}`,
    clipCurrentSec: 0,
    clipDurationSec: effectiveDur,
    engineLabel: `Colab GPU · ${gpuLabel}`,
  });

  const createRes = await fetch('/api/colab/jobs', {
    method: 'POST',
    signal: params.signal,
    headers: {
      'Content-Type': 'application/json',
      'X-ClipPulse-Token': pairingToken,
    },
    body: JSON.stringify({
      clip: params.clip,
      projectId: params.project?.id || params.clip.projectId,
      youtubeUrl: params.project?.youtubeUrl,
      driveSourceFileId: params.driveSourceFileId,
      driveSourceFileName: params.driveSourceFileName,
      expectSourceUpload: !colabCanReadDriveDirectly,
    }),
  });
  const createJson = (await createRes.json().catch(() => ({}))) as {
    job?: ColabRenderJobRecord;
    error?: string;
  };
  if (!createRes.ok || !createJson.job) {
    throw new Error(createJson.error || 'Failed to dispatch Colab GPU render job.');
  }

  const jobId = createJson.job.jobId;

  try {
    if (localSourceBlob && !colabCanReadDriveDirectly) {
      await uploadSourceBinaryWithProgress(
        jobId,
        pairingToken,
        localSourceBlob,
        params.signal,
        (pct, loaded, total) => {
          params.onProgress?.(`Sending source footage to Colab GPU (${pct}%)…`);
          params.onProgressEvent?.({
            phase: 'preparing',
            phasePercent: Math.max(30, pct),
            stageLabel: `Sending footage to Colab GPU (${pct}%)`,
            detailText: `Staging ${(total / (1024 * 1024)).toFixed(2)} MB for ${gpuLabel}`,
            bytesUploaded: loaded,
            bytesTotal: total,
            engineLabel: `Colab GPU · ${gpuLabel}`,
          });
        }
      );
    }

    const deadlineMs = Date.now() + 8 * 60 * 1000;
    while (Date.now() < deadlineMs) {
      if (params.signal?.aborted) {
        throw new DOMException('Render cancelled.', 'AbortError');
      }

      await new Promise((r) => setTimeout(r, 900));
      const pollRes = await fetch(`/api/colab/jobs/${encodeURIComponent(jobId)}`, {
        signal: params.signal,
        headers: { 'X-ClipPulse-Token': pairingToken },
      });
      if (!pollRes.ok) {
        throw new Error(`Lost connection to Colab render job (HTTP ${pollRes.status}).`);
      }
      const pollJson = (await pollRes.json()) as { job: ColabRenderJobRecord };
      const job = pollJson.job;

      if (job.status === 'cancelled') {
        throw new DOMException('Render cancelled.', 'AbortError');
      }
      if (job.status === 'failed') {
        throw new Error(job.error || 'Google Colab GPU worker reported a render error.');
      }
      if (job.status === 'completed') {
        params.onProgress?.(`Downloading finished GPU MP4 from ${job.gpuName || gpuLabel}…`);
        params.onProgressEvent?.({
          phase: 'encoding',
          phasePercent: 95,
          stageLabel: `Receiving 1080×1920 MP4 from ${job.gpuName || gpuLabel}…`,
          detailText: `${job.encoderUsed} finished · ${(job.outputBytes / (1024 * 1024)).toFixed(2)} MB`,
          engineLabel: `Colab GPU · ${job.encoderUsed}`,
        });

        const artRes = await fetch(`/api/colab/jobs/${encodeURIComponent(jobId)}/artifact`, {
          signal: params.signal,
          headers: { 'X-ClipPulse-Token': pairingToken },
        });
        if (!artRes.ok) {
          throw new Error(`Failed to fetch rendered MP4 from Colab bridge (HTTP ${artRes.status}).`);
        }
        const rawBlob = await artRes.blob();
        const mp4Blob = new Blob([rawBlob], { type: 'video/mp4' });
        params.onProgressEvent?.({
          phase: 'encoding',
          phasePercent: 100,
          stageLabel: `GPU MP4 Ready (${job.encoderUsed})`,
          detailText: `${(mp4Blob.size / (1024 * 1024)).toFixed(2)} MB rendered on ${job.gpuName || gpuLabel}`,
          engineLabel: `Colab GPU · ${job.encoderUsed}`,
        });

        return {
          blob: mp4Blob,
          mimeType: 'video/mp4',
          durationSec: Math.round(effectiveDur),
          sourceKind: 'real-mp4',
          engineLabel: `Colab ${job.gpuName || 'GPU'} (${job.encoderUsed})`,
        };
      }

      const mappedPhase =
        job.status === 'encoding'
          ? 'encoding'
          : job.status === 'claimed' || job.status === 'rendering'
            ? 'rendering'
            : 'preparing';

      params.onProgress?.(job.stageLabel);
      params.onProgressEvent?.({
        phase: mappedPhase,
        phasePercent: Math.max(8, Math.min(95, job.progressPercent || 15)),
        stageLabel: job.stageLabel,
        detailText: job.detailText || `${job.gpuName} · ${job.encoderUsed}`,
        clipCurrentSec:
          mappedPhase === 'rendering'
            ? Number(((effectiveDur * Math.max(0, job.progressPercent)) / 100).toFixed(1))
            : undefined,
        clipDurationSec: effectiveDur,
        engineLabel: `Colab GPU · ${job.gpuName || gpuLabel}`,
      });
    }

    throw new Error('Colab GPU render timed out after 8 minutes.');
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      void fetch(`/api/colab/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: 'POST',
        headers: { 'X-ClipPulse-Token': pairingToken },
      }).catch(() => {});
    }
    throw err;
  }
}
