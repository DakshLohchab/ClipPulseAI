export type RenderStagePhase =
  | 'preparing'
  | 'rendering'
  | 'encoding'
  | 'saving-drive'
  | 'uploading'
  | 'completed'
  | 'error';

export type RenderWorkflowKind =
  | 'export-mp4'
  | 'save-drive'
  | 'save-drive-upload'
  | 'auto-drive-youtube'
  | 'drive-to-youtube-direct'
  | 'youtube-publish';

export interface RenderProgressEvent {
  phase: RenderStagePhase;
  phasePercent: number; // 0..100 within the active phase
  stageLabel: string;
  detailText?: string;
  clipCurrentSec?: number;
  clipDurationSec?: number;
  bytesUploaded?: number;
  bytesTotal?: number;
  engineLabel?: string;
  resetMonotonic?: boolean;
}

export interface RenderProgressSnapshot {
  workflow: RenderWorkflowKind;
  clipTitle: string;
  phase: RenderStagePhase;
  overallPercent: number; // 0..100 across the whole workflow
  phasePercent: number; // 0..100 within active step
  stageLabel: string;
  detailText: string;
  startedAtMs: number;
  elapsedSeconds: number;
  etaSeconds: number | null;
  clipCurrentSec?: number;
  clipDurationSec?: number;
  bytesUploaded?: number;
  bytesTotal?: number;
  youtubeVideoId?: string;
  driveFileId?: string;
  driveFileUrl?: string;
  driveFileName?: string;
  fileSizeBytes?: number;
  mimeType?: string;
  errorMessage?: string;
  requiresSourceVideo?: boolean;
  failedPhase?: Exclude<RenderStagePhase, 'completed' | 'error'>;
  engineLabel?: string;
}

export interface WorkflowPipelineStep {
  phase: Exclude<RenderStagePhase, 'completed' | 'error'>;
  label: string;
  description: string;
}

export function isSourceMissingErrorMessage(message?: string | null): boolean {
  if (!message) return false;
  return /attach the full original video|source video|decodable video track|load the raw mp4|pick mp4 from google drive/i.test(
    message
  );
}

const WORKFLOW_WEIGHTS: Record<
  RenderWorkflowKind,
  Partial<Record<Exclude<RenderStagePhase, 'completed' | 'error'>, [number, number]>>
> = {
  'export-mp4': {
    preparing: [0, 8],
    rendering: [8, 82],
    encoding: [82, 100],
  },
  'save-drive': {
    preparing: [0, 6],
    rendering: [6, 68],
    encoding: [68, 84],
    'saving-drive': [84, 100],
  },
  'auto-drive-youtube': {
    preparing: [0, 5],
    rendering: [5, 48],
    encoding: [48, 62],
    'saving-drive': [62, 80],
    uploading: [80, 100],
  },
  'save-drive-upload': {
    preparing: [0, 5],
    rendering: [5, 48],
    encoding: [48, 62],
    'saving-drive': [62, 80],
    uploading: [80, 100],
  },
  'drive-to-youtube-direct': {
    preparing: [0, 15],
    uploading: [15, 100],
  },
  'youtube-publish': {
    preparing: [0, 5],
    rendering: [5, 58],
    encoding: [58, 74],
    uploading: [74, 100],
  },
};

