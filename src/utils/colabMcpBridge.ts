import type { GeneratedClip } from '../types/studio';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const COLAB_WORKER_TTL_MS = 35_000;
export const MAX_COLAB_RELAY_BYTES = 140 * 1024 * 1024; // 140 MB per binary upload

export interface ColabWorkerTelemetry {
  connected: boolean;
  online: boolean;
  gpuName: string;
  vramTotalGb: number;
  nvencAvailable: boolean;
  cudaVersion: string;
  googleAccountEmail: string;
  driveMounted: boolean;
  lastHeartbeatAt: string | null;
  heartbeatAgeSec: number | null;
  workerVersion: string;
  activeJobId: string | null;
  completedJobs: number;
}

export interface ColabBridgeStatus {
  sessionId: string;
  mcpUrl: string;
  bridgeBaseUrl: string;
  paired: boolean;
  worker: ColabWorkerTelemetry;
  queuedJobs: number;
  runningJobs: number;
}

export type ColabJobStatus =
  | 'awaiting_source'
  | 'queued'
  | 'claimed'
  | 'rendering'
  | 'encoding'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ColabRenderJobSpec {
  clipId: string;
  clipTitle: string;
  projectId: string;
  startTime: number;
  endTime: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  cropMode: 'center-fill' | 'smart-blur' | 'split-commentary';
  cropFocalX: number;
  cropFocalY: number;
  cropZoom: number;
  aiSpotlightTracking: boolean;
  cropKeyframes: Array<{
    time: number;
    focalX: number;
    focalY: number;
    zoom: number;
    speakerLabel?: string;
  }>;
  topEdgeTrimPercent: number;
  stripSourceTitles: boolean;
  colorGrade: string;
  copyrightSafe: boolean;
  hookOverlay: string;
  outroCta: string;
  creatorHandle: string;
  captionStyle: string;
  captionFontSize: number;
  captionYPosition: number;
  captions: Array<{
    start: number;
    end: number;
    text: string;
    highlightWord?: string;
  }>;
  backgroundMusicTrackId: string;
  backgroundMusicVolume: number;
  autoDuckingEnabled: boolean;
  duckingDepthPercent: number;
  driveSourceFileId?: string;
  driveSourceFileName?: string;
  outputFileName: string;
}

export interface ColabRenderJobRecord {
  jobId: string;
  sessionId: string;
  spec: ColabRenderJobSpec;
  status: ColabJobStatus;
  progressPercent: number;
  stageLabel: string;
  detailText: string;
  hasSourceUploaded: boolean;
  sourceBytes: number;
  outputBytes: number;
  outputMimeType: string;
  gpuName: string;
  encoderUsed: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'colab_get_gpu_status',
    description:
      'Returns live hardware telemetry, NVENC availability, Google Drive mount state, and queue metrics for the paired Google Colab GPU worker.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Optional bridge pairing session ID.' },
      },
    },
  },
  {
    name: 'colab_list_jobs',
    description:
      'Lists active, queued, and recently completed 9:16 video rendering jobs for the paired Colab GPU session.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum jobs to return (1-25).' },
      },
    },
  },
  {
    name: 'colab_enqueue_render',
    description:
      'Queues a 1080x1920 9:16 Short rendering job with speaker-spotlight crop keyframes, LUT color grading, captions, and background music ducking for the Colab GPU worker.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: { type: 'string', description: 'Clip ID from ClipPulse Studio.' },
        clipTitle: { type: 'string', description: 'Output title for the 9:16 Short.' },
        startTime: { type: 'number', description: 'Clip start timestamp in seconds.' },
        endTime: { type: 'number', description: 'Clip end timestamp in seconds.' },
        cropMode: {
          type: 'string',
          description: '9:16 framing layout: center-fill, smart-blur, or split-commentary.',
        },
        driveSourceFileId: {
          type: 'string',
          description: 'Optional Google Drive file ID to read directly inside Colab.',
        },
      },
      required: ['clipId', 'clipTitle'],
    },
  },
  {
    name: 'colab_claim_next_job',
    description:
      'Claims the next queued 9:16 video rendering job for the connected Google Colab GPU worker and returns full render specs and source URI.',
    inputSchema: {
      type: 'object',
      properties: {
        gpuName: { type: 'string', description: 'Detected NVIDIA GPU name in Colab.' },
        nvencAvailable: { type: 'boolean', description: 'Whether h264_nvenc is ready.' },
      },
    },
  },
  {
    name: 'colab_report_progress',
    description:
      'Updates progress percentage, current pipeline phase, and GPU encoder label for a claimed Colab render job.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Active Colab render job ID.' },
        status: {
          type: 'string',
          description: 'Job state: claimed, rendering, encoding, completed, or failed.',
        },
        progressPercent: { type: 'number', description: '0-100 progress within job.' },
        stageLabel: { type: 'string', description: 'Human-readable stage summary.' },
        detailText: { type: 'string', description: 'Optional encoder telemetry details.' },
        encoderUsed: { type: 'string', description: 'Video encoder used (e.g. h264_nvenc).' },
        error: { type: 'string', description: 'Error message when status is failed.' },
      },
      required: ['jobId', 'status'],
    },
  },
  {
    name: 'colab_get_job_result',
    description:
      'Inspects completion status, encoded MP4 size, encoder telemetry, and artifact URL for a Colab render job.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Target Colab render job ID.' },
      },
      required: ['jobId'],
    },
  },
];

