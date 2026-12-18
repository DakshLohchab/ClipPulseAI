import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Film,
  FolderOpen,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { RenderProgressSnapshot } from '../utils/renderProgress';
import {
  formatEtaSeconds,
  getWorkflowPipelineSteps,
  isSourceMissingErrorMessage,
} from '../utils/renderProgress';
import { formatSeconds } from '../utils/studioLogic';

interface VideoRenderModalProps {
  snapshot: RenderProgressSnapshot | null;
  onCancel?: () => void;
  onClose: () => void;
  onAttachSourceFile?: (file: File) => void;
  onPickDriveSource?: () => void;
}

export const VideoRenderModal: React.FC<VideoRenderModalProps> = ({
  snapshot,
  onCancel,
  onClose,
  onAttachSourceFile,
  onPickDriveSource,
}) => {
  // Smooth 1s visual clock tick so elapsed time updates smoothly even between video frames
  const [nowMs, setNowMs] = useState(() => Date.now());
  const modalFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    if (snapshot.phase === 'completed' || snapshot.phase === 'error') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [snapshot?.phase, snapshot?.startedAtMs]);

  if (!snapshot) return null;

  const isDone = snapshot.phase === 'completed';
  const isError = snapshot.phase === 'error';
  const isRunning = !isDone && !isError;
  const showSourceRecovery =
    isError &&
    (Boolean(snapshot.requiresSourceVideo) || isSourceMissingErrorMessage(snapshot.errorMessage));

  const steps = getWorkflowPipelineSteps(snapshot.workflow);
  const effectivePhase = isError ? (snapshot.failedPhase ?? 'preparing') : snapshot.phase;
  const currentStepIndex = isDone
    ? steps.length
    : steps.findIndex((s) => s.phase === effectivePhase);

  const liveElapsedSec = isRunning
    ? Math.max(snapshot.elapsedSeconds, Math.floor((nowMs - snapshot.startedAtMs) / 1000))
    : snapshot.elapsedSeconds;

  const etaLabel = isDone
    ? 'Render complete'
    : isError
      ? 'Stopped'
      : formatEtaSeconds(snapshot.etaSeconds);

  const percentDisplay = isDone ? 100 : Math.max(0, Math.min(100, snapshot.overallPercent));

  const formatMb = (bytes?: number) => {
    if (!bytes || bytes <= 0) return '';
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-render-modal-title"
      data-testid="video-render-modal"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div className="max-w-lg w-full bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-zinc-800/90 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                isError
                  ? 'bg-red-950/60 border-red-800/80 text-red-400'
                  : isDone
                    ? 'bg-emerald-950/60 border-emerald-800/80 text-emerald-400'
                    : 'bg-violet-950/70 border-violet-700/60 text-violet-300'
              }`}
            >
              {isError ? (
                <AlertCircle className="w-5 h-5" />
              ) : isDone ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <Film className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0 space-y-0.5">
              <h2
                id="video-render-modal-title"
                className="text-base font-bold text-white truncate"
              >
                {isError
                  ? 'Video Render Stopped'
                  : isDone
                    ? '9:16 Video Ready'
                    : 'Rendering 9:16 Vertical Short'}
              </h2>
              <p className="text-xs text-zinc-400 truncate">
                {snapshot.clipTitle}
              </p>
            </div>
          </div>

          {!isRunning && (
            <button
              type="button"
              aria-label="Close render modal"
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Primary Percentage & Animated Progress Bar */}
          <div className="space-y-2.5">
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold text-white truncate">
                  {snapshot.stageLabel}
                </p>
                <p className="text-xs text-zinc-400 leading-snug">
                  {isError && snapshot.errorMessage
                    ? snapshot.errorMessage
                    : snapshot.detailText}
                </p>
              </div>
              <span
                data-testid="render-progress-percent"
                className={`text-2xl font-bold font-mono tabular-nums shrink-0 ${
                  isError
                    ? 'text-red-400'
                    : isDone
                      ? 'text-emerald-400'
                      : 'text-white'
                }`}
              >
                {percentDisplay}%
              </span>
            </div>

            {/* Track + Animated Gradient Fill + Shimmer */}
            <div
              role="progressbar"
              aria-label="Video render progress"
              aria-valuenow={percentDisplay}
              aria-valuemin={0}
              aria-valuemax={100}
              className="relative h-3.5 w-full rounded-full bg-zinc-950 border border-zinc-800 overflow-hidden"
            >
              <div
                className={`relative h-full rounded-full transition-[width] duration-300 ease-out overflow-hidden ${
                  isError
                    ? 'bg-red-500'
                    : isDone
                      ? 'bg-emerald-500'
                      : 'bg-gradient-to-r from-violet-600 via-violet-500 to-fuchsia-500'
                }`}
                style={{ width: `${Math.max(3, percentDisplay)}%` }}
              >
                {isRunning && (
                  <div
                    aria-hidden="true"
                    className="animate-render-shimmer absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent"
                  />
                )}
              </div>
            </div>

            {/* Live ETA + Elapsed + Frame/Upload Stats */}
            <div
              data-testid="render-eta-bar"
              className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1"
            >
              <div className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/90 space-y-0.5">
                <span className="text-[11px] text-zinc-400 flex items-center gap-1">
                  <Clock className="w-3 h-3 text-violet-400 shrink-0" />
                  <span>Estimated Time</span>
                </span>
                <p
                  data-testid="render-eta-value"
                  className="text-xs font-mono font-semibold text-zinc-100 tabular-nums truncate"
                >
                  {etaLabel}
                </p>
              </div>

              <div className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/90 space-y-0.5">
                <span className="text-[11px] text-zinc-400 block">Elapsed</span>
                <p className="text-xs font-mono font-semibold text-zinc-100 tabular-nums">
                  {formatSeconds(liveElapsedSec)}
                </p>
              </div>

              <div className="col-span-2 sm:col-span-1 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/90 space-y-0.5">
                <span className="text-[11px] text-zinc-400 block">
                  {snapshot.bytesTotal
                    ? 'Transfer'
                    : snapshot.fileSizeBytes
                      ? 'Output Size'
                      : 'Timeline'}
                </span>
                <p className="text-xs font-mono font-semibold text-zinc-100 tabular-nums truncate">
                  {snapshot.bytesTotal
                    ? `${formatMb(snapshot.bytesUploaded)} / ${formatMb(snapshot.bytesTotal)}`
                    : snapshot.fileSizeBytes
                      ? `${formatMb(snapshot.fileSizeBytes)} (${snapshot.mimeType?.includes('mp4') ? 'MP4' : 'WebM'})`
                      : snapshot.clipDurationSec
                        ? `${Math.min(snapshot.clipDurationSec, snapshot.clipCurrentSec ?? 0).toFixed(1)}s / ${snapshot.clipDurationSec.toFixed(1)}s`
                        : '540×960 · 24fps'}
                </p>
              </div>
            </div>
          </div>

          {/* Direct 1-Click Source Recovery inside Modal when Source MP4 is Missing */}
          {showSourceRecovery && (onAttachSourceFile || onPickDriveSource) && (
            <div
              data-testid="modal-source-recovery"
              className="p-3.5 rounded-xl bg-amber-950/35 border border-amber-700/60 space-y-2.5"
            >
              <p className="text-xs font-semibold text-amber-100">
                Attach the original video file to render & continue automatically
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {onAttachSourceFile && (
                  <>
                    <input
                      ref={modalFileInputRef}
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) onAttachSourceFile(file);
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      data-testid="modal-load-mp4-btn"
                      onClick={() => modalFileInputRef.current?.click()}
                      className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Load MP4 from Device</span>
                    </button>
                  </>
                )}
                {onPickDriveSource && (
                  <button
                    type="button"
                    data-testid="modal-pick-drive-btn"
                    onClick={onPickDriveSource}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Pick MP4 from Drive</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Pipeline Stages */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-zinc-400">Render Pipeline</p>
            <div className="space-y-1.5">
              {steps.map((step, idx) => {
                const stepDone = isDone || (currentStepIndex > -1 && idx < currentStepIndex);
                const stepActive = isRunning && step.phase === snapshot.phase;
                const stepErrored = isError && step.phase === effectivePhase;

                return (
                  <div
                    key={step.phase}
                    className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs transition-colors ${
                      stepErrored
                        ? 'bg-red-950/35 border-red-800/70 text-red-100'
                        : stepDone
                          ? 'bg-emerald-950/25 border-emerald-800/50 text-emerald-100'
                          : stepActive
                            ? 'bg-violet-950/40 border-violet-600/60 text-white'
                            : 'bg-zinc-950/70 border-zinc-800/80 text-zinc-500'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0">
                        {stepErrored ? (
                          <AlertCircle className="w-4 h-4 text-red-400" />
                        ) : stepDone ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : stepActive ? (
                          <Loader2 className="w-4 h-4 text-violet-400 animate-spin" />
                        ) : (
                          <span className="w-4 h-4 rounded-full border border-zinc-700 inline-flex items-center justify-center text-[10px] font-mono text-zinc-500">
                            {idx + 1}
                          </span>
                        )}
                      </span>
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{step.label}</p>
                        {stepActive && (
                          <p className="text-[11px] text-zinc-300 truncate">{step.description}</p>
                        )}
                      </div>
                    </div>

                    <span className="font-mono text-[11px] tabular-nums shrink-0">
                      {stepDone
                        ? 'Done'
                        : stepErrored
                          ? 'Failed'
                          : stepActive
                            ? `${snapshot.phasePercent}%`
                            : 'Pending'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {isRunning && (
            <p className="text-[11px] text-zinc-400 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-violet-400 shrink-0" />
              <span>Keep this tab open while frames and audio mix are captured in real time.</span>
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-zinc-950/70 border-t border-zinc-800/90 flex flex-wrap items-center justify-between gap-3">
          {isRunning ? (
            <>
              <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
                {snapshot.engineLabel
                  ? `${snapshot.engineLabel} · 9:16 H.264`
                  : snapshot.workflow === 'auto-drive-youtube' || snapshot.workflow === 'save-drive-upload'
                    ? '9:16 MP4 → Google Drive → YouTube'
                    : '9:16 Vertical · Audio Ducking Active'}
              </span>
              {onCancel && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="h-9 px-4 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer"
                >
                  Cancel Render
                </button>
              )}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {isDone && snapshot.driveFileUrl && (
                  <a
                    href={snapshot.driveFileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                    <span>View MP4 on Drive</span>
                  </a>
                )}
                {isDone && snapshot.youtubeVideoId && (
                  <>
                    <a
                      href={`https://studio.youtube.com/video/${snapshot.youtubeVideoId}/edit`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open in YouTube Studio</span>
                    </a>
                    <a
                      href={`https://www.youtube.com/shorts/${snapshot.youtubeVideoId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>View Short</span>
                    </a>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold transition-colors cursor-pointer ml-auto"
              >
                {isDone ? 'Done' : 'Close'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