export function getWorkflowPipelineSteps(workflow: RenderWorkflowKind): WorkflowPipelineStep[] {
  if (workflow === 'drive-to-youtube-direct') {
    return [
      {
        phase: 'preparing',
        label: 'Prepare Drive File',
        description: 'Verifying Drive MP4 stream and opening YouTube upload session',
      },
      {
        phase: 'uploading',
        label: 'Drive → YouTube Upload',
        description: 'Streaming Drive MP4 directly into your YouTube channel',
      },
    ];
  }

  const base: WorkflowPipelineStep[] = [
    {
      phase: 'preparing',
      label: 'Prepare Footage & Audio',
      description: 'Decoding source stream, captions, and speaker spotlight',
    },
    {
      phase: 'rendering',
      label: 'Render 9:16 Frames',
      description: 'Compositing vertical crop, transitions, captions, and auto-ducking',
    },
    {
      phase: 'encoding',
      label: 'Encode H.264 MP4',
      description: 'Finalizing universal MP4 container and audio sync',
    },
  ];

  if (workflow === 'save-drive') {
    base.push({
      phase: 'saving-drive',
      label: 'Save to Google Drive',
      description: 'Uploading finished 9:16 MP4 directly to your Drive',
    });
  } else if (workflow === 'auto-drive-youtube' || workflow === 'save-drive-upload') {
    base.push(
      {
        phase: 'saving-drive',
        label: 'Save MP4 to Google Drive',
        description: 'Uploading rendered 9:16 MP4 into your Google Drive',
      },
      {
        phase: 'uploading',
        label: 'Drive → YouTube Upload',
        description: 'Fetching Drive MP4 and sending 4 MB resumable chunks to YouTube',
      }
    );
  } else if (workflow === 'youtube-publish') {
    base.push({
      phase: 'uploading',
      label: 'Upload to YouTube',
      description: 'Transferring 9:16 MP4 via resumable 4 MB chunks',
    });
  }

  return base;
}

export function mapPhaseToOverallPercent(
  workflow: RenderWorkflowKind,
  phase: RenderStagePhase,
  phasePercent: number
): number {
  if (phase === 'completed') return 100;
  if (phase === 'error') {
    return Math.max(0, Math.min(99, Math.round(phasePercent)));
  }
  const clampedPhase = Math.max(0, Math.min(100, Number.isFinite(phasePercent) ? phasePercent : 0));
  const weights = WORKFLOW_WEIGHTS[workflow];
  const range = weights[phase];
  if (!range) {
    return Math.round(clampedPhase);
  }
  const [startPct, endPct] = range;
  return Math.max(0, Math.min(100, Math.round(startPct + ((endPct - startPct) * clampedPhase) / 100)));
}

/**
 * Estimates remaining seconds smoothly from elapsed wall time, overall progress,
 * and known remaining clip render duration when inside the real-time frame capture phase.
 */
export function estimateRemainingSeconds(params: {
  startedAtMs: number;
  nowMs: number;
  overallPercent: number;
  phase: RenderStagePhase;
  workflow: RenderWorkflowKind;
  previousEtaSeconds?: number | null;
  clipCurrentSec?: number;
  clipDurationSec?: number;
}): number | null {
  const { phase, workflow, overallPercent, previousEtaSeconds, clipCurrentSec, clipDurationSec } = params;
  if (phase === 'completed') return 0;
  if (phase === 'error') return null;

  const elapsedSec = Math.max(0, (params.nowMs - params.startedAtMs) / 1000);
  if (overallPercent >= 99) return 1;

  // During 9:16 real-time frame capture we know exact clip seconds remaining plus typical post-render overhead
  let rawEstimate: number | null = null;
  if (
    phase === 'rendering' &&
    typeof clipCurrentSec === 'number' &&
    typeof clipDurationSec === 'number' &&
    clipDurationSec > 0
  ) {
    const remainingCapture = Math.max(0, clipDurationSec - clipCurrentSec);
    const postOverheadSec =
      workflow === 'export-mp4'
        ? 3.5
        : workflow === 'auto-drive-youtube' || workflow === 'save-drive-upload'
          ? 12.0
          : 8.0;
    rawEstimate = remainingCapture + postOverheadSec;
  } else if (overallPercent >= 3 && elapsedSec >= 0.8) {
    rawEstimate = (elapsedSec * (100 - overallPercent)) / Math.max(1, overallPercent);
  }

  if (rawEstimate === null || !Number.isFinite(rawEstimate)) {
    return previousEtaSeconds ?? null;
  }

  const bounded = Math.max(1, Math.min(600, rawEstimate));
  if (typeof previousEtaSeconds === 'number' && Number.isFinite(previousEtaSeconds) && previousEtaSeconds > 0) {
    // Gentle EMA smoothing so the countdown ticks down cleanly without jagged jumps
    const smoothed = previousEtaSeconds * 0.55 + bounded * 0.45;
    return Math.max(1, Math.round(smoothed));
  }
  return Math.max(1, Math.round(bounded));
}