export function isColabWorkerOnline(
  lastHeartbeatAt: string | null | undefined,
  nowMs = Date.now(),
  ttlMs = COLAB_WORKER_TTL_MS
): boolean {
  if (!lastHeartbeatAt) return false;
  const parsed = Date.parse(lastHeartbeatAt);
  if (!Number.isFinite(parsed)) return false;
  const age = nowMs - parsed;
  return age >= -5000 && age <= ttlMs;
}

export function isValidColabIdentifier(value: unknown, minLen = 8, maxLen = 64): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return false;
  return /^[a-zA-Z0-9_-]+$/.test(trimmed);
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function safeCleanText(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeColabJobSpec(
  raw: Partial<ColabRenderJobSpec> & { clip?: Partial<GeneratedClip> }
): ColabRenderJobSpec {
  const clip = raw.clip || {};
  const rawStart = clampNum(raw.startTime ?? clip.startTime, 0, 14_400, 0);
  const rawEndInput = raw.endTime ?? clip.endTime;
  const rawEnd = clampNum(rawEndInput, rawStart + 2, rawStart + 180, rawStart + 28);
  const durationSec = Math.max(2, Math.min(180, Number((rawEnd - rawStart).toFixed(2))));

  const rawCropMode = String(raw.cropMode || clip.cropMode || 'center-fill').toLowerCase();
  const cropMode: 'center-fill' | 'smart-blur' | 'split-commentary' =
    rawCropMode === 'smart-blur' || rawCropMode === 'split-commentary' || rawCropMode === 'center-fill'
      ? rawCropMode
      : 'center-fill';

  const rawKeyframes = Array.isArray(raw.cropKeyframes)
    ? raw.cropKeyframes
    : Array.isArray(clip.cropKeyframes)
      ? clip.cropKeyframes
      : [];

  const cropKeyframes = rawKeyframes
    .slice(0, 16)
    .map((kf) => ({
      time: Number(clampNum(kf?.time, 0, durationSec, 0).toFixed(2)),
      focalX: Math.round(clampNum(kf?.focalX, 5, 95, 50)),
      focalY: Math.round(clampNum(kf?.focalY, 10, 80, 40)),
      zoom: Number(clampNum(kf?.zoom, 1, 1.5, 1.04).toFixed(2)),
      speakerLabel: safeCleanText(kf?.speakerLabel, 32) || undefined,
    }))
    .sort((a, b) => a.time - b.time);

  const rawCaptions = Array.isArray(raw.captions)
    ? raw.captions
    : Array.isArray(clip.captions)
      ? clip.captions
      : [];

  const captions = rawCaptions
    .slice(0, 60)
    .map((c, idx) => {
      const cStart = clampNum(c?.start, 0, durationSec, idx * 2);
      const cEnd = clampNum(c?.end, cStart + 0.3, durationSec + 0.5, cStart + 2);
      return {
        start: Number(cStart.toFixed(2)),
        end: Number(cEnd.toFixed(2)),
        text: safeCleanText(c?.text, 120),
        highlightWord: safeCleanText(c?.highlightWord, 32) || undefined,
      };
    })
    .filter((c) => c.text.length > 0);

  const clipTitle = safeCleanText(raw.clipTitle ?? clip.title, 100, 'ClipPulse 9x16 Short');
  const slug = clipTitle
    .replace(/#shorts/gi, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);

  const clipId = safeCleanText(raw.clipId ?? clip.id, 64, `clip_${Date.now().toString(36)}`);
  const driveSourceFileIdRaw = safeCleanText(raw.driveSourceFileId, 96);
  const driveSourceFileId =
    driveSourceFileIdRaw && /^[a-zA-Z0-9_-]{8,96}$/.test(driveSourceFileIdRaw)
      ? driveSourceFileIdRaw
      : undefined;

  return {
    clipId,
    clipTitle,
    projectId: safeCleanText(raw.projectId ?? clip.projectId, 64, 'proj_default'),
    startTime: Number(rawStart.toFixed(2)),
    endTime: Number((rawStart + durationSec).toFixed(2)),
    durationSec,
    width: 1080,
    height: 1920,
    fps: Math.round(clampNum(raw.fps, 24, 60, 30)),
    cropMode,
    cropFocalX: Math.round(clampNum(raw.cropFocalX ?? clip.cropFocalX, 5, 95, 50)),
    cropFocalY: Math.round(clampNum(raw.cropFocalY ?? clip.cropFocalY, 10, 80, 42)),
    cropZoom: Number(clampNum(raw.cropZoom ?? clip.cropZoom, 1, 1.5, 1.0).toFixed(2)),
    aiSpotlightTracking: raw.aiSpotlightTracking ?? clip.aiSpotlightTracking !== false,
    cropKeyframes,
    topEdgeTrimPercent: Math.round(
      clampNum(raw.topEdgeTrimPercent ?? clip.topEdgeTrimPercent, 0, 25, 14)
    ),
    stripSourceTitles: raw.stripSourceTitles ?? clip.stripSourceTitles !== false,
    colorGrade: safeCleanText(raw.colorGrade ?? clip.colorGrade, 32, 'natural-clean'),
    copyrightSafe: raw.copyrightSafe ?? clip.copyrightSafe !== false,
    hookOverlay: safeCleanText(raw.hookOverlay ?? clip.hookOverlay, 80),
    outroCta: safeCleanText(raw.outroCta ?? clip.outroCta, 80),
    creatorHandle: safeCleanText(raw.creatorHandle ?? clip.creatorHandle, 40, 'clippulse'),
    captionStyle: safeCleanText(raw.captionStyle ?? clip.captionStyle, 32, 'bold-yellow'),
    captionFontSize: Math.round(
      clampNum(raw.captionFontSize ?? clip.captionFontSize, 18, 48, 28)
    ),
    captionYPosition: Math.round(
      clampNum(raw.captionYPosition ?? clip.captionYPosition, 20, 88, 72)
    ),
    captions,
    backgroundMusicTrackId: safeCleanText(
      raw.backgroundMusicTrackId ?? clip.backgroundMusicTrackId,
      40,
      'none'
    ),
    backgroundMusicVolume: Math.round(
      clampNum(raw.backgroundMusicVolume ?? clip.backgroundMusicVolume, 0, 100, 28)
    ),
    autoDuckingEnabled: raw.autoDuckingEnabled ?? clip.autoDuckingEnabled !== false,
    duckingDepthPercent: Math.round(
      clampNum(raw.duckingDepthPercent ?? clip.duckingDepthPercent, 0, 95, 68)
    ),
    driveSourceFileId,
    driveSourceFileName: safeCleanText(raw.driveSourceFileName, 120) || undefined,
    outputFileName: `ClipPulse_${slug || clipId}_9x16_GPU.mp4`,
  };
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export function validateJsonRpcRequest(
  payload: unknown
): { ok: true; req: JsonRpcRequest } | { ok: false; id: string | number | null; code: number; message: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      ok: false,
      id: null,
      code: -32600,
      message: 'Invalid JSON-RPC 2.0 request object.',
    };
  }
  const obj = payload as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' || typeof obj.id === 'number' || obj.id === null
      ? obj.id
      : null;

  if (obj.jsonrpc !== '2.0' || typeof obj.method !== 'string' || !obj.method.trim()) {
    return {
      ok: false,
      id,
      code: -32600,
      message: 'Request must specify jsonrpc: "2.0" and a non-empty method.',
    };
  }

  const params =
    obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)
      ? (obj.params as Record<string, unknown>)
      : {};

  return {
    ok: true,
    req: {
      jsonrpc: '2.0',
      id,
      method: obj.method.trim(),
      params,
    },
  };
}

function escapePythonSingleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildColabWorkerPythonScript(params: {
  bridgeUrl: string;
  pairingToken: string;
  sessionId: string;
}): string {
  const cleanUrl = escapePythonSingleQuoted(params.bridgeUrl.replace(/\/+$/, ''));
  const cleanToken = escapePythonSingleQuoted(params.pairingToken.trim());
  const cleanSession = escapePythonSingleQuoted(params.sessionId.trim());

  return `# ============================================================================
# ClipPulse AI · Google Colab GPU MCP Render Worker
# Connects your Google Account's Colab GPU (Tesla T4 / L4 / A100) + Drive
# directly to ClipPulse AI over Model Context Protocol (MCP JSON-RPC 2.0).
# ============================================================================
import json
import math
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import wave
import struct

BRIDGE_URL = '${cleanUrl}'
PAIRING_TOKEN = '${cleanToken}'
SESSION_ID = '${cleanSession}'
MCP_URL = f'{BRIDGE_URL}/api/mcp'
WORKER_VERSION = '1.0.0'

HEADERS_JSON = {
    'Content-Type': 'application/json',
    'X-ClipPulse-Token': PAIRING_TOKEN,
}


def detect_gpu_and_ffmpeg():
    gpu_name = 'Colab CPU Fallback'
    vram_gb = 0.0
    cuda_ver = ''
    nvenc = False

    if shutil.which('nvidia-smi'):
        try:
            out = subprocess.check_output(
                ['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
                text=True,
                timeout=8,
            ).strip()
            if out:
                first_line = out.splitlines()[0]
                parts = [p.strip() for p in first_line.split(',')]
                if parts and parts[0]:
                    gpu_name = parts[0]
                if len(parts) > 1:
                    vram_gb = round(float(parts[1]) / 1024.0, 1)
        except Exception:
            pass

    if not shutil.which('ffmpeg'):
        print('Installing ffmpeg for GPU rendering...')
        subprocess.run(['apt-get', '-qq', 'update'], check=False)
        subprocess.run(['apt-get', '-qq', 'install', '-y', 'ffmpeg'], check=False)

    if shutil.which('ffmpeg'):
        try:
            enc_out = subprocess.check_output(['ffmpeg', '-hide_banner', '-encoders'], text=True, timeout=8)
            if 'h264_nvenc' in enc_out and 'CPU' not in gpu_name:
                # Verify NVENC actually initializes on this GPU driver
                probe = subprocess.run(
                    [
                        'ffmpeg', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=128x128:d=0.1',
                        '-c:v', 'h264_nvenc', '-f', 'null', '-'
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                )
                nvenc = probe.returncode == 0
        except Exception:
            nvenc = False

    return {
        'gpuName': gpu_name,
        'vramTotalGb': vram_gb,
        'nvencAvailable': nvenc,
        'cudaVersion': cuda_ver,
    }


def authenticate_google_account():
    email = ''
    drive_mounted = os.path.isdir('/content/drive/MyDrive')
    creds = None
    try:
        from google.colab import auth as colab_auth  # type: ignore
        colab_auth.authenticate_user()
        import google.auth  # type: ignore
        from google.auth.transport.requests import Request  # type: ignore
        creds, _ = google.auth.default(
            scopes=['https://www.googleapis.com/auth/drive.readonly']
        )
        creds.refresh(Request())
        email = getattr(creds, 'signer_email', '') or 'Google Account Linked'
    except Exception as exc:
        print(f'[Info] Colab Google Drive direct auth optional/skipped: {exc}')

    if not drive_mounted and os.path.isdir('/content'):
        try:
            from google.colab import drive  # type: ignore
            drive.mount('/content/drive', force_remount=False)
            drive_mounted = os.path.isdir('/content/drive/MyDrive')
        except Exception:
            pass
    return email, drive_mounted, creds


def get_valid_drive_token(google_creds):
    if not google_creds:
        return None
    if isinstance(google_creds, str):
        return google_creds
    try:
        if not getattr(google_creds, 'valid', False) or getattr(google_creds, 'expired', False) or not getattr(google_creds, 'token', None):
            from google.auth.transport.requests import Request  # type: ignore
            google_creds.refresh(Request())
        return getattr(google_creds, 'token', None)
    except Exception as exc:
        print(f'[Info] Colab Google Drive token refresh skipped ({exc})')
        return getattr(google_creds, 'token', None)


def post_json(url, payload, timeout=20):
    body = dict(payload)
    body.setdefault('pairingToken', PAIRING_TOKEN)
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode('utf-8'),
        headers=HEADERS_JSON,
        method='POST',
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode('utf-8', errors='replace')
        if raw.lstrip().startswith('<'):
            raise RuntimeError(
                'Bridge returned an HTML login page instead of JSON. '
                'Use your published Shared App URL (ais-pre-...) so Google Colab can reach /api/mcp externally.'
            )
        return json.loads(raw or '{}')


def mcp_call(method, params=None, rpc_id=1):
    res = post_json(MCP_URL, {
        'jsonrpc': '2.0',
        'id': rpc_id,
        'method': method,
        'params': params or {},
    })
    if 'error' in res:
        raise RuntimeError(f"MCP error {res['error'].get('code')}: {res['error'].get('message')}")
    return res.get('result', {})


def download_source_media(job_id, spec, work_dir, google_creds=None):
    dst_path = os.path.join(work_dir, 'source_input.mp4')
    drive_file_id = spec.get('driveSourceFileId')
    google_oauth_token = get_valid_drive_token(google_creds)

    if drive_file_id and google_oauth_token:
        print(f'Pulling source directly from Google Drive file {drive_file_id}...')
        drive_url = f'https://www.googleapis.com/drive/v3/files/{drive_file_id}?alt=media'
        req = urllib.request.Request(drive_url, headers={'Authorization': f'Bearer {google_oauth_token}'})
        try:
            with urllib.request.urlopen(req, timeout=180) as resp, open(dst_path, 'wb') as f:
                shutil.copyfileobj(resp, f)
            if os.path.getsize(dst_path) > 1024:
                return dst_path
        except Exception as exc:
            print(f'[Fallback] Direct Drive pull skipped ({exc}); pulling from ClipPulse bridge...')

    relay_url = f'{BRIDGE_URL}/api/colab/jobs/{job_id}/source'
    req = urllib.request.Request(
        relay_url,
        headers={
            'X-ClipPulse-Token': PAIRING_TOKEN,
        },
        method='GET',
    )
    with urllib.request.urlopen(req, timeout=240) as resp, open(dst_path, 'wb') as f:
        shutil.copyfileobj(resp, f)
    return dst_path


def synthesize_music_bed(track_id, duration_sec, work_dir):
    if not track_id or track_id == 'none':
        return None
    wav_path = os.path.join(work_dir, 'bgm_bed.wav')
    sample_rate = 44100
    bpm = 124 if 'hype' in track_id or 'synth' in track_id else 104
    base_hz = 110.0 if 'synth' in track_id else 130.81
    total_frames = int(duration_sec * sample_rate)
    beat_sec = 60.0 / bpm

    with wave.open(wav_path, 'w') as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        chunk = []
        for i in range(total_frames):
            t = i / sample_rate
            beat_pos = (t % beat_sec) / beat_sec
            kick_env = math.exp(-beat_pos * 12.0)
            chord_step = int(t / (beat_sec * 4)) % 4
            mult = [1.0, 1.25, 1.5, 1.189][chord_step]
            tone = (
                0.35 * kick_env * math.sin(2.0 * math.pi * (55.0 + 40.0 * kick_env) * t)
                + 0.25 * math.sin(2.0 * math.pi * base_hz * mult * t)
                + 0.14 * math.sin(2.0 * math.pi * base_hz * mult * 1.5 * t)
            )
            sample = max(-32767, min(32767, int(tone * 14000)))
            chunk.append(struct.pack('<hh', sample, sample))
            if len(chunk) >= 4096:
                wf.writeframes(b''.join(chunk))
                chunk.clear()
        if chunk:
            wf.writeframes(b''.join(chunk))
    return wav_path


def write_srt_file(captions, work_dir):
    if not captions:
        return None
    srt_path = os.path.join(work_dir, 'captions.srt')

    def fmt_ts(sec):
        total_ms = int(round(max(0.0, float(sec)) * 1000))
        total_s, ms = divmod(total_ms, 1000)
        m, sec_part = divmod(total_s, 60)
        h, m = divmod(m, 60)
        return f'{h:02d}:{m:02d}:{sec_part:02d},{ms:03d}'

    lines = []
    for idx, cap in enumerate(captions, start=1):
        lines.append(str(idx))
        lines.append(f"{fmt_ts(cap.get('start', 0))} --> {fmt_ts(cap.get('end', 2))}")
        lines.append(str(cap.get('text', '')).strip())
        lines.append('')
    with open(srt_path, 'w', encoding='utf-8') as f:
        f.write('\\n'.join(lines))
    return srt_path


def build_video_filter(spec, srt_path):
    focal_x = max(5.0, min(95.0, float(spec.get('cropFocalX', 50)))) / 100.0
    focal_y = max(10.0, min(80.0, float(spec.get('cropFocalY', 42)))) / 100.0
    zoom = max(1.0, min(1.5, float(spec.get('cropZoom', 1.0))))
    crop_mode = spec.get('cropMode', 'center-fill')
    keyframes = spec.get('cropKeyframes') or []
    trim_pct = (
        max(0.0, min(0.25, float(spec.get('topEdgeTrimPercent', 14)) / 100.0))
        if spec.get('stripSourceTitles', True)
        else 0.0
    )

    # Smooth piecewise X focal interpolation when AI Speaker Spotlight keyframes exist
    if spec.get('aiSpotlightTracking', True) and len(keyframes) >= 2:
        expr = str(max(0.05, min(0.95, float(keyframes[-1].get('focalX', 50)) / 100.0)))
        for idx in range(len(keyframes) - 2, -1, -1):
            k0 = keyframes[idx]
            k1 = keyframes[idx + 1]
            t0 = float(k0.get('time', 0))
            t1 = max(t0 + 0.1, float(k1.get('time', t0 + 1)))
            x0 = max(0.05, min(0.95, float(k0.get('focalX', 50)) / 100.0))
            x1 = max(0.05, min(0.95, float(k1.get('focalX', 50)) / 100.0))
            lerp = f'({x0:.4f}+({x1 - x0:.4f})*((t-{t0:.2f})/{t1 - t0:.2f}))'
            expr = f'if(lt(t,{t1:.2f}),{lerp},{expr})'
        focal_x_expr = expr
    elif len(keyframes) == 1:
        focal_x_expr = f"{max(0.05, min(0.95, float(keyframes[0].get('focalX', 50)) / 100.0)):.4f}"
    else:
        focal_x_expr = f'{focal_x:.4f}'

    color_grade = spec.get('colorGrade', 'natural-clean')
    eq_filter = 'eq=contrast=1.04:saturation=1.08:brightness=0.01'
    if 'noir' in color_grade:
        eq_filter = 'hue=s=0,eq=contrast=1.18:brightness=-0.02'
    elif 'teal' in color_grade:
        eq_filter = 'eq=contrast=1.10:saturation=1.20:brightness=0.02'
    elif 'warm' in color_grade:
        eq_filter = 'eq=contrast=1.07:saturation=1.16:brightness=0.03'

    pre_trim = f'crop=iw:ih*{1.0 - trim_pct:.4f}:0:ih*{trim_pct * 0.52:.4f}' if trim_pct > 0.01 else 'null'

    if crop_mode == 'smart-blur':
        # Blurred 1080x1920 backdrop + full-width active subject foreground
        fg_y = int(max(120, min(650, 1920 * focal_y - 360)))
        graph = (
            f'[0:v]{pre_trim},split=2[bgsrc][fgsrc];'
            f'[bgsrc]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2,{eq_filter}[bg];'
            f'[fgsrc]scale=1080:-2:force_original_aspect_ratio=decrease,{eq_filter}[fg];'
            f'[bg][fg]overlay=(W-w)/2:{fg_y}'
        )
    else:
        # Dynamic 9:16 Speaker Spotlight Crop & Fill (1080x1920)
        crop_w = f'min(iw,trunc((ih*9/16)/{zoom:.3f}/2)*2)'
        crop_h = f'trunc(ih/{zoom:.3f}/2)*2'
        crop_x = f"clip((iw-{crop_w})*({focal_x_expr}),0,iw-{crop_w})"
        crop_y = f"clip((ih-{crop_h})*{focal_y:.4f},0,ih-{crop_h})"
        graph = f"[0:v]{pre_trim},crop=w='{crop_w}':h='{crop_h}':x='{crop_x}':y='{crop_y}',scale=1080:1920:flags=lanczos,{eq_filter}"

    if srt_path:
        esc_srt = srt_path.replace('\\\\', '/').replace(':', '\\\\:').replace("'", "\\\\'")
        y_pct = max(20, min(88, int(spec.get('captionYPosition', 72))))
        margin_v = max(24, int((100 - y_pct) * 2.4))
        font_sz = max(16, min(38, int(spec.get('captionFontSize', 28) * 0.72)))
        graph += f",subtitles='{esc_srt}':force_style='Fontsize={font_sz},PrimaryColour=&H0000FFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Alignment=2,MarginV={margin_v}'"

    return graph + '[vout]'


def upload_rendered_mp4(job_id, mp4_path, encoder_used, gpu_name):
    with open(mp4_path, 'rb') as f:
        data = f.read()
    url = f'{BRIDGE_URL}/api/colab/worker/result'
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            'Content-Type': 'application/octet-stream',
            'X-ClipPulse-Token': PAIRING_TOKEN,
            'X-ClipPulse-Job-Id': job_id,
            'X-ClipPulse-Encoder': encoder_used,
            'X-ClipPulse-Gpu': gpu_name,
        },
        method='POST',
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode('utf-8') or '{}')


def run_render_job(job, hardware, google_creds):
    job_id = job['jobId']
    spec = job['spec']
    gpu_name = hardware['gpuName']
    use_nvenc = hardware['nvencAvailable']
    encoder_used = 'h264_nvenc' if use_nvenc else 'libx264'

    def report(status, pct, stage, detail='', error=''):
        try:
            mcp_call('tools/call', {
                'name': 'colab_report_progress',
                'arguments': {
                    'jobId': job_id,
                    'status': status,
                    'progressPercent': pct,
                    'stageLabel': stage,
                    'detailText': detail,
                    'encoderUsed': encoder_used,
                    'error': error,
                },
            })
        except Exception:
            pass

    with tempfile.TemporaryDirectory(prefix=f'clippulse_{job_id}_') as work_dir:
        report('rendering', 10, f'Downloading footage on {gpu_name}…', 'Fetching raw clip stream for GPU pipeline')
        src_path = download_source_media(job_id, spec, work_dir, google_creds)

        duration = max(2.0, float(spec.get('durationSec', 20.0)))
        start_time = max(0.0, float(spec.get('startTime', 0.0)))

        # Probe source duration so start_time never overflows already-trimmed uploads
        probe_dur = duration + start_time + 5.0
        if shutil.which('ffprobe'):
            try:
                p_out = subprocess.check_output(
                    ['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', src_path],
                    text=True,
                    timeout=8,
                ).strip()
                if p_out:
                    probe_dur = float(p_out)
            except Exception:
                pass
        seek_start = 0.0 if probe_dur <= start_time + 1.5 else start_time

        report('rendering', 28, f'Preparing GPU filtergraph ({gpu_name})…', 'Speaker spotlight crop, color LUT & audio ducking')
        srt_path = write_srt_file(spec.get('captions') or [], work_dir)
        bgm_path = synthesize_music_bed(spec.get('backgroundMusicTrackId', 'none'), duration, work_dir)
        video_filter = build_video_filter(spec, srt_path)

        out_path = os.path.join(work_dir, 'output_9x16.mp4')
        fps = int(spec.get('fps', 30))

        cmd = ['ffmpeg', '-y', '-ss', f'{seek_start:.2f}', '-t', f'{duration:.2f}', '-i', src_path]
        if bgm_path:
            cmd.extend(['-i', bgm_path])

        filter_complex = video_filter
        has_audio = True
        if shutil.which('ffprobe'):
            try:
                a_out = subprocess.check_output(
                    ['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', src_path],
                    text=True,
                    timeout=8,
                ).strip()
                has_audio = bool(a_out)
            except Exception:
                has_audio = True

        bgm_vol = max(0.05, min(1.0, float(spec.get('backgroundMusicVolume', 28)) / 100.0))
        duck_factor = 1.0 - (float(spec.get('duckingDepthPercent', 68)) / 100.0) if spec.get('autoDuckingEnabled', True) else 1.0
        effective_bgm = max(0.04, bgm_vol * (0.45 + 0.55 * duck_factor))

        if bgm_path and has_audio:
            filter_complex += f';[1:a]volume={effective_bgm:.3f}[bgm];[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]'
        elif has_audio:
            filter_complex += ';[0:a]anull[aout]'
        elif bgm_path:
            filter_complex += f';[1:a]volume={effective_bgm:.3f}[aout]'

        cmd.extend(['-filter_complex', filter_complex, '-map', '[vout]'])
        if has_audio or bgm_path:
            cmd.extend(['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'])
        else:
            cmd.append('-an')

        if use_nvenc:
            cmd.extend(['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-pix_fmt', 'yuv420p', '-r', str(fps)])
        else:
            cmd.extend(['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', str(fps)])

        cmd.extend(['-movflags', '+faststart', out_path])

        report('encoding', 62, f'Encoding 1080×1920 MP4 ({encoder_used})…', f'Hardware GPU encode active on {gpu_name}')
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f'FFmpeg GPU render failed ({proc.returncode}): {proc.stderr[-360:]}')

        report('encoding', 90, 'Uploading finished GPU MP4…', f'Returning encoded {os.path.getsize(out_path) / (1024 * 1024):.2f} MB file to ClipPulse AI')
        upload_rendered_mp4(job_id, out_path, encoder_used, gpu_name)
        print(f'[Done] Rendered & returned {spec.get("outputFileName")} via {encoder_used}')


def main():
    hw = detect_gpu_and_ffmpeg()
    email, drive_mounted, google_creds = authenticate_google_account()
    print('=== ClipPulse AI · Google Colab GPU MCP Bridge ===')
    print(f"GPU: {hw['gpuName']} ({hw['vramTotalGb']} GB VRAM) | NVENC: {hw['nvencAvailable']} | Drive Mounted: {drive_mounted}")

    init_res = mcp_call('initialize', {
        'protocolVersion': '${MCP_PROTOCOL_VERSION}',
        'clientInfo': {'name': 'clippulse-colab-gpu-worker', 'version': WORKER_VERSION},
    })
    print(f"Connected to MCP server: {init_res.get('serverInfo', {}).get('name', 'clippulse-colab-mcp')}")

    stop_event = threading.Event()
    active_job = {'id': None}

    def heartbeat_loop():
        while not stop_event.is_set():
            try:
                post_json(f'{BRIDGE_URL}/api/colab/worker/heartbeat', {
                    'sessionId': SESSION_ID,
                    'gpuName': hw['gpuName'],
                    'vramTotalGb': hw['vramTotalGb'],
                    'nvencAvailable': hw['nvencAvailable'],
                    'cudaVersion': hw['cudaVersion'],
                    'googleAccountEmail': email,
                    'driveMounted': drive_mounted,
                    'workerVersion': WORKER_VERSION,
                    'activeJobId': active_job['id'],
                }, timeout=10)
            except Exception as hb_err:
                print(f'[Heartbeat warning] {hb_err}')
            stop_event.wait(10.0)

    hb_thread = threading.Thread(target=heartbeat_loop, daemon=True)
    hb_thread.start()

    print('Worker online! Listening for 9:16 render jobs from ClipPulse AI...')
    try:
        while True:
            try:
                claim_res = mcp_call('tools/call', {
                    'name': 'colab_claim_next_job',
                    'arguments': {
                        'gpuName': hw['gpuName'],
                        'nvencAvailable': hw['nvencAvailable'],
                    },
                }, rpc_id=2)
                text_payload = (claim_res.get('content') or [{}])[0].get('text', '{}')
                parsed = json.loads(text_payload)
                job = parsed.get('job')
                if job:
                    active_job['id'] = job['jobId']
                    print(f"Claimed GPU render job {job['jobId']} ({job['spec'].get('clipTitle')})")
                    try:
                        run_render_job(job, hw, google_creds)
                    except Exception as job_err:
                        print(f"[Job Error] {job_err}")
                        try:
                            mcp_call('tools/call', {
                                'name': 'colab_report_progress',
                                'arguments': {
                                    'jobId': job['jobId'],
                                    'status': 'failed',
                                    'progressPercent': 0,
                                    'stageLabel': 'Colab GPU Render Failed',
                                    'error': str(job_err)[:320],
                                },
                            })
                        except Exception:
                            pass
                    finally:
                        active_job['id'] = None
                else:
                    time.sleep(2.5)
            except KeyboardInterrupt:
                break
            except Exception as poll_err:
                print(f'[Bridge Poll Retry] {poll_err}')
                time.sleep(4.0)
    finally:
        stop_event.set()


if __name__ == '__main__':
    main()
`;
}

