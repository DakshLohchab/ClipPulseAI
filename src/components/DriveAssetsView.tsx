import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Scissors,
  Send,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import type { DriveFileItem, GeneratedClip, PrivacyStatus, VideoProject } from '../types/studio';
import { generateEditScript, SOURCE_REQUIRED } from '../utils/studioLogic';
import { downloadDriveFileBlobDirect, listDriveFilesDirect } from '../utils/googleApiClient';
import { renderVerticalShortVideo } from '../utils/videoRenderer';
import { sendClipsToN8nWebhook } from '../utils/n8nBridge';
import {
  applyRenderProgressEvent,
  createInitialRenderSnapshot,
  isSourceMissingErrorMessage,
  type RenderProgressEvent,
  type RenderProgressSnapshot,
  type RenderWorkflowKind,
} from '../utils/renderProgress';
import { VideoRenderModal } from './VideoRenderModal';

interface DriveAssetsViewProps {
  driveAccessToken: string | null;
  hasYouTubeToken: boolean;
  n8nWebhookUrl?: string;
  clips: GeneratedClip[];
  projects: VideoProject[];
  activeClipId?: string | null;
  onSelectClip?: (clipId: string) => void;
  projectSourceVideos?: Record<string, { url: string; fileName: string; driveFileId?: string }>;
  onAttachProjectSourceVideo?: (
    projectId: string,
    url: string,
    fileName: string,
    driveFileId?: string
  ) => void;
  onConnectDrive: () => Promise<void>;
  onConnectYouTube: () => Promise<void>;
  onRequestSaveToDrive: (fileName: string, content: string, mimeType: string) => Promise<void>;
  onRequestSaveVideoToDrive: (
    fileName: string,
    blob: Blob,
    mimeType?: string,
    afterSave?: (savedFile: DriveFileItem) => Promise<void>,
    options?: {
      signal?: AbortSignal;
      onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void;
    }
  ) => Promise<DriveFileItem | null | void>;
  onPublishClipThroughDrive?: (
    clip: GeneratedClip,
    options: {
      privacyStatus: PrivacyStatus;
      publishNow: boolean;
      sourceVideoUrl?: string | null;
      driveSourceFileId?: string;
      driveSourceFileName?: string;
      hasUploadedVideo?: boolean;
      autoSaveToDrive?: boolean;
      stayInStudio?: boolean;
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => Promise<{
    mode: 'youtube' | 'sandbox';
    uploadedToYouTube: boolean;
    status: 'published' | 'scheduled';
    youtubeVideoId: string;
    requestLog: string;
    driveFileId?: string;
    driveFileUrl?: string;
    driveFileName?: string;
    fileSizeBytes?: number;
    mimeType?: string;
  } | void>;
  onBatchUploadAllClips?: (
    projectId: string,
    options: {
      privacyStatus: PrivacyStatus;
      scheduledFor?: string;
      sourceVideoUrl?: string | null;
      driveSourceFileId?: string;
      driveSourceFileName?: string;
      hasUploadedVideo?: boolean;
      uploadedVideoEl?: HTMLVideoElement | null;
      signal?: AbortSignal;
      onClipProgress?: (info: {
        index: number;
        total: number;
        clip: GeneratedClip;
        stage?: string;
        progressEvent?: RenderProgressEvent;
      }) => void;
    }
  ) => Promise<{
    total: number;
    succeeded: number;
    failed: Array<{ clipId: string; clipTitle: string; error: string }>;
  }>;
  onLoadVideoToStudio: (file: DriveFileItem, clip?: GeneratedClip) => Promise<void>;
  onUploadDriveVideoToYouTube: (
    file: DriveFileItem,
    clip?: GeneratedClip,
    privacyStatus?: PrivacyStatus,
    options?: {
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => Promise<{
    mode: 'youtube' | 'sandbox';
    uploadedToYouTube: boolean;
    status: 'published' | 'scheduled';
    youtubeVideoId: string;
    requestLog: string;
    driveFileId?: string;
    driveFileUrl?: string;
    driveFileName?: string;
    fileSizeBytes?: number;
    mimeType?: string;
  } | void>;
  onRequestDeleteFromDrive: (file: DriveFileItem) => Promise<void>;
  driveRefreshNonce: number;
}

function isDriveVideoFile(file: DriveFileItem): boolean {
  const mime = (file.mimeType || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    mime.startsWith('video/') ||
    name.endsWith('.mp4') ||
    name.endsWith('.webm') ||
    name.endsWith('.mov')
  );
}

function formatDriveSize(sizeStr?: string): string {
  const bytes = Number(sizeStr || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const DriveAssetsView: React.FC<DriveAssetsViewProps> = ({
  driveAccessToken,
  hasYouTubeToken,
  n8nWebhookUrl,
  clips,
  projects,
  activeClipId,
  onSelectClip,
  projectSourceVideos,
  onAttachProjectSourceVideo,
  onConnectDrive,
  onConnectYouTube,
  onRequestSaveToDrive,
  onRequestSaveVideoToDrive,
  onPublishClipThroughDrive,
  onBatchUploadAllClips,
  onLoadVideoToStudio,
  onUploadDriveVideoToYouTube,
  onRequestDeleteFromDrive,
  driveRefreshNonce,
}) => {
  const driveLocalFileRef = React.useRef<HTMLInputElement | null>(null);
  const fileListSectionRef = React.useRef<HTMLDivElement | null>(null);
  const lastDriveActionRef = React.useRef<'save-drive' | 'auto-drive-youtube' | null>(null);
  const activeBatchClipIndexRef = React.useRef<number>(-1);
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceGateMessage, setSourceGateMessage] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string>(activeClipId || clips[0]?.id || '');
  const [uploadPrivacy, setUploadPrivacy] = useState<PrivacyStatus>('public');
  const [isRenderingMp4, setIsRenderingMp4] = useState(false);
  const [isSendingN8n, setIsSendingN8n] = useState(false);
  const [n8nResult, setN8nResult] = useState<{ clipsSent: number; status: number } | null>(null);
  const [renderStage, setRenderStage] = useState<string | null>(null);
  const [activeFileActionId, setActiveFileActionId] = useState<string | null>(null);
  const [uploadedResult, setUploadedResult] = useState<{
    fileName: string;
    videoId: string;
  } | null>(null);
  const [renderModalSnapshot, setRenderModalSnapshot] = useState<RenderProgressSnapshot | null>(null);
  const renderAbortRef = React.useRef<AbortController | null>(null);

  useEffect(() => {
    if (activeClipId && clips.some((c) => c.id === activeClipId)) {
      setSelectedClipId(activeClipId);
    }
  }, [activeClipId, clips]);

  const startRenderModal = (workflow: RenderWorkflowKind, clipTitle: string) => {
    renderAbortRef.current?.abort();
    const ctrl = new AbortController();
    renderAbortRef.current = ctrl;
    setRenderModalSnapshot(createInitialRenderSnapshot(workflow, clipTitle));
    return ctrl;
  };

  const pushRenderEvent = (ev: RenderProgressEvent) => {
    setRenderModalSnapshot((prev) => (prev ? applyRenderProgressEvent(prev, ev) : prev));
  };

  const completeRenderModal = (extras: {
    stageLabel: string;
    detailText?: string;
    youtubeVideoId?: string;
    driveFileUrl?: string;
    driveFileName?: string;
    fileSizeBytes?: number;
    mimeType?: string;
  }) => {
    setRenderModalSnapshot((prev) =>
      prev
        ? {
            ...applyRenderProgressEvent(prev, {
              phase: 'completed',
              phasePercent: 100,
              stageLabel: extras.stageLabel,
              detailText: extras.detailText || 'Your 9:16 vertical Short is ready.',
            }),
            youtubeVideoId: extras.youtubeVideoId ?? prev.youtubeVideoId,
            driveFileUrl: extras.driveFileUrl ?? prev.driveFileUrl,
            driveFileName: extras.driveFileName ?? prev.driveFileName,
            fileSizeBytes: extras.fileSizeBytes ?? prev.fileSizeBytes,
            mimeType: extras.mimeType ?? prev.mimeType,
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
    setRenderStage(null);
    setIsRenderingMp4(false);
    setActiveFileActionId(null);
  };

  const fetchFiles = async () => {
    if (!driveAccessToken) return;
    setIsLoading(true);
    setError(null);
    try {
      const driveFiles = await listDriveFilesDirect(driveAccessToken);
      setFiles(driveFiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive lookup failed.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (driveAccessToken) {
      void fetchFiles();
    }
  }, [driveAccessToken, driveRefreshNonce]);

  const selectedClip = clips.find((c) => c.id === selectedClipId) || clips[0];
  const selectedProject =
    selectedClip ? projects.find((p) => p.id === selectedClip.projectId) || null : projects[0] || null;
  const selectedProjectClips = selectedProject
    ? clips.filter((c) => c.projectId === selectedProject.id)
    : [];
  const n8nDispatchClips = selectedProjectClips.length > 0 ? selectedProjectClips : clips;
  const hasN8nWebhook = Boolean(n8nWebhookUrl?.trim());

  const handleSendAllToN8n = async () => {
    if (!hasN8nWebhook || n8nDispatchClips.length === 0) return;
    setIsSendingN8n(true);
    setError(null);
    setN8nResult(null);
    try {
      const res = await sendClipsToN8nWebhook({
        webhookUrl: n8nWebhookUrl!,
        project: selectedProject,
        clips: n8nDispatchClips,
        privacyStatus: uploadPrivacy,
      });
      setN8nResult({ clipsSent: res.clipsSent, status: res.status });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to dispatch clips to n8n.');
    } finally {
      setIsSendingN8n(false);
    }
  };

  const handleExportSelectedClip = async () => {
    if (!selectedClip) return;
    await onRequestSaveToDrive(
      `ClipPulse_${selectedClip.id}_Script.md`,
      generateEditScript(selectedClip, selectedProject),
      'text/plain'
    );
  };

  const attachedDriveSource = selectedClip ? projectSourceVideos?.[selectedClip.projectId] : undefined;

  useEffect(() => {
    if (attachedDriveSource) {
      setSourceGateMessage(null);
    }
  }, [attachedDriveSource, selectedClipId]);

  const handleAttachLocalMp4Here = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedClip) return;
    const url = URL.createObjectURL(file);
    onAttachProjectSourceVideo?.(selectedClip.projectId, url, file.name);
    setError(null);
    setSourceGateMessage(null);
    if (lastDriveActionRef.current === 'auto-drive-youtube') {
      lastDriveActionRef.current = null;
      void handleRenderSaveAndUploadToYouTube(url);
    } else if (lastDriveActionRef.current === 'save-drive') {
      lastDriveActionRef.current = null;
      void handleSaveSelectedMp4ToDrive(url);
    }
  };

  const handleSaveSelectedMp4ToDrive = async (
    overrideSourceUrl?: string,
    overrideDriveMeta?: { fileId: string; fileName: string }
  ) => {
    if (!selectedClip) return;
    lastDriveActionRef.current = 'save-drive';
    const srcUrl = overrideSourceUrl || projectSourceVideos?.[selectedClip.projectId]?.url || null;
    if (!srcUrl) {
      setSourceGateMessage(SOURCE_REQUIRED);
      setError(null);
      return;
    }

    const ctrl = startRenderModal('save-drive', selectedClip.title);
    setIsRenderingMp4(true);
    setError(null);
    setSourceGateMessage(null);
    setRenderStage('Rendering real 9:16 Short + ducked music to .mp4...');
    try {
      const attachedEntry = projectSourceVideos?.[selectedClip.projectId];
      const rendered = await renderVerticalShortVideo({
        clip: selectedClip,
        project: selectedProject,
        sourceVideoUrl: srcUrl,
        driveSourceFileId: overrideDriveMeta?.fileId ?? attachedEntry?.driveFileId,
        driveSourceFileName: overrideDriveMeta?.fileName ?? attachedEntry?.fileName,
        hasUploadedVideo: true,
        signal: ctrl.signal,
        onProgress: (stage) => setRenderStage(stage),
        onProgressEvent: pushRenderEvent,
      });
      const ext = rendered.mimeType === 'video/mp4' ? 'mp4' : 'webm';
      const safeSlug = selectedClip.title
        .replace(/#shorts/gi, '')
        .replace(/[^a-z0-9]+/gi, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 36);
      const fileName = `ClipPulse_${safeSlug || selectedClip.id}.${ext}`;
      pushRenderEvent({
        phase: 'saving-drive',
        phasePercent: 4,
        stageLabel: 'Confirm save to Google Drive…',
        detailText: `Ready to save "${fileName}" (${(rendered.blob.size / (1024 * 1024)).toFixed(2)} MB) to Drive.`,
        bytesUploaded: 0,
        bytesTotal: rendered.blob.size,
      });
      const savedFile = await onRequestSaveVideoToDrive(
        fileName,
        rendered.blob,
        rendered.mimeType,
        undefined,
        {
          signal: ctrl.signal,
          onProgress: ({ percent, loadedBytes, totalBytes }) => {
            setRenderStage(`Saving MP4 to Google Drive (${percent}%)...`);
            pushRenderEvent({
              phase: 'saving-drive',
              phasePercent: percent,
              stageLabel: `Saving MP4 to Google Drive (${percent}%)`,
              detailText: `Uploading "${fileName}" to your Google Drive`,
              bytesUploaded: loadedBytes,
              bytesTotal: totalBytes,
            });
          },
        }
      );
      if (savedFile && typeof savedFile === 'object') {
        completeRenderModal({
          stageLabel: 'Saved MP4 to Google Drive',
          detailText: `Saved "${savedFile.name || fileName}" to Google Drive.`,
          driveFileUrl: savedFile.webViewLink,
          driveFileName: savedFile.name || fileName,
          fileSizeBytes: rendered.blob.size,
          mimeType: rendered.mimeType,
        });
      } else {
        setRenderModalSnapshot(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Failed to render & save MP4 to Google Drive.';
      failRenderModal(msg);
      setError(msg);
    } finally {
      setRenderStage(null);
      setIsRenderingMp4(false);
    }
  };

  const handleRenderSaveAndUploadToYouTube = async (overrideSourceUrl?: string) => {
    if (!selectedClip || !onPublishClipThroughDrive) return;
    if (!hasYouTubeToken) {
      setError('Connect your YouTube channel first to upload automated Drive MP4s to YouTube.');
      return;
    }
    lastDriveActionRef.current = 'auto-drive-youtube';
    const attachedEntry = projectSourceVideos?.[selectedClip.projectId];
    const srcUrl = overrideSourceUrl || attachedEntry?.url || null;
    if (!srcUrl) {
      setSourceGateMessage(SOURCE_REQUIRED);
      setError(null);
      return;
    }

    const ctrl = startRenderModal('auto-drive-youtube', selectedClip.title);
    setIsRenderingMp4(true);
    setError(null);
    setSourceGateMessage(null);
    setUploadedResult(null);
    setRenderStage('Rendering 9:16 MP4 → Saving to Drive → Uploading to YouTube...');
    try {
      const res = await onPublishClipThroughDrive(selectedClip, {
        privacyStatus: uploadPrivacy,
        publishNow: true,
        sourceVideoUrl: srcUrl,
        driveSourceFileId: attachedEntry?.driveFileId,
        driveSourceFileName: attachedEntry?.fileName,
        hasUploadedVideo: true,
        autoSaveToDrive: true,
        stayInStudio: true,
        signal: ctrl.signal,
        onProgress: (stage) => setRenderStage(stage),
        onProgressEvent: pushRenderEvent,
      });
      if (res && res.uploadedToYouTube) {
        setUploadedResult({
          fileName: res.driveFileName || selectedClip.title,
          videoId: res.youtubeVideoId,
        });
        completeRenderModal({
          stageLabel: 'Saved to Drive & Uploaded to YouTube',
          detailText: res.driveFileName
            ? `Archived "${res.driveFileName}" on Drive & published to YouTube (${res.youtubeVideoId})`
            : `YouTube Video ID: ${res.youtubeVideoId}`,
          youtubeVideoId: res.mode === 'youtube' ? res.youtubeVideoId : undefined,
          driveFileUrl: res.driveFileUrl,
          driveFileName: res.driveFileName,
          fileSizeBytes: res.fileSizeBytes,
          mimeType: res.mimeType,
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to render, save to Drive & upload to YouTube.';
      failRenderModal(msg);
      setError(msg);
    } finally {
      setRenderStage(null);
      setIsRenderingMp4(false);
    }
  };

  const handleBatchUploadProjectToYouTube = async () => {
    if (!selectedProject || !onBatchUploadAllClips || selectedProjectClips.length === 0) return;
    if (!hasYouTubeToken) {
      setError('Connect your YouTube channel first to batch-upload Shorts to YouTube.');
      return;
    }
    const attachedEntry = projectSourceVideos?.[selectedProject.id];
    const srcUrl = attachedEntry?.url || null;
    if (!srcUrl) {
      setSourceGateMessage(SOURCE_REQUIRED);
      setError(null);
      return;
    }

    const total = selectedProjectClips.length;
    const ctrl = startRenderModal('auto-drive-youtube', `Clip 1/${total} · ${selectedProjectClips[0].title}`);
    activeBatchClipIndexRef.current = 0;
    setIsRenderingMp4(true);
    setError(null);
    setSourceGateMessage(null);
    setUploadedResult(null);
    setRenderStage(`Batch rendering & uploading all ${total} Shorts...`);
    try {
      const res = await onBatchUploadAllClips(selectedProject.id, {
        privacyStatus: uploadPrivacy,
        sourceVideoUrl: srcUrl,
        driveSourceFileId: attachedEntry?.driveFileId,
        driveSourceFileName: attachedEntry?.fileName,
        hasUploadedVideo: true,
        signal: ctrl.signal,
        onClipProgress: ({ index, total: batchTotal, clip, stage, progressEvent }) => {
          if (stage) setRenderStage(stage);
          const isNewClip = activeBatchClipIndexRef.current !== index;
          activeBatchClipIndexRef.current = index;
          setRenderModalSnapshot((prev) => {
            if (!prev) return prev;
            const labeledPrev: RenderProgressSnapshot = {
              ...prev,
              clipTitle: `Clip ${index + 1}/${batchTotal} · ${clip.title}`,
            };
            if (!progressEvent) return labeledPrev;
            return applyRenderProgressEvent(
              labeledPrev,
              isNewClip ? { ...progressEvent, resetMonotonic: true } : progressEvent
            );
          });
        },
      });
      if (res.failed.length > 0) {
        const msg = `Uploaded ${res.succeeded}/${res.total} Shorts. Failed: ${res.failed
          .map((f) => `${f.clipTitle} (${f.error})`)
          .join('; ')}`;
        failRenderModal(msg);
        setError(msg);
      } else {
        completeRenderModal({
          stageLabel: `Uploaded all ${res.total} Shorts (${res.succeeded}/${res.total})`,
          detailText: 'All project clips rendered to MP4, saved to Drive, and uploaded to YouTube.',
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Batch upload failed.';
      failRenderModal(msg);
      setError(msg);
    } finally {
      activeBatchClipIndexRef.current = -1;
      setRenderStage(null);
      setIsRenderingMp4(false);
    }
  };

  const handleUploadFileToYouTube = async (file: DriveFileItem) => {
    const ctrl = startRenderModal('drive-to-youtube-direct', selectedClip?.title || file.name);
    pushRenderEvent({
      phase: 'preparing',
      phasePercent: 30,
      stageLabel: `Preparing "${file.name}" from Google Drive…`,
      detailText: 'Streaming rendered MP4 directly from Drive to YouTube.',
    });
    setActiveFileActionId(file.id);
    setError(null);
    setUploadedResult(null);
    try {
      const res = await onUploadDriveVideoToYouTube(file, selectedClip, uploadPrivacy, {
        signal: ctrl.signal,
        onProgress: (stage) => setRenderStage(stage),
        onProgressEvent: pushRenderEvent,
      });
      if (res && res.uploadedToYouTube) {
        setUploadedResult({ fileName: file.name, videoId: res.youtubeVideoId });
        completeRenderModal({
          stageLabel: 'Uploaded Drive MP4 to YouTube',
          detailText: `Video ID: ${res.youtubeVideoId}`,
          youtubeVideoId: res.youtubeVideoId,
          driveFileUrl: res.driveFileUrl || file.webViewLink,
          driveFileName: res.driveFileName || file.name,
          fileSizeBytes: res.fileSizeBytes,
          mimeType: res.mimeType,
        });
      } else {
        setRenderModalSnapshot(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : 'Failed to upload Drive MP4 to YouTube.';
      failRenderModal(msg);
      setError(msg);
    } finally {
      setRenderStage(null);
      setActiveFileActionId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-xl font-bold text-white">Google Drive MP4 Hub</h2>
          <p className="text-sm text-zinc-400">
            Save rendered 9:16 MP4 Shorts to Google Drive, load source MP4 clips into Shorts Studio,
            or upload any Drive MP4 straight to your connected YouTube channel.
          </p>
        </div>

        {driveAccessToken ? (
          <button
            type="button"
            onClick={() => void fetchFiles()}
            disabled={isLoading}
            className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white inline-flex items-center gap-2 self-start cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh Drive</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void onConnectDrive()}
            className="h-10 px-4 rounded-lg bg-white hover:bg-zinc-100 text-zinc-900 text-xs font-semibold inline-flex items-center gap-2.5 self-start cursor-pointer"
          >
            <svg viewBox="0 0 48 48" className="w-4 h-4 shrink-0" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill="#4285F4"
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill="#FBBC05"
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill="#34A853"
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
            <span>Sign in with Google to Connect Drive</span>
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2.5 p-3.5 rounded-xl bg-red-950/50 border border-red-800/70 text-xs text-red-200"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {uploadedResult && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-700/60 text-xs text-emerald-100"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Uploaded <strong className="text-white">{uploadedResult.fileName}</strong> from Google
              Drive to YouTube (ID: {uploadedResult.videoId}).
            </span>
          </div>
          <a
            href={`https://studio.youtube.com/video/${uploadedResult.videoId}/edit`}
            target="_blank"
            rel="noopener noreferrer"
            className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Open in YouTube Studio</span>
          </a>
        </div>
      )}

      {n8nResult && (
        <div
          role="status"
          data-testid="drive-n8n-status"
          className="flex items-center gap-2.5 p-3.5 rounded-xl bg-emerald-950/40 border border-emerald-700/60 text-xs text-emerald-100"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            Sent {n8nResult.clipsSent} AI clip{n8nResult.clipsSent === 1 ? '' : 's'} to n8n
            automation webhook (HTTP {n8nResult.status}).
          </span>
        </div>
      )}

      {hasN8nWebhook && (
        <div
          data-testid="drive-n8n-bridge-card"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-zinc-900/75 border border-violet-500/35"
        >
          <div className="space-y-0.5 min-w-0">
            <p className="text-xs font-bold text-white">n8n Hands-Free Automation Bridge Ready</p>
            <p className="text-[11px] text-zinc-400">
              Dispatch all {n8nDispatchClips.length} AI clips directly to your n8n workflow (URL →
              n8n → Drive → YouTube) without attaching a local or Drive MP4.
            </p>
          </div>
          <button
            type="button"
            data-testid="drive-send-n8n-btn"
            disabled={isSendingN8n || n8nDispatchClips.length === 0}
            onClick={() => void handleSendAllToN8n()}
            className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {isSendingN8n ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>
              {isSendingN8n
                ? 'Sending to n8n...'
                : `Send All Clips to n8n (${n8nDispatchClips.length})`}
            </span>
          </button>
        </div>
      )}

      {!driveAccessToken ? (
        <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-10 text-center space-y-4">
          <FolderOpen className="w-9 h-9 text-zinc-500 mx-auto" />
          <div className="space-y-1 max-w-md mx-auto">
            <h3 className="text-base font-bold text-white">Connect Google Drive</h3>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Connect Google Drive to save produced 9:16 .mp4 Shorts to your Drive, pull MP4 videos
              from Drive into Shorts Studio, and upload finished Drive MP4s straight to YouTube.
              Access tokens remain strictly in session memory.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onConnectDrive()}
            className="h-10 px-5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <CloudUpload className="w-4 h-4" />
            <span>Connect Google Drive</span>
          </button>
        </div>
      ) : (
        <>
          {/* Save MP4 or Edit Script Package to Google Drive */}
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-5 space-y-1.5">
                <label htmlFor="drive-export-clip" className="block text-xs font-medium text-zinc-300">
                  Target Clip Metadata & Export Package
                </label>
                <select
                  id="drive-export-clip"
                  value={selectedClipId}
                  onChange={(e) => {
                    setSelectedClipId(e.target.value);
                    onSelectClip?.(e.target.value);
                  }}
                  className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                >
                  {clips.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3 space-y-1.5">
                <label htmlFor="drive-upload-privacy" className="block text-xs font-medium text-zinc-300">
                  YouTube Privacy (for Drive Uploads)
                </label>
                <select
                  id="drive-upload-privacy"
                  value={uploadPrivacy}
                  onChange={(e) => setUploadPrivacy(e.target.value as PrivacyStatus)}
                  className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                >
                  <option value="public">Public (Shorts Tab)</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </select>
              </div>

              <div className="md:col-span-4 flex flex-wrap gap-2">
                <input
                  ref={driveLocalFileRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime"
                  onChange={handleAttachLocalMp4Here}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={clips.length === 0 || isRenderingMp4}
                  onClick={() => void handleSaveSelectedMp4ToDrive()}
                  className="flex-1 h-10 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {isRenderingMp4 ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Film className="w-3.5 h-3.5" />
                  )}
                  <span>{isRenderingMp4 ? 'Rendering MP4...' : 'Save MP4 to Drive'}</span>
                </button>
                {onPublishClipThroughDrive && hasYouTubeToken && (
                  <button
                    type="button"
                    disabled={clips.length === 0 || isRenderingMp4}
                    onClick={() => void handleRenderSaveAndUploadToYouTube()}
                    className="h-10 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    <span>Drive → YouTube</span>
                  </button>
                )}
                {onBatchUploadAllClips && hasYouTubeToken && selectedProjectClips.length > 1 && (
                  <button
                    type="button"
                    disabled={isRenderingMp4}
                    onClick={() => void handleBatchUploadProjectToYouTube()}
                    className="h-10 px-3.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    <span>Upload All ({selectedProjectClips.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={!selectedClip}
                  onClick={() => driveLocalFileRef.current?.click()}
                  className="h-10 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5 text-violet-400" />
                  <span>{attachedDriveSource ? 'Change MP4' : 'Load MP4'}</span>
                </button>
                <button
                  type="button"
                  disabled={clips.length === 0}
                  onClick={() => void handleExportSelectedClip()}
                  className="h-10 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <CloudUpload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Save Script</span>
                </button>
              </div>
            </div>

            {!attachedDriveSource && (
              <div
                role={sourceGateMessage ? 'alert' : 'region'}
                data-testid="drive-source-gate"
                className={`flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border text-xs ${
                  sourceGateMessage
                    ? 'bg-amber-950/40 border-amber-700/60 text-amber-100'
                    : 'bg-zinc-950/70 border-zinc-800 text-zinc-300'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      sourceGateMessage ? 'text-amber-400' : 'text-violet-400'
                    }`}
                  />
                  <div className="space-y-0.5">
                    <p className="font-semibold text-white">
                      {sourceGateMessage
                        ? 'Attach source MP4 to automate render, Drive save & YouTube upload'
                        : 'Select source footage for this clip (1-click Drive → YouTube)'}
                    </p>
                    <p className={sourceGateMessage ? 'text-amber-200/90' : 'text-zinc-400'}>
                      YouTube links provide AI clip timestamps & preview only (YouTube blocks downloading MP4s from links). Attach the source MP4 once below, or click <strong>Upload whole file</strong> on an already-rendered MP4 in Drive.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => driveLocalFileRef.current?.click()}
                    className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Load Local MP4</span>
                  </button>
                  {files.some(isDriveVideoFile) && (
                    <select
                      aria-label="Pick Drive video as source"
                      defaultValue=""
                      onChange={async (e) => {
                        const fileId = e.target.value;
                        e.target.value = '';
                        const targetFile = files.find((f) => f.id === fileId);
                        if (!targetFile || !selectedClip || !driveAccessToken) return;
                        setActiveFileActionId(targetFile.id);
                        setError(null);
                        try {
                          const blob = await downloadDriveFileBlobDirect(driveAccessToken, targetFile.id);
                          const objectUrl = URL.createObjectURL(blob);
                          onAttachProjectSourceVideo?.(
                            selectedClip.projectId,
                            objectUrl,
                            targetFile.name,
                            targetFile.id
                          );
                          setSourceGateMessage(null);
                          if (lastDriveActionRef.current === 'auto-drive-youtube') {
                            lastDriveActionRef.current = null;
                            void handleRenderSaveAndUploadToYouTube(objectUrl);
                          } else if (lastDriveActionRef.current === 'save-drive') {
                            lastDriveActionRef.current = null;
                            void handleSaveSelectedMp4ToDrive(objectUrl, {
                              fileId: targetFile.id,
                              fileName: targetFile.name,
                            });
                          }
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : 'Failed to load MP4 from Google Drive.'
                          );
                        } finally {
                          setActiveFileActionId(null);
                        }
                      }}
                      className="h-8 px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      <option value="" disabled>
                        Attach from Drive ({files.filter(isDriveVideoFile).length})
                      </option>
                      {files.filter(isDriveVideoFile).map((vf) => (
                        <option key={vf.id} value={vf.id} className="bg-zinc-900 text-zinc-100">
                          {vf.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}

            {attachedDriveSource && (
              <div className="flex items-center gap-2 text-xs text-emerald-200 bg-emerald-950/30 border border-emerald-800/50 rounded-lg px-3 py-2">
                <Video className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Source MP4 attached: {attachedDriveSource.fileName} (ready for 1-click Save to Drive → YouTube)</span>
              </div>
            )}

            {renderStage && (
              <div className="flex items-center gap-2 text-xs text-violet-200 bg-violet-950/40 border border-violet-700/50 rounded-lg px-3 py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-400 shrink-0" />
                <span>{renderStage}</span>
              </div>
            )}

            {!hasYouTubeToken && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-amber-950/35 border border-amber-800/50 text-xs text-amber-200">
                <span>Connect your YouTube channel to upload any Google Drive MP4 directly to YouTube.</span>
                <button
                  type="button"
                  onClick={() => void onConnectYouTube()}
                  className="h-7 px-3 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Link2 className="w-3 h-3" />
                  <span>Connect YouTube</span>
                </button>
              </div>
            )}
          </div>

          {/* Drive File List */}
          <div ref={fileListSectionRef} className="bg-zinc-900/75 border border-zinc-800 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Your Google Drive Videos & Scripts</h3>
              <span className="text-xs font-mono text-zinc-400 tabular-nums">
                {files.length} items
              </span>
            </div>

            {isLoading ? (
              <div className="p-8 flex items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
                <span>Loading Google Drive files...</span>
              </div>
            ) : files.length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-400">
                No matching MP4 videos or ClipPulse files found yet. Save an MP4 Short above or upload
                a video to your Google Drive.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/80">
                {files.map((file) => {
                  const isVideo = isDriveVideoFile(file);
                  const sizeLabel = formatDriveSize(file.size);
                  const isBusy = activeFileActionId === file.id;
                  return (
                    <div
                      key={file.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-zinc-800/30 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {isVideo ? (
                          <Video className="w-4 h-4 text-emerald-400 shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-violet-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-zinc-100 truncate">{file.name}</p>
                          <p className="text-xs text-zinc-500 font-mono">
                            {file.mimeType}
                            {sizeLabel ? ` · ${sizeLabel}` : ''}
                            {file.modifiedTime
                              ? ` · ${new Date(file.modifiedTime).toLocaleDateString()}`
                              : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isVideo && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={async () => {
                                setActiveFileActionId(file.id);
                                try {
                                  await onLoadVideoToStudio(file, selectedClip);
                                } finally {
                                  setActiveFileActionId(null);
                                }
                              }}
                              className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Scissors className="w-3.5 h-3.5 text-violet-400" />
                              )}
                              <span>Use as source</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy || !hasYouTubeToken}
                              onClick={() => void handleUploadFileToYouTube(file)}
                              title={
                                hasYouTubeToken
                                  ? 'Download this MP4 from Drive and upload it to YouTube'
                                  : 'Connect YouTube Channel first'
                              }
                              className="h-8 px-3 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Upload className="w-3.5 h-3.5" />
                              )}
                              <span>Upload whole file</span>
                            </button>
                          </>
                        )}

                        {file.webViewLink && (
                          <a
                            href={file.webViewLink}
                            target="_blank"
                            rel="noreferrer"
                            className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 inline-flex items-center gap-1.5"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>Open</span>
                          </a>
                        )}
                        <button
                          type="button"
                          aria-label={`Delete ${file.name} from Google Drive`}
                          onClick={() => void onRequestDeleteFromDrive(file)}
                          className="h-8 w-8 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-red-700 hover:text-red-400 text-zinc-400 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <VideoRenderModal
        snapshot={renderModalSnapshot}
        onCancel={handleCancelRender}
        onClose={() => setRenderModalSnapshot(null)}
        onAttachSourceFile={(file) => {
          if (!selectedClip) return;
          const url = URL.createObjectURL(file);
          onAttachProjectSourceVideo?.(selectedClip.projectId, url, file.name);
          setError(null);
          setSourceGateMessage(null);
          if (lastDriveActionRef.current === 'auto-drive-youtube') {
            void handleRenderSaveAndUploadToYouTube(url);
          } else {
            void handleSaveSelectedMp4ToDrive(url);
          }
        }}
        onPickDriveSource={() => {
          setRenderModalSnapshot(null);
          fileListSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
      />
    </div>
  );
};