export function formatEtaSeconds(etaSeconds: number | null | undefined): string {
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds)) {
    return 'Calculating time remaining...';
  }
  const rounded = Math.max(0, Math.ceil(etaSeconds));
  if (rounded === 0) return 'Done';
  if (rounded === 1) return 'About 1s remaining';
  if (rounded < 60) return `~${rounded}s remaining`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs > 0 ? `~${mins}m ${secs}s remaining` : `~${mins}m remaining`;
}

export function createInitialRenderSnapshot(
  workflow: RenderWorkflowKind,
  clipTitle: string,
  startedAtMs = Date.now()
): RenderProgressSnapshot {
  const initialPct = mapPhaseToOverallPercent(workflow, 'preparing', 15);
  return {
    workflow,
    clipTitle: clipTitle || '9:16 Vertical Short',
    phase: 'preparing',
    overallPercent: initialPct,
    phasePercent: 15,
    stageLabel: 'Preparing source footage & audio...',
    detailText: 'Decoding video stream and loading Gemini speaker framing.',
    startedAtMs,
    elapsedSeconds: 0,
    etaSeconds: null,
  };
}

export function applyRenderProgressEvent(
  prev: RenderProgressSnapshot,
  event: RenderProgressEvent,
  nowMs = Date.now()
): RenderProgressSnapshot {
  const safePhasePercent = Number.isFinite(event.phasePercent)
    ? Math.max(0, Math.min(100, Math.round(event.phasePercent)))
    : prev.phasePercent;

  const nextOverallRaw = mapPhaseToOverallPercent(prev.workflow, event.phase, safePhasePercent);
  // Keep progress monotonic unless transitioning into an error or resetting on Colab->browser fallback
  const overallPercent =
    event.phase === 'error'
      ? prev.overallPercent
      : event.phase === 'completed'
        ? 100
        : event.resetMonotonic
          ? nextOverallRaw
          : Math.max(prev.overallPercent, nextOverallRaw);

  const elapsedSeconds = Math.max(0, Math.round((nowMs - prev.startedAtMs) / 1000));
  const etaSeconds = estimateRemainingSeconds({
    startedAtMs: prev.startedAtMs,
    nowMs,
    overallPercent,
    phase: event.phase,
    workflow: prev.workflow,
    previousEtaSeconds: event.resetMonotonic ? null : prev.etaSeconds,
    clipCurrentSec: event.clipCurrentSec ?? prev.clipCurrentSec,
    clipDurationSec: event.clipDurationSec ?? prev.clipDurationSec,
  });

  const clearStaleBytes = event.phase === 'rendering' || event.phase === 'encoding';

  return {
    ...prev,
    phase: event.phase,
    phasePercent: safePhasePercent,
    overallPercent,
    stageLabel: event.stageLabel,
    detailText: event.detailText ?? prev.detailText,
    elapsedSeconds,
    etaSeconds,
    clipCurrentSec: event.clipCurrentSec ?? prev.clipCurrentSec,
    clipDurationSec: event.clipDurationSec ?? prev.clipDurationSec,
    bytesUploaded:
      event.bytesUploaded !== undefined
        ? event.bytesUploaded
        : clearStaleBytes
          ? undefined
          : prev.bytesUploaded,
    bytesTotal:
      event.bytesTotal !== undefined
        ? event.bytesTotal
        : clearStaleBytes
          ? undefined
          : prev.bytesTotal,
    engineLabel: event.engineLabel ?? prev.engineLabel,
  };
}