export function buildColabNotebookJson(params: {
  bridgeUrl: string;
  pairingToken: string;
  sessionId: string;
  userEmail?: string;
}): string {
  const workerScript = buildColabWorkerPythonScript(params);

  const notebook = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      colab: {
        name: 'ClipPulse_Colab_GPU_MCP_Worker.ipynb',
        provenance: [],
        gpuType: 'T4',
      },
      kernelspec: {
        name: 'python3',
        display_name: 'Python 3',
      },
      language_info: {
        name: 'python',
      },
      accelerator: 'GPU',
    },
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: [
          '# ClipPulse AI · Google Colab GPU MCP Bridge\n',
          '\n',
          "This notebook links your Google account's Colab GPU (**Tesla T4 / L4 / A100**) and Google Drive directly to **ClipPulse AI** over Model Context Protocol (**MCP**).\n",
          '\n',
          '### Quick Setup (2 Steps)\n',
          '1. In Colab menu: **Runtime → Change runtime type → Hardware accelerator: T4 GPU** (or L4 / A100).\n',
          '2. Click **Runtime → Run all** below and approve Google Drive access when prompted.\n',
          params.userEmail ? `\nPaired Creator Account: \`${params.userEmail}\`\n` : '',
        ].filter(Boolean),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: [
          '# Step 1: Verify Colab NVIDIA GPU & FFmpeg NVENC support\n',
          '!nvidia-smi || echo "No GPU attached — switch Runtime > Change runtime type > T4 GPU for hardware NVENC."\n',
          '!ffmpeg -version | head -n 2\n',
        ],
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: workerScript.split('\n').map((line, i, arr) => (i < arr.length - 1 ? `${line}\n` : line)),
      },
    ],
  };

  return JSON.stringify(notebook, null, 2);
}
