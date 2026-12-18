import { localScheduleInput, SOURCE_REQUIRED } from '../utils/studioLogic';
import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Code2,
  ExternalLink,
  FolderOpen,
  Link2,
  List,
  Loader2,
  Send,
  ShieldAlert,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import type {
  DriveFileItem,
  GeneratedClip,
  PrivacyStatus,
  ScheduledPost,
  VideoProject,
} from '../types/studio';
import { STUDIO_ASSETS } from '../data/sampleProjects';
import { downloadDriveFileBlobDirect, listDriveFilesDirect } from '../utils/googleApiClient';
import {
  applyRenderProgressEvent,
  createInitialRenderSnapshot,
  isSourceMissingErrorMessage,
  type RenderProgressEvent,
  type RenderProgressSnapshot,
  type RenderWorkflowKind,
} from '../utils/renderProgress';
import { VideoRenderModal } from './VideoRenderModal';

interface SchedulerViewProps {
  posts: ScheduledPost[];
  clips: GeneratedClip[];
  projects?: VideoProject[];
  activeClipId?: string | null;
  onSelectClip?: (clipId: string) => void;
  hasYouTubeToken: boolean;
  driveAccessToken?: string | null;
  driveRefreshNonce?: number;
  projectSourceVideos?: Record<string, { url: string; fileName: string; driveFileId?: string }>;
  onAttachProjectSourceVideo?: (
    projectId: string,
    url: string,
    fileName: string,
    driveFileId?: string
  ) => void;
  connectedChannelTitle?: string;
  onConnectYouTube: () => Promise<void>;
  onConnectDrive?: () => Promise<void>;
  onPublishOrSchedule: (
    clip: GeneratedClip,
    options: {
      privacyStatus: PrivacyStatus;
      scheduledFor?: string;
      publishNow: boolean;
      sourceVideoUrl?: string | null;
      driveSourceFileId?: string;
      driveSourceFileName?: string;
      hasUploadedVideo?: boolean;
      autoSaveToDrive?: boolean;
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => Promise<unknown>;
  onPublishQueuedNow: (
    post: ScheduledPost,
    options?: {
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => Promise<{
    youtubeVideoId?: string;
    driveFileUrl?: string;
    driveFileName?: string;
    fileSizeBytes?: number;
    mimeType?: string;
  } | void>;
  onDeletePost: (postId: string) => Promise<void>;
}

export const SchedulerView: React.FC<SchedulerViewProps> = ({
  posts,
  clips,
  activeClipId,
  onSelectClip,
  hasYouTubeToken,
  driveAccessToken,
  projectSourceVideos,
  onAttachProjectSourceVideo,
  connectedChannelTitle,
  onConnectYouTube,
  onConnectDrive,
  onPublishOrSchedule,
  onPublishQueuedNow,
  onDeletePost,
}) => {
  const [viewMode, setViewMode] = useState<'queue' | 'calendar'>('queue');
  const [selectedClipId, setSelectedClipId] = useState<string>(activeClipId || clips[0]?.id || '');
  const [privacyStatus, setPrivacyStatus] = useState<PrivacyStatus>('public');
  const [scheduledFor, setScheduledFor] = useState(() => {
    const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
    return localScheduleInput(d);
  });
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<string | null>(null);
  const [publishingPostId, setPublishingPostId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [showDriveModal, setShowDriveModal] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveFileItem[]>([]);
  const [isLoadingDrive, setIsLoadingDrive] = useState(false);
  const [busyDriveId, setBusyDriveId] = useState<string | null>(null);
  const [renderModalSnapshot, setRenderModalSnapshot] = useState<RenderProgressSnapshot | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastPublishModeRef = useRef<boolean>(true);

  useEffect(() => {
    if (activeClipId && clips.some((c) => c.id === activeClipId)) {
      setSelectedClipId(activeClipId);
    }
  }, [activeClipId, clips]);

  const startRenderModal = (
    clipTitle: string,
    workflow: RenderWorkflowKind = driveAccessToken ? 'auto-drive-youtube' : 'youtube-publish'
  ) => {
    renderAbortRef.current?.abort();
    const ctrl = new AbortController();
    renderAbortRef.current = ctrl;
    setRenderModalSnapshot(createInitialRenderSnapshot(workflow, clipTitle));
    return ctrl;
  };

  const pushRenderEvent = (ev: RenderProgressEvent) => {
    setRenderModalSnapshot((prev) => (prev ? applyRenderProgressEvent(prev, ev) : prev));
  };

  const completeRenderModal = (
    stageLabel: string,
    extras?: {
      youtubeVideoId?: string;
      driveFileUrl?: string;
      driveFileName?: string;
      fileSizeBytes?: number;
      mimeType?: string;
    }
  ) => {
    setRenderModalSnapshot((prev) =>
      prev
        ? {
            ...applyRenderProgressEvent(prev, {
              phase: 'completed',
              phasePercent: 100,
              stageLabel,
              detailText: extras?.driveFileName
                ? `Saved "${extras.driveFileName}" on Drive & uploaded to YouTube (${extras.youtubeVideoId || 'done'})`
                : extras?.youtubeVideoId
                  ? `YouTube Video ID: ${extras.youtubeVideoId}`
                  : 'Upload finished.',
            }),
            youtubeVideoId: extras?.youtubeVideoId ?? prev.youtubeVideoId,
            driveFileUrl: extras?.driveFileUrl ?? prev.driveFileUrl,
            driveFileName: extras?.driveFileName ?? prev.driveFileName,
            fileSizeBytes: extras?.fileSizeBytes ?? prev.fileSizeBytes,
            mimeType: extras?.mimeType ?? prev.mimeType,
          }
        : null
    );
  };

  const failRenderModal = (message: string) => {
    setRenderModalSnapshot((prev) =>
      prev
        ? {
            ...prev,
            failedPhase:
              prev.phase !== 'error' && prev.phase !== 'completed' ? prev.phase : prev.failedPhase,
            phase: 'error',
            stageLabel: 'Render stopped',
            errorMessage: message,
            detailText: message,
            requiresSourceVideo: isSourceMissingErrorMessage(message),
            etaSeconds: null,
          }
        : null
    );
  };

  const handleCancelRender = () => {
    renderAbortRef.current?.abort();
    setRenderModalSnapshot(null);
    setSubmitProgress(null);
    setIsSubmitting(false);
    setPublishingPostId(null);
  };

  const isSandboxMode = !hasYouTubeToken;
  const selectedClip = clips.find((c) => c.id === selectedClipId) || clips[0] || null;
  const attachedSource = selectedClip ? projectSourceVideos?.[selectedClip.projectId] : undefined;

  const handleLocalMp4Pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedClip) return;
    const url = URL.createObjectURL(file);
    onAttachProjectSourceVideo?.(selectedClip.projectId, url, file.name);
    setSubmitError(null);
  };

  const handleOpenDrivePicker = async () => {
    if (!driveAccessToken) {
      await onConnectDrive?.();
      return;
    }
    setShowDriveModal(true);
    setIsLoadingDrive(true);
    try {
      const files = await listDriveFilesDirect(driveAccessToken);
      setDriveFiles(
        files.filter((f) => f.mimeType?.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(f.name || ''))
      );
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to list Google Drive MP4 files.');
    } finally {
      setIsLoadingDrive(false);
    }
  };

  const handlePickDriveVideo = async (file: DriveFileItem) => {
    if (!driveAccessToken || !selectedClip) return;
    setBusyDriveId(file.id);
    try {
      const blob = await downloadDriveFileBlobDirect(driveAccessToken, file.id);
      const url = URL.createObjectURL(blob);
      onAttachProjectSourceVideo?.(selectedClip.projectId, url, file.name, file.id);
      setShowDriveModal(false);
      setSubmitError(null);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to load MP4 from Google Drive.');
    } finally {
      setBusyDriveId(null);
    }
  };

  const handleQuickQueueSubmit = async (publishNow: boolean, overrideSourceUrl?: string) => {
    const clip = selectedClip;
    if (!clip) return;
    lastPublishModeRef.current = publishNow;
    const attachedEntry = projectSourceVideos?.[clip.projectId];
    const src = overrideSourceUrl || attachedEntry?.url || null;
    if (hasYouTubeToken && !src) { setSubmitError(SOURCE_REQUIRED); return; }

    let scheduledIso: string | undefined;
    if (!publishNow) {
      const parsedMs = Date.parse(scheduledFor);
      if (!Number.isFinite(parsedMs)) {
        setSubmitError('Select a valid publish date and time.');
        return;
      }
      scheduledIso = new Date(parsedMs).toISOString();
    }

    const ctrl = hasYouTubeToken ? startRenderModal(clip.title) : null;
    setIsSubmitting(true);
    setSubmitError(null);
    setSubmitProgress(
      hasYouTubeToken
        ? driveAccessToken
          ? 'Step 1/4 · Rendering 9:16 MP4 → Drive → YouTube...'
          : 'Step 1/3 · Preparing real 9:16 MP4 for YouTube...'
        : 'Saving to Sandbox Preview...'
    );
    try {
      const res = (await onPublishOrSchedule(clip, {
        privacyStatus,
        scheduledFor: scheduledIso,
        publishNow,
        sourceVideoUrl: src,
        driveSourceFileId: attachedEntry?.driveFileId,
        driveSourceFileName: attachedEntry?.fileName,
        hasUploadedVideo: Boolean(src),
        autoSaveToDrive: Boolean(driveAccessToken),
        signal: ctrl?.signal,
        onProgress: (stage) => setSubmitProgress(stage),
        onProgressEvent: hasYouTubeToken ? pushRenderEvent : undefined,
      })) as {
        mode?: string;
        youtubeVideoId?: string;
        status?: string;
        driveFileUrl?: string;
        driveFileName?: string;
        fileSizeBytes?: number;
        mimeType?: string;
      } | undefined;
      if (hasYouTubeToken) {
        completeRenderModal(
          res?.status === 'scheduled'
            ? 'Scheduled on YouTube'
            : res?.driveFileName
              ? 'Saved to Drive & Uploaded to YouTube'
              : 'Uploaded to YouTube',
          {
            youtubeVideoId: res?.mode === 'youtube' ? res.youtubeVideoId : undefined,
            driveFileUrl: res?.driveFileUrl,
            driveFileName: res?.driveFileName,
            fileSizeBytes: res?.fileSizeBytes,
            mimeType: res?.mimeType,
          }
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Unable to complete YouTube publish request.';
      if (hasYouTubeToken) failRenderModal(msg);
      setSubmitError(msg);
    } finally {
      setSubmitProgress(null);
      setIsSubmitting(false);
    }
  };

  // Group posts by date string for calendar view
  const groupedByDate = posts.reduce<Record<string, ScheduledPost[]>>((acc, post) => {
    const key = new Date(post.scheduledFor).toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
    acc[key] = acc[key] ? [...acc[key], post] : [post];
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-bold text-white">Schedule & Auto-Post</h2>
          <p className="text-sm text-zinc-400">
            Render 9:16 Shorts from your original videos and upload directly to your YouTube channel via
            YouTube Data API v3 resumable upload (
            <code className="font-mono text-xs text-zinc-200 bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 rounded">
              videos.insert
            </code>
            ).
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setViewMode('queue')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              viewMode === 'queue' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>Queue</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('calendar')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              viewMode === 'calendar' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Calendar</span>
          </button>
        </div>
      </div>

      {/* Transparent Connection / Sandbox Mode Banner */}
      {isSandboxMode ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-amber-950/35 border border-amber-800/60 text-xs text-amber-200 leading-relaxed">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-amber-100">
                YouTube Channel Not Connected (Sandbox Preview Only):{' '}
              </span>
              Items with an{' '}
              <code className="font-mono text-[11px] text-amber-100 bg-amber-900/40 px-1 py-0.5 rounded">
                sbx_
              </code>{' '}
              ID are local simulations and are <strong>NOT uploaded to YouTube</strong>. Click
              Connect YouTube Channel to authorize{' '}
              <code className="font-mono text-[11px] text-amber-100 bg-amber-900/40 px-1 py-0.5 rounded">
                youtube.upload
              </code>{' '}
              and upload real 9:16 Shorts directly to your channel.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onConnectYouTube()}
            className="h-9 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Connect YouTube Channel</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-emerald-950/30 border border-emerald-800/60 text-xs text-emerald-200 leading-relaxed">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-white">
                YouTube Connected ({connectedChannelTitle || 'Your Channel'}):{' '}
              </span>
              Choose a source file and visibility before uploading. Check processing and release status in YouTube Studio.
            </div>
          </div>
        </div>
      )}

      {/* Quick Schedule / Publish Composer */}
      <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4">
        <h3 className="text-sm font-bold text-white">Add Short to Publishing Queue</h3>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4 space-y-1.5">
            <label htmlFor="queue-clip-select" className="block text-xs font-medium text-zinc-400">
              Select Generated Short
            </label>
            <select
              id="queue-clip-select"
              value={selectedClipId}
              onChange={(e) => {
                setSelectedClipId(e.target.value);
                onSelectClip?.(e.target.value);
              }}
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
            >
              {clips.map((clip) => (
                <option key={clip.id} value={clip.id}>
                  {clip.title} (Score {clip.viralityScore})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2 space-y-1.5">
            <label htmlFor="queue-privacy-select" className="block text-xs font-medium text-zinc-400">
              Privacy
            </label>
            <select
              id="queue-privacy-select"
              value={privacyStatus}
              onChange={(e) => setPrivacyStatus(e.target.value as PrivacyStatus)}
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
            >
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </select>
          </div>

          <div className="md:col-span-3 space-y-1.5">
            <label htmlFor="queue-datetime" className="block text-xs font-medium text-zinc-400">
              Publish Date & Time
            </label>
            <input
              id="queue-datetime"
              type="datetime-local"
              value={scheduledFor}
              onChange={(e) => setScheduledFor(e.target.value)}
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting || clips.length === 0}
              onClick={() => void handleQuickQueueSubmit(false)}
              className="flex-1 h-10 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              <Clock className="w-3.5 h-3.5 text-sky-400" />
              <span>Schedule</span>
            </button>
            <button
              type="button"
              disabled={isSubmitting || clips.length === 0}
              onClick={() => void handleQuickQueueSubmit(true)}
              className="flex-1 h-10 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>{hasYouTubeToken ? 'Upload Now' : 'Sandbox Preview'}</span>
            </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/webm,video/quicktime"
          onChange={handleLocalMp4Pick}
          className="hidden"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs">
          <div className="flex items-center gap-2 text-zinc-300 min-w-0">
            <Video className={`w-3.5 h-3.5 shrink-0 ${attachedSource ? 'text-emerald-400' : 'text-zinc-400'}`} />
            <span className="truncate">
              {attachedSource
                ? `Source MP4 attached: ${attachedSource.fileName} (this tab)`
                : SOURCE_REQUIRED}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-7 px-2.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3 h-3 text-violet-400" />
              <span>{attachedSource ? 'Change MP4' : 'Load Source MP4'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleOpenDrivePicker()}
              className="h-7 px-2.5 rounded-md bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-emerald-200 font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              <span>{driveAccessToken ? 'Pick Drive MP4' : 'Connect Drive'}</span>
            </button>
          </div>
        </div>

        {showDriveModal && (
          <div className="p-3 rounded-lg bg-zinc-950 border border-emerald-700/50 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">Select Source MP4 from Google Drive</span>
              <button
                type="button"
                onClick={() => setShowDriveModal(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                Close
              </button>
            </div>
            {isLoadingDrive ? (
              <div className="flex items-center gap-2 text-zinc-400 py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Listing Google Drive MP4 files...</span>
              </div>
            ) : driveFiles.length === 0 ? (
              <p className="text-zinc-400">No MP4/video files found in your Google Drive.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                {driveFiles.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    disabled={busyDriveId === f.id}
                    onClick={() => void handlePickDriveVideo(f)}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-left text-zinc-200 cursor-pointer"
                  >
                    <span className="truncate">{f.name}</span>
                    {busyDriveId === f.id && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {submitProgress && (
          <div
            role="status"
            className="flex items-center gap-2.5 rounded-lg bg-violet-950/40 border border-violet-700/50 px-3.5 py-2.5 text-xs text-violet-100"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-400 shrink-0" />
            <span>{submitProgress}</span>
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-3 text-xs text-red-200 space-y-2.5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
              <button
                type="button"
                onClick={() => setSubmitError(null)}
                className="text-red-300 hover:text-white text-[11px] font-medium shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-8 px-3 rounded-md bg-violet-600 hover:bg-violet-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Load Local MP4</span>
              </button>
              <button
                type="button"
                onClick={() => void handleOpenDrivePicker()}
                className="h-8 px-3 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{driveAccessToken ? 'Pick MP4 from Google Drive' : 'Connect Google Drive'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Queue or Calendar Display */}
      {posts.length === 0 ? (
        <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-10 text-center space-y-2">
          <Calendar className="w-8 h-8 text-zinc-600 mx-auto" />
          <h3 className="text-sm font-semibold text-zinc-200">No Shorts scheduled yet</h3>
          <p className="text-xs text-zinc-400">
            Select a clip above or schedule directly from the 9:16 Vertical Shorts Studio.
          </p>
        </div>
      ) : viewMode === 'queue' ? (
        <div className="space-y-3">
          {posts.map((post) => {
            const isExpanded = expandedLogId === post.id;
            const isRealYouTube = post.publishMode === 'youtube' && Boolean(post.youtubeVideoId) && !post.youtubeVideoId?.startsWith('sbx_');
            const isBusy = publishingPostId === post.id;
            return (
              <div
                key={post.id}
                className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-4 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <img
                      src={post.thumbnailUrl || STUDIO_ASSETS.thumbPodcast}
                      alt={post.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.src = STUDIO_ASSETS.thumbPodcast;
                      }}
                      className="w-20 h-12 rounded-md object-cover bg-zinc-950 shrink-0"
                    />
                    <div className="min-w-0 space-y-1">
                      <h4 className="text-sm font-semibold text-white truncate">{post.title}</h4>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 tabular-nums">
                        <span
                          className={`font-medium ${
                            isRealYouTube
                              ? 'text-emerald-400'
                              : post.publishMode === 'sandbox'
                                ? 'text-amber-400'
                                : 'text-sky-400'
                          }`}
                        >
                          {isRealYouTube
                            ? post.status === 'published'
                              ? 'Uploaded to YouTube'
                              : 'Scheduled on YouTube'
                            : 'Sandbox Preview (Not Uploaded)'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{post.privacyStatus}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px]">
                          {new Date(post.scheduledFor).toLocaleString()}
                        </span>
                        {post.youtubeVideoId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px] text-zinc-300">
                              ID: {post.youtubeVideoId}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isRealYouTube && post.youtubeVideoId && (
                      <>
                        <a
                          href={`https://www.youtube.com/shorts/${post.youtubeVideoId}`}
                          target="_blank"
                          rel="noreferrer"
                          className="h-8 px-3 rounded-lg bg-emerald-950/60 border border-emerald-700/60 hover:bg-emerald-900/60 text-xs font-semibold text-emerald-200 inline-flex items-center gap-1.5"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>Watch Short</span>
                        </a>
                        <a
                          href={`https://studio.youtube.com/video/${post.youtubeVideoId}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 inline-flex items-center gap-1.5"
                        >
                          <span>YT Studio</span>
                        </a>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => setExpandedLogId(isExpanded ? null : post.id)}
                      className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      <span>{isExpanded ? 'Hide Payload' : 'API Payload'}</span>
                    </button>

                    {(!isRealYouTube && (post.status !== 'published' || hasYouTubeToken)) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={async () => {
                          if (hasYouTubeToken && !projectSourceVideos?.[post.projectId]) {
                            setSelectedClipId(post.clipId);
                            setSubmitError(SOURCE_REQUIRED);
                            fileInputRef.current?.parentElement?.scrollIntoView({ block: 'center' });
                            return;
                          }
                          const ctrl = hasYouTubeToken ? startRenderModal(post.title) : null;
                          setPublishingPostId(post.id);
                          setSubmitError(null);
                          try {
                            const pubRes = await onPublishQueuedNow(post, {
                              signal: ctrl?.signal,
                              onProgress: (stage) => setSubmitProgress(stage),
                              onProgressEvent: hasYouTubeToken ? pushRenderEvent : undefined,
                            });
                            if (hasYouTubeToken) {
                              completeRenderModal(
                                pubRes && typeof pubRes === 'object' && pubRes.driveFileName
                                  ? 'Saved to Drive & Uploaded to YouTube'
                                  : 'Uploaded to YouTube',
                                pubRes && typeof pubRes === 'object' ? pubRes : undefined
                              );
                            }
                          } catch (err) {
                            if (err instanceof DOMException && err.name === 'AbortError') return;
                            const msg =
                              err instanceof Error
                                ? err.message
                                : 'Unable to upload queued Short to YouTube.';
                            if (hasYouTubeToken) failRenderModal(msg);
                            setSubmitError(msg);
                          } finally {
                            setSubmitProgress(null);
                            setPublishingPostId(null);
                          }
                        }}
                        className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        <span>{hasYouTubeToken ? 'Upload to YouTube' : 'Simulate Now'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      aria-label={`Remove scheduled post ${post.title}`}
                      onClick={() => void onDeletePost(post.id)}
                      className="h-8 w-8 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-red-700 hover:text-red-400 text-zinc-400 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <pre className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-zinc-300 overflow-x-auto leading-relaxed">
                    {post.apiRequestLog}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Object.entries(groupedByDate).map(([dateLabel, dayPosts]) => (
            <div
              key={dateLabel}
              className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
                <h4 className="text-sm font-bold text-white">{dateLabel}</h4>
                <span className="text-xs font-mono text-zinc-400 tabular-nums">
                  {dayPosts.length} {dayPosts.length === 1 ? 'Short' : 'Shorts'}
                </span>
              </div>
              <div className="space-y-2.5">
                {dayPosts.map((p) => (
                  <div
                    key={p.id}
                    className="p-3 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1"
                  >
                    <p className="text-xs font-semibold text-zinc-100 line-clamp-2">{p.title}</p>
                    <div className="flex items-center justify-between text-[11px] text-zinc-400 font-mono tabular-nums">
                      <span>
                        {new Date(p.scheduledFor).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <span
                        className={
                          p.status === 'published' ? 'text-emerald-400' : 'text-sky-400'
                        }
                      >
                        {p.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <VideoRenderModal
        snapshot={renderModalSnapshot}
        onCancel={handleCancelRender}
        onClose={() => setRenderModalSnapshot(null)}
        onAttachSourceFile={(file) => {
          if (!selectedClip) return;
          const url = URL.createObjectURL(file);
          onAttachProjectSourceVideo?.(selectedClip.projectId, url, file.name);
          setSubmitError(null);
          void handleQuickQueueSubmit(lastPublishModeRef.current, url);
        }}
        onPickDriveSource={() => {
          setRenderModalSnapshot(null);
          void handleOpenDrivePicker();
        }}
      />
    </div>
  );
};
