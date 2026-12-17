import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarPlus,
  Check,
  CheckCircle2,
  CloudUpload,
  CopyCheck,
  Crop,
  Download,
  ExternalLink,
  Eye,
  FileJson,
  FileText,
  Film,
  FolderOpen,
  Layers,
  Link2,
  Loader2,
  Music,
  Pause,
  Play,
  Scissors,
  ShieldCheck,
  Sparkles,
  SplitSquareHorizontal,
  Upload,
  Users,
  Video,
  Volume2,
  VolumeX,
  Wand2,
} from 'lucide-react';
import type {
  BackgroundMusicTrackId,
  CaptionStylePreset,
  ClipCutSegment,
  ColorGradePreset,
  CopyrightAudioMode,
  CropFramingMode,
  CropSpotlightKeyframe,
  CutTransitionType,
  DriveFileItem,
  GeneratedClip,
  PrivacyStatus,
  VideoProject,
} from '../types/studio';
import {
  buildDefaultCutList,
  buildYouTubeClipStreamUrl,
  computeCopyrightSafetyScore,
  computeDuckingGain,
  computeEffectiveCutDuration,
  formatSeconds,
  generateCapCutJson,
  generateEditScript,
  generateSrt,
  getActiveCaption,
  getActiveCutAtTime,
  getColorGradeFilter,
  getInterpolatedSpotlightAtTime,
  saveClipStudioPrefs,
  splitCutAtTime,
} from '../utils/studioLogic';
import { extractVideoSampleFrames, renderVerticalShortVideo } from '../utils/videoRenderer';
import {
  listDriveFilesDirect,
  OAUTH_GCP_PROJECT_ID,
  YOUTUBE_API_ENABLE_URL,
} from '../utils/googleApiClient';
import {
  getMusicTrackById,
  renderMusicTrackBuffer,
  ROYALTY_FREE_MUSIC_TRACKS,
} from '../utils/musicEngine';

interface ShortsStudioViewProps {
  projects: VideoProject[];
  clips: GeneratedClip[];
  selectedProjectId: string | null;
  selectedClipId: string | null;
  brandVoicePrompt: string;
  hasYouTubeToken: boolean;
  driveAccessToken: string | null;
  driveRefreshNonce?: number;
  studioLoadedVideo?: { url: string; fileName: string } | null;
  projectSourceVideos?: Record<string, { url: string; fileName: string }>;
  onAttachProjectSourceVideo?: (projectId: string, url: string, fileName: string) => void;
  connectedChannelTitle?: string;
  onConnectYouTube: () => Promise<void>;
  onConnectDrive: () => Promise<void>;
  onSelectProject: (projectId: string) => void;
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clip: GeneratedClip) => Promise<void>;
  onApplyStyleToAll?: (clip: GeneratedClip) => Promise<void>;
  onQueueAllProjectClips?: (projectId: string, privacyStatus: PrivacyStatus) => Promise<void>;
  onScheduleClip: (
    clip: GeneratedClip,
    options: {
      privacyStatus: PrivacyStatus;
      scheduledFor?: string;
      publishNow: boolean;
      uploadedVideoEl?: HTMLVideoElement | null;
      sourceVideoUrl?: string | null;
      hasUploadedVideo?: boolean;
      videoStartsAtClipStart?: boolean;
      preRenderedVideo?: { blob: Blob; mimeType: string } | null;
      stayInStudio?: boolean;
      onProgress?: (stage: string) => void;
    }
  ) => Promise<{
    mode: 'youtube' | 'sandbox';
    uploadedToYouTube: boolean;
    status: 'published' | 'scheduled';
    youtubeVideoId: string;
    requestLog: string;
  } | void>;
  onSaveExportToDrive: (fileName: string, content: string, mimeType: string) => Promise<void>;
  onSaveVideoToDrive: (
    fileName: string,
    blob: Blob,
    mimeType?: string,
    afterSave?: (savedFile: DriveFileItem) => Promise<void>
  ) => Promise<void>;
  onLoadDriveVideoToStudio: (file: DriveFileItem) => Promise<void>;
  onUploadDriveFileToYouTube: (
    file: DriveFileItem,
    options?: {
      clip?: GeneratedClip;
      privacyStatus?: PrivacyStatus;
      scheduledFor?: string;
      stayInStudio?: boolean;
      onProgress?: (stage: string) => void;
    }
  ) => Promise<{
    mode: 'youtube' | 'sandbox';
    uploadedToYouTube: boolean;
    status: 'published' | 'scheduled';
    youtubeVideoId: string;
    requestLog: string;
  } | void>;
}

const CAPTION_PRESETS: Array<{
  id: CaptionStylePreset;
  label: string;
  previewClass: string;
  highlightClass: string;
}> = [
  {
    id: 'bold-yellow',
    label: 'Bold Yellow Pop',
    previewClass: 'text-white font-extrabold uppercase tracking-tight drop-shadow-[0_3px_0_rgba(0,0,0,0.95)]',
    highlightClass: 'text-yellow-300',
  },
  {
    id: 'neon-cyan',
    label: 'Neon Cyan Glow',
    previewClass: 'text-cyan-100 font-bold tracking-tight drop-shadow-[0_0_12px_rgba(34,211,238,0.85)]',
    highlightClass: 'text-cyan-300',
  },
  {
    id: 'minimal-white',
    label: 'Minimal White Box',
    previewClass: 'text-zinc-950 font-semibold bg-white/95 px-3 py-1 rounded-md shadow-lg',
    highlightClass: 'text-violet-700 font-bold',
  },
  {
    id: 'viral-karaoke',
    label: 'Viral Karaoke',
    previewClass: 'text-white font-extrabold tracking-tight drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]',
    highlightClass: 'bg-emerald-500 text-zinc-950 px-1.5 py-0.5 rounded',
  },
];

function downloadBlob(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export const ShortsStudioView: React.FC<ShortsStudioViewProps> = ({
  projects,
  clips,
  selectedProjectId,
  selectedClipId,
  brandVoicePrompt,
  hasYouTubeToken,
  driveAccessToken,
  driveRefreshNonce = 0,
  studioLoadedVideo,
  projectSourceVideos,
  onAttachProjectSourceVideo,
  connectedChannelTitle,
  onConnectYouTube,
  onConnectDrive,
  onSelectProject,
  onSelectClip,
  onUpdateClip,
  onApplyStyleToAll,
  onQueueAllProjectClips,
  onScheduleClip,
  onSaveExportToDrive,
  onSaveVideoToDrive,
  onLoadDriveVideoToStudio,
  onUploadDriveFileToYouTube,
}) => {
  const activeProject =
    projects.find((p) => p.id === selectedProjectId) || projects[0] || null;

  const projectClips = useMemo(
    () => (activeProject ? clips.filter((c) => c.projectId === activeProject.id) : clips),
    [activeProject, clips]
  );

  const activeClip =
    projectClips.find((c) => c.id === selectedClipId) || projectClips[0] || null;

  // Local editor draft state (persisted on Save / Regenerate / Schedule to avoid keystroke Firestore writes)
  const [draft, setDraft] = useState<GeneratedClip | null>(activeClip);
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [safeZoneMode, setSafeZoneMode] = useState<'none' | 'youtube' | 'reels'>('youtube');
  const [previewSource, setPreviewSource] = useState<'youtube' | 'studio'>('studio');
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [isSavingMp4ToDrive, setIsSavingMp4ToDrive] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [realVideoGate, setRealVideoGate] = useState<{
    action: 'render' | 'publish' | 'schedule' | 'drive-save' | 'drive-upload';
    message: string;
  } | null>(null);
  const [publishProgress, setPublishProgress] = useState<string | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishResult, setPublishResult] = useState<{
    mode: 'youtube' | 'sandbox';
    youtubeVideoId: string;
    status: 'published' | 'scheduled';
    privacy: PrivacyStatus;
  } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uploadedVideoUrl, setUploadedVideoUrl] = useState<string | null>(null);
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [autoYoutubeClipUrl, setAutoYoutubeClipUrl] = useState<string | null>(null);
  const [videoLoadState, setVideoLoadState] = useState<'idle' | 'loading' | 'ready' | 'fallback_embed'>('idle');
  const [videoRetryNonce, setVideoRetryNonce] = useState(0);
  const [isMuted, setIsMuted] = useState(true);
  const [publishPrivacy, setPublishPrivacy] = useState<PrivacyStatus>('public');
  const [scheduleDateTime, setScheduleDateTime] = useState(() => {
    const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 16);
  });

  // Google Drive MP4 Picker state
  const [showDrivePicker, setShowDrivePicker] = useState(false);
  const [driveVideos, setDriveVideos] = useState<DriveFileItem[]>([]);
  const [isLoadingDriveVideos, setIsLoadingDriveVideos] = useState(false);
  const [drivePickerError, setDrivePickerError] = useState<string | null>(null);
  const [busyDriveFileId, setBusyDriveFileId] = useState<string | null>(null);

  // Background Music Audition & Live Auto-Ducking Preview state
  const [auditioningTrackId, setAuditioningTrackId] = useState<BackgroundMusicTrackId | null>(null);

  // AI Speaker Spotlight & Dynamic Active-Speaker Tracking state
  const [isAnalyzingSpotlight, setIsAnalyzingSpotlight] = useState(false);
  const [spotlightError, setSpotlightError] = useState<string | null>(null);
  const [spotlightHint, setSpotlightHint] = useState<{
    recommendedCropMode: CropFramingMode;
    modelUsed: string;
    framesAnalyzed: number;
  } | null>(null);

  const phonePreviewRef = useRef<HTMLDivElement | null>(null);
  const uploadedVideoRef = useRef<HTMLVideoElement | null>(null);
  const youtubeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localObjectUrlRef = useRef<string | null>(null);
  const musicCtxRef = useRef<AudioContext | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);
  const musicSrcRef = useRef<AudioBufferSourceNode | null>(null);
  const activeMusicKeyRef = useRef<string>('');
  const auditionTimerRef = useRef<number | null>(null);
  const spotlightAutoKeyRef = useRef<string>('');

  useEffect(() => {
    setDraft(activeClip);
    setCurrentTime(0);
    setStatusMessage(null);
    setErrorMessage(null);
    setPublishProgress(null);
    setPublishError(null);
    setPublishResult(null);
    setRealVideoGate(null);
    setSpotlightError(null);
    setSpotlightHint(null);
    if (activeClip) {
      setPublishPrivacy(activeClip.privacyStatus || 'public');
    }
  }, [activeClip?.id]);

  // Restore any source MP4 already loaded for the active project across tabs
  useEffect(() => {
    if (!activeProject?.id) return;
    const saved = projectSourceVideos?.[activeProject.id];
    if (saved?.url && uploadedVideoUrl !== saved.url) {
      setUploadedVideoUrl(saved.url);
      setLoadedFileName(saved.fileName);
      setPreviewSource('studio');
      setRealVideoGate(null);
      setPublishError(null);
    }
  }, [activeProject?.id, projectSourceVideos?.[activeProject?.id || '']?.url]);

  // Sync MP4 loaded from Google Drive Assets into the Studio viewport
  useEffect(() => {
    if (!studioLoadedVideo?.url) return;
    setUploadedVideoUrl(studioLoadedVideo.url);
    setLoadedFileName(studioLoadedVideo.fileName);
    setPreviewSource('studio');
    setRealVideoGate(null);
    setPublishError(null);
    setStatusMessage(`Loaded "${studioLoadedVideo.fileName}" from Google Drive — ready for 9:16 MP4 export & upload.`);
  }, [studioLoadedVideo?.url, studioLoadedVideo?.fileName]);

  // Load Google Drive MP4 files when Drive is connected and picker is opened or refreshed
  useEffect(() => {
    if (!driveAccessToken || !showDrivePicker) {
      if (!driveAccessToken) setDriveVideos([]);
      return;
    }
    let cancelled = false;
    setIsLoadingDriveVideos(true);
    setDrivePickerError(null);
    void listDriveFilesDirect(driveAccessToken)
      .then((files) => {
        if (cancelled) return;
        const videosOnly = files.filter(
          (f) => f.mimeType?.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(f.name || '')
        );
        setDriveVideos(videosOnly);
      })
      .catch((err) => {
        if (!cancelled) {
          setDrivePickerError(err instanceof Error ? err.message : 'Failed to list Google Drive MP4 files.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingDriveVideos(false);
      });
    return () => {
      cancelled = true;
    };
  }, [driveAccessToken, driveRefreshNonce, showDrivePicker]);

  // Automatically probe & extract the real timestamp-trimmed MP4 clip from the YouTube link.
  // If YouTube's datacenter bot-check restricts server extraction for a specific video, seamlessly
  // switch to the Chromeless Overscanned 9:16 YouTube Video Player (zero console errors, real video always!).
  useEffect(() => {
    if (uploadedVideoUrl) {
      setAutoYoutubeClipUrl(null);
      setVideoLoadState('ready');
      return;
    }
    if (!activeProject || !draft) {
      setAutoYoutubeClipUrl(null);
      setVideoLoadState('idle');
      return;
    }
    const streamCandidate = buildYouTubeClipStreamUrl(
      activeProject.youtubeVideoId,
      draft.startTime,
      draft.endTime
    );
    if (!streamCandidate) {
      setAutoYoutubeClipUrl(null);
      setVideoLoadState('idle');
      return;
    }

    let cancelled = false;
    const statusUrl = streamCandidate.replace('/api/youtube/clip-video', '/api/youtube/clip-status');
    setVideoLoadState('loading');

    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(statusUrl);
        const data = (await res.json().catch(() => null)) as {
          available?: boolean;
          streamUrl?: string;
        } | null;
        if (cancelled) return;
        if (res.ok && data?.available && data.streamUrl) {
          const urlWithNonce =
            videoRetryNonce > 0 ? `${data.streamUrl}&r=${videoRetryNonce}` : data.streamUrl;
          setAutoYoutubeClipUrl(urlWithNonce);
          setVideoLoadState('loading');
        } else {
          setAutoYoutubeClipUrl(null);
          setVideoLoadState('fallback_embed');
        }
      } catch {
        if (!cancelled) {
          setAutoYoutubeClipUrl(null);
          setVideoLoadState('fallback_embed');
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [uploadedVideoUrl, activeProject?.youtubeVideoId, draft?.startTime, draft?.endTime, videoRetryNonce]);

  const activeVideoUrl = uploadedVideoUrl || autoYoutubeClipUrl;
  const videoStartsAtClipStart = !uploadedVideoUrl && Boolean(autoYoutubeClipUrl);

  const [isApplyingAll, setIsApplyingAll] = useState(false);
  const [isQueueingAll, setIsQueueingAll] = useState(false);

  const activeCuts = useMemo(
    () => (draft ? buildDefaultCutList(draft) : []),
    [draft]
  );

  const clipDuration = useMemo(() => {
    if (!draft) return 30;
    const eff = computeEffectiveCutDuration(activeCuts);
    return Math.max(4, eff || Math.max(5, draft.endTime - draft.startTime));
  }, [draft, activeCuts]);

  // Synchronized multi-cut playback loop for 9:16 preview
  useEffect(() => {
    if (!isPlaying || !draft) return;
    const interval = window.setInterval(() => {
      setCurrentTime((prev) => {
        const next = prev + 0.1;
        return next >= clipDuration ? 0 : Number(next.toFixed(2));
      });
    }, 100);
    return () => window.clearInterval(interval);
  }, [isPlaying, clipDuration, draft?.id]);

  // Sync active video (real YouTube MP4 clip or local MP4) playback + mute state
  useEffect(() => {
    const vid = uploadedVideoRef.current;
    if (vid && activeVideoUrl && draft) {
      vid.muted = isMuted;
      if (isPlaying) {
        void vid.play().catch(() => {});
      } else {
        vid.pause();
      }
    }
    // Also control chromeless YouTube iframe via postMessage API when active
    const frameWin = youtubeIframeRef.current?.contentWindow;
    if (frameWin) {
      try {
        frameWin.postMessage(
          JSON.stringify({ event: 'command', func: isPlaying ? 'playVideo' : 'pauseVideo', args: [] }),
          '*'
        );
        frameWin.postMessage(
          JSON.stringify({ event: 'command', func: isMuted ? 'mute' : 'unMute', args: [] }),
          '*'
        );
      } catch {
        // Ignore cross-origin postMessage startup race
      }
    }
  }, [isPlaying, isMuted, activeVideoUrl, videoLoadState, previewSource, draft?.id]);

  // Sync timestamp & multi-cut dead-air jump cuts frame-accurately on real video
  useEffect(() => {
    const vid = uploadedVideoRef.current;
    if (!vid || !activeVideoUrl || !draft || videoLoadState !== 'ready') return;
    const cutState = getActiveCutAtTime(activeCuts, currentTime);
    if (Number.isFinite(vid.duration) && vid.duration > 0) {
      const effectiveOffset =
        videoStartsAtClipStart || vid.duration <= (draft.startTime || 0) + 2
          ? 0
          : draft.startTime || 0;
      const targetSec = effectiveOffset + cutState.sourceOffsetSec;
      const clamped = Math.max(0, Math.min(vid.duration - 0.1, targetSec));
      if (!isPlaying ? Math.abs(vid.currentTime - clamped) > 0.08 : Math.abs(vid.currentTime - clamped) > 0.65) {
        vid.currentTime = clamped;
      }
    }
  }, [currentTime, isPlaying, activeVideoUrl, videoLoadState, videoStartsAtClipStart, draft, activeCuts]);

  const stopMusicPlayback = () => {
    if (auditionTimerRef.current !== null) {
      window.clearTimeout(auditionTimerRef.current);
      auditionTimerRef.current = null;
    }
    if (musicSrcRef.current) {
      try {
        musicSrcRef.current.stop();
        musicSrcRef.current.disconnect();
      } catch {
        // ignore
      }
      musicSrcRef.current = null;
    }
    activeMusicKeyRef.current = '';
  };

  useEffect(() => {
    return () => {
      stopMusicPlayback();
      if (musicCtxRef.current) {
        void musicCtxRef.current.close().catch(() => {});
        musicCtxRef.current = null;
      }
    };
  }, []);

  const ensureAndPlayMusicTrack = async (
    trackId: Exclude<BackgroundMusicTrackId, 'none'>,
    initialGain: number
  ) => {
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;

    if (!musicCtxRef.current || musicCtxRef.current.state === 'closed') {
      musicCtxRef.current = new AudioContextCtor();
    }
    const ctx = musicCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') return;

    const key = trackId;
    if (activeMusicKeyRef.current === key && musicSrcRef.current) {
      return;
    }
    stopMusicPlayback();

    const buffer = await renderMusicTrackBuffer(ctx.sampleRate, trackId, 8);
    if (!musicCtxRef.current || musicCtxRef.current.state === 'closed') return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0, initialGain), ctx.currentTime);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    musicSrcRef.current = src;
    musicGainRef.current = gain;
    activeMusicKeyRef.current = key;
  };

  const activeCutStateForMusic = draft ? getActiveCutAtTime(activeCuts, currentTime) : null;
  const activeCaptionForMusic =
    draft && activeCutStateForMusic
      ? getActiveCaption(draft.captions || [], activeCutStateForMusic.sourceOffsetSec) ||
        getActiveCaption(draft.captions || [], currentTime)
      : null;
  const showOutroForMusic = Boolean(
    draft && clipDuration - currentTime <= 1.6 && Boolean((draft.outroCta || '').trim())
  );
  const currentDucking = draft
    ? computeDuckingGain({
        musicVolume: draft.backgroundMusicVolume ?? 35,
        autoDucking: draft.autoDuckingEnabled !== false,
        speechEnergy: 0,
        captionActive: auditioningTrackId ? false : Boolean(activeCaptionForMusic),
        isOutro: auditioningTrackId ? true : showOutroForMusic,
        duckingDepthPercent: draft.duckingDepthPercent ?? 75,
      })
    : { effectiveGain: 0, gainReductionDb: 0, isDucking: false };

  // Start/stop upbeat WebAudio track when auditioning OR playing unmuted preview
  useEffect(() => {
    if (!draft) {
      stopMusicPlayback();
      return;
    }
    const targetTrack = auditioningTrackId || (draft.backgroundMusicTrackId || 'neon-pulse');
    const shouldPlay =
      targetTrack !== 'none' &&
      (draft.backgroundMusicVolume ?? 35) > 0 &&
      (Boolean(auditioningTrackId) || (isPlaying && !isMuted));

    if (!shouldPlay) {
      stopMusicPlayback();
      return;
    }

    void ensureAndPlayMusicTrack(targetTrack, currentDucking.effectiveGain);
  }, [
    draft?.id,
    draft?.backgroundMusicTrackId,
    draft?.backgroundMusicVolume,
    isPlaying,
    isMuted,
    auditioningTrackId,
  ]);

  // Smooth real-time auto-ducking gain modulation during preview playback
  useEffect(() => {
    const gainNode = musicGainRef.current;
    const ctx = musicCtxRef.current;
    if (!gainNode || !ctx || ctx.state !== 'running') return;
    gainNode.gain.setTargetAtTime(currentDucking.effectiveGain, ctx.currentTime, 0.08);
  }, [currentDucking.effectiveGain]);

  const handleAuditionTrack = (trackId: BackgroundMusicTrackId) => {
    if (!draft) return;
    setDraft({ ...draft, backgroundMusicTrackId: trackId });
    if (trackId === 'none' || auditioningTrackId === trackId) {
      setAuditioningTrackId(null);
      stopMusicPlayback();
      return;
    }
    setAuditioningTrackId(trackId);
    if (auditionTimerRef.current !== null) {
      window.clearTimeout(auditionTimerRef.current);
    }
    auditionTimerRef.current = window.setTimeout(() => {
      setAuditioningTrackId(null);
    }, 8000);
  };

  if (!draft || !activeProject) {
    return (
      <div className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-12 text-center space-y-3">
        <Film className="w-9 h-9 text-zinc-600 mx-auto" />
        <h2 className="text-lg font-bold text-white">No clip selected</h2>
        <p className="text-sm text-zinc-400">
          Generate clips from the Dashboard or select an existing project to open the 9:16 Vertical
          Shorts Studio.
        </p>
      </div>
    );
  }

  const activeCutState = getActiveCutAtTime(activeCuts, currentTime);
  const activeCaption =
    getActiveCaption(draft.captions || [], activeCutState.sourceOffsetSec) ||
    getActiveCaption(draft.captions || [], currentTime);
  const activePreset =
    CAPTION_PRESETS.find((p) => p.id === draft.captionStyle) || CAPTION_PRESETS[0];
  const showHookBanner = currentTime <= 3.2 && Boolean((draft.hookOverlay || '').trim());
  const showOutroCta = clipDuration - currentTime <= 1.6 && Boolean((draft.outroCta || '').trim());

  const handleSaveDraft = async () => {
    setIsSaving(true);
    setErrorMessage(null);
    try {
      await onUpdateClip({
        ...draft,
        startFormatted: formatSeconds(draft.startTime),
        endFormatted: formatSeconds(draft.endTime),
      });
      setStatusMessage('Clip edits saved.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save clip.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRegenerateHook = async () => {
    setIsRegenerating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch('/api/clips/regenerate-hook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: draft.title,
          description: draft.description,
          hookOverlay: draft.hookOverlay,
          nicheTone: activeProject.nicheTone,
          brandVoicePrompt,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to regenerate metadata.');
      }
      const updated: GeneratedClip = {
        ...draft,
        title: data.title || draft.title,
        description: data.description || draft.description,
        hookOverlay: data.hookOverlay || draft.hookOverlay,
        hashtags: Array.isArray(data.hashtags) ? data.hashtags : draft.hashtags,
      };
      setDraft(updated);
      await onUpdateClip(updated);
      setStatusMessage('Refreshed hook and SEO metadata via Gemini 3.5 Flash Lite.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'AI hook regeneration failed.');
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleAnalyzeSpeakerSpotlight = async (isAuto = false) => {
    if (!draft || !activeProject || isAnalyzingSpotlight) return;
    setIsAnalyzingSpotlight(true);
    setSpotlightError(null);
    if (!isAuto) {
      setStatusMessage('Analyzing video frames with Gemini Vision to locate speaking characters...');
    }

    try {
      let sampledFrames: Array<{ timeSec: number; imageBase64: string }> = [];
      if (activeVideoUrl && videoLoadState === 'ready') {
        const vidDur = uploadedVideoRef.current?.duration;
        const effectiveDur =
          Number.isFinite(vidDur) && vidDur && vidDur > 0 && vidDur < clipDuration
            ? vidDur
            : clipDuration;
        sampledFrames = await extractVideoSampleFrames(
          activeVideoUrl,
          videoStartsAtClipStart ? 0 : draft.startTime || 0,
          effectiveDur,
          4
        );
      }

      const res = await fetch('/api/clips/analyze-spotlight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoTitle: `${activeProject.title} — ${draft.title}`,
          nicheTone: activeProject.nicheTone,
          durationSec: clipDuration,
          startTime: draft.startTime,
          captions: draft.captions || [],
          youtubeUrl: activeProject.youtubeUrl,
          frames: sampledFrames,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
        recommendedCropMode?: CropFramingMode;
        sceneSummary?: string;
        keyframes?: CropSpotlightKeyframe[];
        framesAnalyzed?: number;
        modelUsed?: string;
      } | null;

      if (!res.ok || !data?.keyframes?.length) {
        throw new Error(data?.error || 'Could not detect speaker positions.');
      }

      const firstKf = data.keyframes[0];
      const nextMode: CropFramingMode =
        draft.cropMode === 'center-fill' || draft.cropMode === 'split-commentary'
          ? draft.cropMode
          : data.recommendedCropMode || draft.cropMode || 'center-fill';

      const updated: GeneratedClip = {
        ...draft,
        cropMode: nextMode,
        cropFocalX: firstKf?.focalX ?? draft.cropFocalX ?? 50,
        cropFocalY: firstKf?.focalY ?? draft.cropFocalY ?? 42,
        cropKeyframes: data.keyframes,
        aiSpotlightTracking: true,
        aiSpotlightSummary: data.sceneSummary || 'Dynamic speaker tracking active.',
      };

      setDraft(updated);
      saveClipStudioPrefs(updated);
      setSpotlightHint({
        recommendedCropMode: data.recommendedCropMode || 'center-fill',
        modelUsed: data.modelUsed || 'gemini-4-hydrogen',
        framesAnalyzed: Number(data.framesAnalyzed ?? sampledFrames.length),
      });
      if (!isAuto) {
        setStatusMessage(
          `AI Speaker Spotlight mapped ${data.keyframes.length} speaker keyframes${
            data.framesAnalyzed ? ` from ${data.framesAnalyzed} video frames` : ''
          } via ${data.modelUsed || 'gemini-4-hydrogen'}.`
        );
      }
    } catch (err) {
      if (!isAuto) {
        const msg = err instanceof Error ? err.message : 'AI Speaker Spotlight analysis failed.';
        setSpotlightError(msg);
      }
    } finally {
      setIsAnalyzingSpotlight(false);
    }
  };

  // Automatically analyze speaking characters once when a new video stream loads for a clip without keyframes
  useEffect(() => {
    if (!draft || !activeVideoUrl || videoLoadState !== 'ready') return;
    if (Array.isArray(draft.cropKeyframes) && draft.cropKeyframes.length > 0) return;
    const autoKey = `${draft.id}:${activeVideoUrl}`;
    if (spotlightAutoKeyRef.current === autoKey) return;
    spotlightAutoKeyRef.current = autoKey;
    void handleAnalyzeSpeakerSpotlight(true);
  }, [draft?.id, activeVideoUrl, videoLoadState]);

  const handleUploadLocalSource = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    localObjectUrlRef.current = objectUrl;
    setUploadedVideoUrl(objectUrl);
    setLoadedFileName(file.name);
    if (activeProject?.id) {
      onAttachProjectSourceVideo?.(activeProject.id, objectUrl, file.name);
    }
    setPreviewSource('studio');
    setRealVideoGate(null);
    setPublishError(null);
    setStatusMessage(`Loaded "${file.name}" — ready to render 9:16 MP4, save to Google Drive, or upload to YouTube.`);
  };

  const hasDirectMp4Source = Boolean(activeVideoUrl) && videoLoadState === 'ready';

  const makeSafeMp4Name = (mimeType: string) => {
    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const slug = (draft.title || draft.id)
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36);
    return `ClipPulse_${slug || draft.id}_9x16.${ext}`;
  };

  // Client-side 9:16 vertical MP4 export strictly from real video footage (never Studio Canvas cards).
  const handleRenderVerticalVideo = async () => {
    if (!hasDirectMp4Source) {
      setRealVideoGate({
        action: 'render',
        message:
          'YouTube blocked direct server MP4 extraction for this link. Load the raw MP4 from your device or Google Drive so ClipPulse can render your real 9:16 cropped clip with Gemini Speaker Spotlight, captions & music.',
      });
      setPublishProgress(null);
      return;
    }

    setIsExportingVideo(true);
    setErrorMessage(null);
    setPublishError(null);
    setRealVideoGate(null);
    setPublishProgress('Preparing 9:16 vertical MP4...');
    setStatusMessage('Preparing 9:16 vertical MP4...');
    try {
      const rendered = await renderVerticalShortVideo({
        clip: {
          ...draft,
          creatorHandle:
            draft.creatorHandle || connectedChannelTitle || activeProject.channelName || 'clippulse',
        },
        project: activeProject,
        uploadedVideoEl: uploadedVideoRef.current,
        sourceVideoUrl: uploadedVideoUrl || undefined,
        hasUploadedVideo: true,
        videoStartsAtClipStart,
        maxDurationSec: Math.min(18, Math.max(6, Math.round(clipDuration))),
        onProgress: (stage) => {
          setPublishProgress(stage);
          setStatusMessage(stage);
        },
      });

      const fileName = makeSafeMp4Name(rendered.mimeType);
      const dlUrl = URL.createObjectURL(rendered.blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(dlUrl);
      setPublishProgress(null);
      const formatLabel = rendered.mimeType.includes('mp4') ? 'MP4' : 'WebM';
      setStatusMessage(
        `Exported 9:16 ${formatLabel} (${rendered.durationSec}s, ${(rendered.blob.size / (1024 * 1024)).toFixed(2)} MB) with real video, captions & ducked music.`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not render MP4 in this browser. Load a source MP4 or pick one from Google Drive.';
      setErrorMessage(msg);
      setPublishError(msg);
      setPublishProgress(null);
    } finally {
      setIsExportingVideo(false);
    }
  };

  // Renders real 9:16 MP4 -> saves directly to Google Drive -> optionally pulls that exact MP4 from Drive & uploads to YouTube
  const handleSaveMp4ToDrive = async (andUploadToYouTube = false) => {
    if (!driveAccessToken) {
      setStatusMessage('Connect Google Drive first to save MP4 files to Drive.');
      await onConnectDrive();
      return;
    }
    if (andUploadToYouTube && !hasYouTubeToken) {
      setPublishError('Connect your YouTube channel first to upload Drive MP4s directly to YouTube.');
      return;
    }
    if (!hasDirectMp4Source) {
      setRealVideoGate({
        action: andUploadToYouTube ? 'drive-upload' : 'drive-save',
        message:
          'YouTube blocked direct server MP4 extraction for this link. Load a local or Google Drive MP4 first so only your genuine 9:16 Gemini-cropped video clip is saved to Google Drive.',
      });
      return;
    }

    setIsSavingMp4ToDrive(true);
    setErrorMessage(null);
    setPublishError(null);
    setRealVideoGate(null);
    setPublishProgress('Step 1/3 · Rendering real 9:16 MP4 with Gemini framing & ducking...');
    try {
      const rendered = await renderVerticalShortVideo({
        clip: {
          ...draft,
          creatorHandle:
            draft.creatorHandle || connectedChannelTitle || activeProject.channelName || 'clippulse',
        },
        project: activeProject,
        uploadedVideoEl: uploadedVideoRef.current,
        sourceVideoUrl: uploadedVideoUrl || undefined,
        hasUploadedVideo: true,
        videoStartsAtClipStart,
        maxDurationSec: Math.min(18, Math.max(6, Math.round(clipDuration))),
        onProgress: (stage) => {
          setPublishProgress(stage);
          setStatusMessage(stage);
        },
      });

      const fileName = makeSafeMp4Name(rendered.mimeType);
      setPublishProgress(null);
      await onSaveVideoToDrive(
        fileName,
        rendered.blob,
        rendered.mimeType,
        andUploadToYouTube
          ? async (savedFile) => {
              setIsPublishing(true);
              try {
                const res = await onUploadDriveFileToYouTube(savedFile, {
                  clip: draft,
                  privacyStatus: publishPrivacy,
                  stayInStudio: true,
                  onProgress: (stage) => {
                    setPublishProgress(stage);
                    setStatusMessage(stage);
                  },
                });
                if (res) {
                  setPublishResult({
                    mode: res.mode,
                    youtubeVideoId: res.youtubeVideoId,
                    status: res.status,
                    privacy: publishPrivacy,
                  });
                }
              } finally {
                setPublishProgress(null);
                setIsPublishing(false);
              }
            }
          : undefined
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to prepare MP4 for Google Drive.';
      setErrorMessage(msg);
      setPublishError(msg);
      setPublishProgress(null);
    } finally {
      setIsSavingMp4ToDrive(false);
    }
  };

  const handlePublishAction = async (publishNow: boolean) => {
    if (hasYouTubeToken && !hasDirectMp4Source) {
      setRealVideoGate({
        action: publishNow ? 'publish' : 'schedule',
        message:
          'YouTube blocked direct server MP4 extraction for this link. Load a local or Google Drive MP4 so ClipPulse uploads your real 9:16 Gemini-cropped clip instead of a placeholder.',
      });
      return;
    }

    setIsPublishing(true);
    setErrorMessage(null);
    setPublishError(null);
    setPublishResult(null);
    setRealVideoGate(null);
    const initialStage = hasYouTubeToken
      ? 'Step 1/3 · Rendering real 9:16 MP4 with Gemini framing & ducking...'
      : 'Saving to Sandbox Preview queue...';
    setPublishProgress(initialStage);
    setStatusMessage(initialStage);
    try {
      const result = await onScheduleClip(draft, {
        privacyStatus: publishPrivacy,
        scheduledFor: publishNow ? undefined : new Date(scheduleDateTime).toISOString(),
        publishNow,
        uploadedVideoEl: uploadedVideoRef.current,
        sourceVideoUrl: uploadedVideoUrl || undefined,
        hasUploadedVideo: hasDirectMp4Source,
        videoStartsAtClipStart,
        stayInStudio: true,
        onProgress: (stage) => {
          setPublishProgress(stage);
          setStatusMessage(stage);
        },
      });
      if (result) {
        setPublishResult({
          mode: result.mode,
          youtubeVideoId: result.youtubeVideoId,
          status: result.status,
          privacy: publishPrivacy,
        });
        setStatusMessage(
          result.mode === 'youtube'
            ? `Uploaded MP4 to YouTube (Video ID: ${result.youtubeVideoId}).`
            : `Saved to Sandbox Preview queue (ID: ${result.youtubeVideoId}). Connect YouTube to upload live.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'YouTube upload failed.';
      setErrorMessage(msg);
      setPublishError(msg);
    } finally {
      setPublishProgress(null);
      setIsPublishing(false);
    }
  };

  const renderHighlightedCaption = (text: string, highlight?: string) => {
    if (!highlight) return text;
    const idx = text.toLowerCase().indexOf(highlight.toLowerCase());
    if (idx === -1) return text;
    const before = text.slice(0, idx);
    const match = text.slice(idx, idx + highlight.length);
    const after = text.slice(idx + highlight.length);
    return (
      <>
        {before}
        <span className={activePreset.highlightClass}>{match}</span>
        {after}
      </>
    );
  };

  // Clean chromeless YouTube embed URL (enablejsapi=1, controls=0, rel=0, iv_load_policy=3, loop=1 — overscan clips any title bar)
  const youtubeEmbedUrl = `https://www.youtube.com/embed/${activeProject.youtubeVideoId}?start=${Math.floor(
    draft.startTime
  )}&end=${Math.ceil(
    draft.endTime
  )}&autoplay=1&mute=1&enablejsapi=1&controls=0&rel=0&modestbranding=1&iv_load_policy=3&disablekb=1&fs=0&playsinline=1&loop=1&playlist=${activeProject.youtubeVideoId}`;

  const handleSplitCutAtPlayhead = () => {
    const nextCuts = splitCutAtTime(activeCuts, activeCutState.sourceOffsetSec);
    if (nextCuts.length === activeCuts.length) {
      setStatusMessage('Move the playhead at least 1s inside an active cut to split it.');
      return;
    }
    setDraft({ ...draft, cuts: nextCuts });
    setStatusMessage(`Split cut at ${formatSeconds(activeCutState.sourceOffsetSec)} (${nextCuts.length} cuts total).`);
  };

  const handleResetViralCuts = () => {
    const fresh = buildDefaultCutList({
      id: draft.id,
      startTime: draft.startTime,
      endTime: draft.endTime,
    });
    setDraft({ ...draft, cuts: fresh });
    setCurrentTime(0);
    setStatusMessage('Applied 3-beat viral pacing cuts (Hook -> Peak Punch-In -> Payoff).');
  };

  const handleUpdateCut = (cutId: string, patch: Partial<ClipCutSegment>) => {
    const next = activeCuts.map((c) => (c.id === cutId ? { ...c, ...patch } : c));
    // Always keep at least 1 enabled cut
    if (next.filter((c) => c.enabled).length === 0) return;
    setDraft({ ...draft, cuts: next });
  };

  return (
    <div className="space-y-6">
      {/* Top Clip Selector & Mass-Production Bar */}
      <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="studio-project-select" className="text-xs font-medium text-zinc-400">
            Project
          </label>
          <select
            id="studio-project-select"
            value={activeProject.id}
            onChange={(e) => onSelectProject(e.target.value)}
            className="h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-medium text-zinc-100 max-w-xs truncate focus:outline-none focus:border-violet-500"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5 overflow-x-auto">
            {projectClips.map((c, idx) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectClip(c.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                  c.id === draft.id
                    ? 'bg-violet-600 text-white'
                    : 'bg-zinc-950 border border-zinc-800 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                Clip {idx + 1} · {c.viralityScore}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onApplyStyleToAll && projectClips.length > 1 && (
            <button
              type="button"
              disabled={isApplyingAll}
              onClick={async () => {
                setIsApplyingAll(true);
                try {
                  await onApplyStyleToAll(draft);
                  setStatusMessage(`Applied framing, title-strip & LUT preset to all ${projectClips.length} Shorts.`);
                } finally {
                  setIsApplyingAll(false);
                }
              }}
              className="h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-violet-500/60 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              {isApplyingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CopyCheck className="w-3.5 h-3.5 text-violet-400" />}
              <span>Apply Style to All ({projectClips.length})</span>
            </button>
          )}

          {onQueueAllProjectClips && projectClips.length > 1 && (
            <button
              type="button"
              disabled={isQueueingAll}
              onClick={async () => {
                setIsQueueingAll(true);
                try {
                  await onQueueAllProjectClips(activeProject.id, publishPrivacy);
                } finally {
                  setIsQueueingAll(false);
                }
              }}
              className="h-9 px-3 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-xs font-semibold text-emerald-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              {isQueueingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
              <span>Queue All ({projectClips.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleSaveDraft}
            disabled={isSaving}
            className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5 text-emerald-400" />}
            <span>Save Changes</span>
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMessage && (
        <div role="alert" className="flex items-center gap-2.5 p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
      {statusMessage && (
        <div role="status" className="flex items-center gap-2.5 p-3.5 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-xs text-emerald-200">
          <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Split-Screen 9:16 Studio */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left/Center: 9:16 Vertical Phone Preview */}
        <div className="xl:col-span-5 xl:sticky xl:top-6 bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 flex flex-col items-center gap-4">
          {/* Preview Mode & Safe Zone Controls */}
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-0.5 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
              <button
                type="button"
                onClick={() => setPreviewSource('studio')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  previewSource === 'studio' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                9:16 Clip Preview
              </button>
              <button
                type="button"
                onClick={() => setPreviewSource('youtube')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  previewSource === 'youtube' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                YouTube Embed
              </button>
            </div>

            <div className="flex items-center gap-0.5 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
              {(
                [
                  ['none', 'Clean'],
                  ['youtube', 'YT Safe'],
                  ['reels', 'Reels Safe'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSafeZoneMode(mode)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    safeZoneMode === mode ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Real Video Source / Google Drive MP4 / Local MP4 Bar */}
          <div className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/90 text-[11px]">
            <span className="text-zinc-300 truncate flex items-center gap-1.5">
              {uploadedVideoUrl ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                  <span className="truncate">
                    {loadedFileName ? `${loadedFileName} · 9:16 MP4 active` : 'MP4 loaded · Multi-cut 9:16 crop active'}
                  </span>
                </>
              ) : autoYoutubeClipUrl && videoLoadState === 'ready' ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                  <span>
                    YouTube Clip ({formatSeconds(draft.startTime)}–{formatSeconds(draft.endTime)}) · Smart 9:16 Crop
                  </span>
                </>
              ) : videoLoadState === 'loading' ? (
                <>
                  <Loader2 className="w-3 h-3 text-violet-400 animate-spin shrink-0" />
                  <span>
                    Cutting {formatSeconds(draft.startTime)}–{formatSeconds(draft.endTime)} from YouTube...
                  </span>
                </>
              ) : videoLoadState === 'fallback_embed' && activeProject.youtubeVideoId ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                  <span>
                    YT Preview ({formatSeconds(draft.startTime)}–{formatSeconds(draft.endTime)}) · Load MP4 to render/upload
                  </span>
                </>
              ) : (
                <span>Load local MP4 or Drive MP4 to preview & render 9:16 Short</span>
              )}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {videoLoadState === 'fallback_embed' && (
                <button
                  type="button"
                  onClick={() => setVideoRetryNonce((n) => n + 1)}
                  className="px-2 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold whitespace-nowrap cursor-pointer"
                >
                  Direct Cut
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-2.5 py-1 rounded-md bg-violet-600/20 border border-violet-500/40 hover:bg-violet-600/30 text-violet-200 font-semibold whitespace-nowrap cursor-pointer"
              >
                {uploadedVideoUrl ? 'Change MP4' : 'Load MP4'}
              </button>
            </div>
          </div>

          {/* 9:16 Phone Viewport — Real Timestamp-Trimmed & 9:16 Ratio-Cropped YouTube Video */}
          {(() => {
            const cropMode: CropFramingMode = draft.cropMode || 'center-fill';
            const manualFocalX = draft.cropFocalX ?? 50;
            const manualFocalY = draft.cropFocalY ?? 42;
            const baseZoom = draft.cropZoom ?? 1.0;
            const useAiSpotlight =
              draft.aiSpotlightTracking !== false &&
              Array.isArray(draft.cropKeyframes) &&
              draft.cropKeyframes.length > 0;
            const spotlight = useAiSpotlight
              ? getInterpolatedSpotlightAtTime(
                  draft.cropKeyframes,
                  currentTime,
                  manualFocalX,
                  manualFocalY,
                  baseZoom
                )
              : {
                  focalX: manualFocalX,
                  focalY: manualFocalY,
                  zoom: baseZoom,
                  speakerLabel: 'Manual Focus',
                  reason: '',
                  activeIndex: -1,
                };
            const focalX = spotlight.focalX;
            const focalY = spotlight.focalY;
            const cutZoom = activeCutState.cut?.zoom ?? 1.04;
            const isWhip = activeCutState.isTransitionFrame && activeCutState.cut?.transition === 'whip-zoom';
            const isFlash = activeCutState.isTransitionFrame && activeCutState.cut?.transition === 'flash';
            const effectiveZoom = Number(
              (Math.max(baseZoom, spotlight.zoom) * cutZoom * (isWhip ? 1.08 : 1)).toFixed(3)
            );
            const copyrightSafe = draft.copyrightSafe !== false;
            const stripTitles = draft.stripSourceTitles !== false;
            const edgeTrim = stripTitles ? Math.max(0, Math.min(25, draft.topEdgeTrimPercent ?? 14)) : 0;
            const lutFilter = getColorGradeFilter(draft.colorGrade, copyrightSafe);
            const handleLabel =
              (connectedChannelTitle || activeProject.channelName)
                .toLowerCase()
                .replace(/[^a-z0-9_]/g, '') || 'creator';

            // Edge-trim overscan physically pushes burned-in source titles/channel headers outside overflow-hidden clip
            const videoTrimScale = 1 + edgeTrim / 42;
            const ytOverscanClass = 'absolute left-0 w-full h-[148%] -top-[24%] border-0 pointer-events-none';
            const hasValidYtId = /^[a-zA-Z0-9_-]{11}$/.test(activeProject.youtubeVideoId || '');
            const useChromelessEmbed =
              previewSource === 'youtube' ||
              (!uploadedVideoUrl && videoLoadState === 'fallback_embed' && hasValidYtId);
            const showRealVideoElement =
              !useChromelessEmbed && (Boolean(activeVideoUrl) || videoLoadState === 'loading');

            const realVideoProps = {
              ref: uploadedVideoRef,
              src: activeVideoUrl || undefined,
              muted: isMuted,
              autoPlay: isPlaying,
              loop: true,
              playsInline: true,
              preload: 'auto' as const,
              onLoadedData: () => {
                setVideoLoadState('ready');
                if (isPlaying && uploadedVideoRef.current) {
                  void uploadedVideoRef.current.play().catch(() => {});
                }
              },
              onError: () => {
                if (!uploadedVideoUrl) setVideoLoadState('fallback_embed');
              },
            };

            return (
              <>
              <div
                ref={phonePreviewRef}
                data-testid="vertical-phone-preview"
                className="relative w-full max-w-[310px] aspect-[9/16] rounded-[28px] border-[6px] border-zinc-800 bg-zinc-950 overflow-hidden shadow-2xl transition-colors"
              >
                {useChromelessEmbed ? (
                  /* Tier 2: Chromeless Overscanned YouTube Video — real video trimmed to startTime..endTime + 9:16 ratio crop with ZERO title bar */
                  cropMode === 'smart-blur' ? (
                    <>
                      <div className="absolute inset-0 bg-gradient-to-b from-zinc-950 via-violet-950/35 to-zinc-950" />
                      <div className="absolute inset-x-2.5 top-[22%] aspect-video rounded-xl overflow-hidden border border-white/15 shadow-2xl bg-black">
                        <iframe
                          ref={youtubeIframeRef}
                          src={youtubeEmbedUrl}
                          title="Chromeless clip preview"
                          style={{
                            transform: `scale(${effectiveZoom})`,
                            filter: lutFilter !== 'none' ? lutFilter : undefined,
                          }}
                          className={`${ytOverscanClass} transition-transform duration-150`}
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        />
                      </div>
                    </>
                  ) : cropMode === 'split-commentary' ? (
                    <>
                      <div className="absolute inset-x-0 top-10 h-[50%] overflow-hidden bg-black border-y border-white/10">
                        <iframe
                          ref={youtubeIframeRef}
                          src={youtubeEmbedUrl}
                          title="Chromeless split commentary preview"
                          style={{
                            transform: `scale(${effectiveZoom})`,
                            filter: lutFilter !== 'none' ? lutFilter : undefined,
                          }}
                          className={`${ytOverscanClass} transition-transform duration-150`}
                          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        />
                      </div>
                      <div className="absolute inset-x-0 bottom-0 h-[44%] bg-gradient-to-b from-zinc-950 via-zinc-950 to-violet-950/50" />
                    </>
                  ) : (
                    <div className="absolute inset-0 overflow-hidden bg-black">
                      <iframe
                        ref={youtubeIframeRef}
                        src={youtubeEmbedUrl}
                        title="Chromeless full-frame preview"
                        style={{
                          left: `${-108 + (50 - focalX) * 1.4}%`,
                          top: `${-22 + (45 - focalY) * 0.25}%`,
                          transform: `scale(${(effectiveZoom * (1 + edgeTrim / 100)).toFixed(3)})`,
                          filter: lutFilter !== 'none' ? lutFilter : undefined,
                        }}
                        className="absolute w-[316%] h-[144%] border-0 pointer-events-none transition-all duration-200"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      />
                    </div>
                  )
                ) : showRealVideoElement ? (
                  /* Tier 1: Direct Timestamp-Trimmed & 9:16 Intelligently Cropped MP4 Video (YouTube stream or Local MP4) */
                  <>
                    {activeVideoUrl && (
                      cropMode === 'smart-blur' ? (
                        <>
                          <div className="absolute inset-0 bg-gradient-to-b from-zinc-950 via-violet-950/35 to-zinc-950" />
                          <div className="absolute inset-x-2.5 top-[22%] aspect-video rounded-xl overflow-hidden border border-white/20 shadow-2xl bg-black">
                            <video
                              {...realVideoProps}
                              style={{
                                objectPosition: `${focalX}% ${focalY}%`,
                                transform: `scale(${(effectiveZoom * videoTrimScale).toFixed(3)})`,
                                filter: lutFilter !== 'none' ? lutFilter : undefined,
                              }}
                              className="w-full h-full object-cover transition-all duration-200"
                            />
                          </div>
                        </>
                      ) : cropMode === 'split-commentary' ? (
                        <>
                          <div className="absolute inset-x-0 top-10 h-[50%] overflow-hidden bg-black border-y border-white/10">
                            <video
                              {...realVideoProps}
                              style={{
                                objectPosition: `${focalX}% ${focalY}%`,
                                transform: `scale(${(effectiveZoom * videoTrimScale).toFixed(3)})`,
                                filter: lutFilter !== 'none' ? lutFilter : undefined,
                              }}
                              className="w-full h-full object-cover transition-all duration-200"
                            />
                          </div>
                          <div className="absolute inset-x-0 bottom-0 h-[44%] bg-gradient-to-b from-zinc-950 via-zinc-950 to-violet-950/50" />
                        </>
                      ) : (
                        /* Smart 9:16 Vertical Crop Fill — tracks AI Speaker Spotlight focalX/focalY & strips source title bars */
                        <video
                          {...realVideoProps}
                          style={{
                            objectPosition: `${focalX}% ${focalY}%`,
                            transform: `scale(${(effectiveZoom * videoTrimScale).toFixed(3)})`,
                            filter: lutFilter !== 'none' ? lutFilter : undefined,
                          }}
                          className="absolute inset-0 w-full h-full object-cover transition-all duration-200"
                        />
                      )
                    )}

                    {/* Sleek extraction overlay while FFmpeg cuts the exact timestamp clip */}
                    {videoLoadState === 'loading' && (
                      <div className="absolute inset-0 bg-zinc-950/85 backdrop-blur-sm flex flex-col items-center justify-center gap-3 px-6 text-center z-10">
                        <Loader2 className="w-7 h-7 text-violet-400 animate-spin" />
                        <div className="space-y-1">
                          <p className="text-xs font-bold text-white">
                            Extracting {formatSeconds(draft.startTime)}–{formatSeconds(draft.endTime)} Clip
                          </p>
                          <p className="text-[11px] text-zinc-400 leading-relaxed">
                            Trimming footage from YouTube & applying intelligent 9:16 subject crop...
                          </p>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="absolute inset-0 bg-zinc-950 flex flex-col items-center justify-center p-6 text-center gap-3">
                    <Video className="w-7 h-7 text-violet-400" />
                    <div className="space-y-1">
                      <p className="text-xs font-bold text-white">Load Source MP4 for 9:16 Clip</p>
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        Load the source MP4 from your device or Google Drive to preview and render your Gemini-cropped 9:16 Short.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-8 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Load MP4</span>
                    </button>
                  </div>
                )}

                {/* Flash Cut Transition Accent */}
                {isFlash && (
                  <div className="pointer-events-none absolute inset-0 bg-white/25 transition-opacity duration-75" />
                )}

                {/* Contrast Scrim */}
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/30" />

                {/* 3-Second Hook Overlay */}
                {(showHookBanner || (cropMode === 'smart-blur' && Boolean((draft.hookOverlay || '').trim()))) && (
                  <div className="pointer-events-none absolute top-9 inset-x-4 flex justify-center">
                    <div className="px-3.5 py-2 rounded-lg bg-violet-600/95 text-white text-center text-xs font-extrabold uppercase tracking-wide shadow-xl">
                      {draft.hookOverlay}
                    </div>
                  </div>
                )}

                {/* Outro CTA End-Card OR Animated Karaoke Caption Track */}
                {showOutroCta ? (
                  <div className="pointer-events-none absolute inset-x-5 bottom-[24%] flex justify-center">
                    <div className="px-4 py-2.5 rounded-xl bg-emerald-500 text-zinc-950 text-center text-xs font-extrabold tracking-tight shadow-xl">
                      {draft.outroCta}
                    </div>
                  </div>
                ) : (
                  activeCaption && (
                    <div
                      className="pointer-events-none absolute inset-x-4 text-center leading-tight transition-all duration-100"
                      style={{ top: `${draft.captionYPosition}%`, transform: 'translateY(-50%)' }}
                    >
                      <span
                        className={`inline-block ${activePreset.previewClass}`}
                        style={{ fontSize: `${Math.max(14, Math.round(draft.captionFontSize * 0.68))}px` }}
                      >
                        {renderHighlightedCaption(activeCaption.text, activeCaption.highlightWord)}
                      </span>
                    </div>
                  )
                )}

                {/* Original Cut Creator Watermark */}
                {copyrightSafe && safeZoneMode === 'none' && (
                  <div className="pointer-events-none absolute bottom-3 left-3 px-2 py-1 rounded bg-black/65 text-[9px] font-medium text-zinc-200">
                    @{handleLabel} · Original Cut
                  </div>
                )}

                {/* Toggleable Safe Zone Overlay */}
                {safeZoneMode !== 'none' && (
                  <div className="pointer-events-none absolute inset-0">
                    <div className="absolute right-2.5 bottom-20 flex flex-col items-center gap-3 opacity-75">
                      {['Like', '412', 'Share'].map((label) => (
                        <div key={label} className="flex flex-col items-center gap-0.5">
                          <div className="w-8 h-8 rounded-full bg-black/50 border border-white/25" />
                          <span className="text-[9px] text-white/80 font-medium">{label}</span>
                        </div>
                      ))}
                    </div>
                    <div className="absolute bottom-3 left-3 right-14 space-y-1 opacity-80">
                      <div className="text-[10px] font-semibold text-white">@{handleLabel}</div>
                      <div className="text-[10px] text-white/85 line-clamp-2 leading-snug">
                        {draft.title}
                      </div>
                      <div className="text-[9px] text-zinc-300 font-mono">
                        {safeZoneMode === 'youtube' ? 'YouTube Shorts Safe Zone' : 'Instagram Reels Safe Zone'}
                      </div>
                    </div>
                  </div>
                )}

                {/* Bottom Segmented Progress Bar */}
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/15">
                  <div
                    className="h-full bg-violet-500 transition-all duration-100"
                    style={{ width: `${Math.min(100, (currentTime / clipDuration) * 100)}%` }}
                  />
                </div>
              </div>

              {/* Subtle Live Speaker Spotlight HUD Chip outside the rendered video canvas */}
              <div
                data-testid="live-spotlight-hud"
                className="w-full max-w-[310px] flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800/90 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5 text-zinc-200 truncate">
                  <Users className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                  <span className="truncate font-medium">
                    {isAnalyzingSpotlight
                      ? 'Gemini tracking speakers...'
                      : useAiSpotlight
                        ? `Spotlight: ${spotlight.speakerLabel}`
                        : `Static Crop Focus`}
                  </span>
                </span>
                <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                  X {Math.round(focalX)}% · Y {Math.round(focalY)}%
                </span>
              </div>
              </>
            );
          })()}

          {/* Playback Scrubber & Transport */}
          <div className="w-full space-y-2.5 pt-1">
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label={isPlaying ? 'Pause clip preview' : 'Play clip preview'}
                onClick={() => setIsPlaying((p) => !p)}
                className="w-9 h-9 rounded-lg bg-violet-600 hover:bg-violet-500 text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
              </button>

              <button
                type="button"
                aria-label={isMuted ? 'Unmute clip audio' : 'Mute clip audio'}
                onClick={() => setIsMuted((m) => !m)}
                className="w-9 h-9 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
              >
                {isMuted ? <VolumeX className="w-4 h-4 text-zinc-400" /> : <Volume2 className="w-4 h-4 text-emerald-400" />}
              </button>

              <div className="flex-1 space-y-1">
                <input
                  type="range"
                  aria-label="Clip playback position"
                  min={0}
                  max={clipDuration}
                  step={0.1}
                  value={currentTime}
                  onChange={(e) => setCurrentTime(Number(e.target.value))}
                  className="w-full accent-violet-500"
                />
                <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400 tabular-nums">
                  <span>{formatSeconds(draft.startTime + currentTime)}</span>
                  <span>
                    {formatSeconds(currentTime)} / {formatSeconds(clipDuration)}
                  </span>
                </div>
              </div>
            </div>

            {/* Virality 4-Axis Breakdown */}
            <div className="pt-3 border-t border-zinc-800/80 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white">Virality Breakdown</span>
                <span className="font-mono font-bold text-emerald-400 tabular-nums">
                  {draft.viralityScore}/100
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                {[
                  ['Hook Strength', draft.hookStrength],
                  ['Pacing & Energy', draft.pacingEnergy],
                  ['Emotional Peak', draft.emotionalPeak],
                  ['Replay Value', draft.replayValue],
                ].map(([label, score]) => (
                  <div key={label as string} className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-zinc-400">{label}</span>
                      <span className="font-mono text-zinc-200 tabular-nums">{score}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-violet-500 rounded-full"
                        style={{ width: `${score}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed pt-1">{draft.aiReasoning}</p>
            </div>
          </div>
        </div>

        {/* Right Panel: Trim, Captions, Metadata, Export & Publish */}
        <div className="xl:col-span-7 space-y-5">
          {/* 1. Trim & Caption Styling */}
          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Scissors className="w-4 h-4 text-violet-400" />
                <span>Trim & Caption Styling</span>
              </h3>
              <span className="text-xs font-mono text-zinc-400 tabular-nums">
                {formatSeconds(draft.startTime)} – {formatSeconds(draft.endTime)} ({Math.round(clipDuration)}s)
              </span>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="trim-start" className="text-zinc-300 font-medium">
                    Start Timestamp
                  </label>
                  <span className="font-mono text-zinc-400 tabular-nums">
                    {formatSeconds(draft.startTime)}
                  </span>
                </div>
                <input
                  id="trim-start"
                  type="range"
                  min={0}
                  max={Math.max(30, activeProject.durationSeconds - 15)}
                  step={1}
                  value={draft.startTime}
                  onChange={(e) => {
                    const nextStart = Number(e.target.value);
                    const nextEnd = Math.max(nextStart + 10, draft.endTime);
                    setDraft({
                      ...draft,
                      startTime: nextStart,
                      endTime: nextEnd,
                      startFormatted: formatSeconds(nextStart),
                      endFormatted: formatSeconds(nextEnd),
                    });
                  }}
                  className="w-full accent-violet-500"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="trim-end" className="text-zinc-300 font-medium">
                    End Timestamp
                  </label>
                  <span className="font-mono text-zinc-400 tabular-nums">
                    {formatSeconds(draft.endTime)}
                  </span>
                </div>
                <input
                  id="trim-end"
                  type="range"
                  min={draft.startTime + 10}
                  max={Math.max(draft.startTime + 60, activeProject.durationSeconds)}
                  step={1}
                  value={draft.endTime}
                  onChange={(e) => {
                    const nextEnd = Number(e.target.value);
                    setDraft({
                      ...draft,
                      endTime: nextEnd,
                      endFormatted: formatSeconds(nextEnd),
                    });
                  }}
                  className="w-full accent-violet-500"
                />
              </div>
            </div>

            {/* Caption Style Presets */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-300">Caption Style Preset</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {CAPTION_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, captionStyle: preset.id })}
                    className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors text-left cursor-pointer ${
                      draft.captionStyle === preset.id
                        ? 'bg-violet-950/50 border-violet-500 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Font Size & Vertical Y-Position */}
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="caption-font-size" className="text-zinc-300 font-medium">
                    Caption Font Size
                  </label>
                  <span className="font-mono text-zinc-400 tabular-nums">
                    {draft.captionFontSize}px
                  </span>
                </div>
                <input
                  id="caption-font-size"
                  type="range"
                  min={18}
                  max={44}
                  value={draft.captionFontSize}
                  onChange={(e) =>
                    setDraft({ ...draft, captionFontSize: Number(e.target.value) })
                  }
                  className="w-full accent-violet-500"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="caption-y-pos" className="text-zinc-300 font-medium">
                    Vertical Y-Position
                  </label>
                  <span className="font-mono text-zinc-400 tabular-nums">
                    {draft.captionYPosition}%
                  </span>
                </div>
                <input
                  id="caption-y-pos"
                  type="range"
                  min={25}
                  max={82}
                  value={draft.captionYPosition}
                  onChange={(e) =>
                    setDraft({ ...draft, captionYPosition: Number(e.target.value) })
                  }
                  className="w-full accent-violet-500"
                />
              </div>
            </div>
          </div>

          {/* 1a. Professional Multi-Cut Clipping & Jump-Cut Timeline */}
          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <SplitSquareHorizontal className="w-4 h-4 text-violet-400" />
                <span>Multi-Cut Clipping & Pacing Timeline</span>
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSplitCutAtPlayhead}
                  className="h-8 px-2.5 rounded-lg bg-violet-600/20 border border-violet-500/40 hover:bg-violet-600/30 text-[11px] font-semibold text-violet-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  <span>Split at {formatSeconds(activeCutState.sourceOffsetSec)}</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetViralCuts}
                  className="h-8 px-2.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-[11px] font-medium text-zinc-300 cursor-pointer"
                >
                  Auto 3-Beat Cuts
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {activeCuts.map((cut, idx) => {
                const isCurrent = activeCutState.cut?.id === cut.id;
                return (
                  <div
                    key={cut.id}
                    className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                      !cut.enabled
                        ? 'bg-zinc-950/40 border-zinc-800/50 opacity-50'
                        : isCurrent
                          ? 'bg-violet-950/35 border-violet-500/60'
                          : 'bg-zinc-950 border-zinc-800'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-[11px] text-violet-400 font-semibold">
                        #{idx + 1}
                      </span>
                      <span className="font-semibold text-zinc-100 truncate">{cut.label}</span>
                      <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                        {formatSeconds(cut.start)}–{formatSeconds(cut.end)} ({Math.max(1, Math.round(cut.end - cut.start))}s)
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const nextZoom = cut.zoom >= 1.22 ? 1.0 : cut.zoom >= 1.12 ? 1.24 : 1.14;
                          handleUpdateCut(cut.id, { zoom: nextZoom });
                        }}
                        className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-[11px] font-mono text-zinc-200 cursor-pointer"
                        title="Cycle dynamic cut zoom punch-in"
                      >
                        Zoom {cut.zoom.toFixed(2)}x
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const order: CutTransitionType[] = ['hard', 'whip-zoom', 'flash'];
                          const nextTrans = order[(order.indexOf(cut.transition) + 1) % order.length];
                          handleUpdateCut(cut.id, { transition: nextTrans });
                        }}
                        className="px-2 py-1 rounded bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 capitalize cursor-pointer"
                        title="Cycle cut transition style"
                      >
                        {cut.transition}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleUpdateCut(cut.id, { enabled: !cut.enabled })}
                        className={`px-2 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                          cut.enabled
                            ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-300'
                            : 'bg-red-950/30 border-red-800/60 text-red-300'
                        }`}
                      >
                        {cut.enabled ? 'Active' : 'Cut Out'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 1b. Original Formation, Title-Stripping & YouTube Monetization Readiness */}
          {(() => {
            const safety = computeCopyrightSafetyScore({ ...draft, cuts: activeCuts });
            const activeCropMode: CropFramingMode = draft.cropMode || 'smart-blur';
            const focalX = draft.cropFocalX ?? 50;
            const focalY = draft.cropFocalY ?? 42;
            const zoom = draft.cropZoom ?? 1.0;
            const keyframes = Array.isArray(draft.cropKeyframes) ? draft.cropKeyframes : [];
            const aiSpotlightOn = draft.aiSpotlightTracking !== false;
            const stripTitles = draft.stripSourceTitles !== false;
            const edgeTrim = draft.topEdgeTrimPercent ?? 14;
            const colorGrade: ColorGradePreset = draft.colorGrade || 'cinema-crisp';
            const copyrightSafe = draft.copyrightSafe !== false;
            const audioMode: CopyrightAudioMode = draft.copyrightAudioMode || 'safe-muted';
            const attributionOn = draft.copyrightAttribution !== false;

            return (
              <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Crop className="w-4 h-4 text-violet-400" />
                    <span>Original Formation, Title-Strip & Monetization</span>
                  </h3>
                  <span
                    className={`text-xs font-semibold inline-flex items-center gap-1.5 tabular-nums ${
                      safety.level === 'high' ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>YPP Monetization Ready {safety.score}%</span>
                  </span>
                </div>

                {/* Framing Mode Selector */}
                <div className="space-y-2">
                  <span className="block text-xs font-medium text-zinc-300">
                    9:16 Video Formation Layout
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['smart-blur', 'Clean Cinema Frame', 'Zero YouTube title leak'],
                        ['center-fill', 'Smart Crop Fill', 'Subject-tracked full 9:16'],
                        ['split-commentary', 'Split Commentary', 'Top footage + caption stage'],
                      ] as const
                    ).map(([mode, title, sub]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setDraft({ ...draft, cropMode: mode })}
                        className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                          activeCropMode === mode
                            ? 'bg-violet-950/50 border-violet-500 text-white'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                        }`}
                      >
                        <p className="text-xs font-semibold">{title}</p>
                        <p className="text-[11px] text-zinc-400 mt-0.5">{sub}</p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* AI Speaker Spotlight & Dynamic Active-Speaker Keyframes */}
                <div
                  data-testid="ai-spotlight-panel"
                  className="p-3.5 rounded-xl bg-zinc-950 border border-violet-500/30 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <p className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-violet-400" />
                        <span>AI Speaker Spotlight (Gemini Vision)</span>
                      </p>
                      <p className="text-[11px] text-zinc-400">
                        Automatically pans horizontal & vertical framing onto whoever is talking so comedy & dialogue characters never get cut off.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          aria-label="Auto Speaker Tracking"
                          checked={aiSpotlightOn}
                          onChange={(e) => {
                            const updated = { ...draft, aiSpotlightTracking: e.target.checked };
                            setDraft(updated);
                            saveClipStudioPrefs(updated);
                          }}
                          className="accent-emerald-500"
                        />
                        <span>Auto Track</span>
                      </label>

                      <button
                        type="button"
                        data-testid="ai-spotlight-btn"
                        disabled={isAnalyzingSpotlight}
                        onClick={() => void handleAnalyzeSpeakerSpotlight(false)}
                        className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {isAnalyzingSpotlight ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span>{keyframes.length > 0 ? 'Re-Track Speakers' : 'AI Track Speakers'}</span>
                      </button>
                    </div>
                  </div>

                  {spotlightError && (
                    <p className="text-[11px] text-red-300 bg-red-950/40 border border-red-800/60 px-2.5 py-1.5 rounded-md">
                      {spotlightError}
                    </p>
                  )}

                  {draft.aiSpotlightSummary && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-300 bg-zinc-900/70 border border-zinc-800 px-2.5 py-2 rounded-lg">
                      <span className="leading-snug">{draft.aiSpotlightSummary}</span>
                      {spotlightHint && spotlightHint.recommendedCropMode !== activeCropMode && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraft({ ...draft, cropMode: spotlightHint.recommendedCropMode })
                          }
                          className="px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 font-semibold hover:bg-emerald-600/30 whitespace-nowrap cursor-pointer"
                        >
                          Switch to {spotlightHint.recommendedCropMode === 'smart-blur' ? 'Clean Cinema Frame' : spotlightHint.recommendedCropMode === 'split-commentary' ? 'Split Commentary' : 'Smart Crop Fill'}
                        </button>
                      )}
                    </div>
                  )}

                  {keyframes.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-zinc-400">
                        <span>Detected Speaker Camera Keyframes ({keyframes.length})</span>
                        <button
                          type="button"
                          onClick={() => {
                            const cleared = {
                              ...draft,
                              cropKeyframes: [],
                              aiSpotlightSummary: undefined,
                            };
                            setDraft(cleared);
                            saveClipStudioPrefs(cleared);
                          }}
                          className="text-zinc-400 hover:text-white underline underline-offset-2 cursor-pointer"
                        >
                          Clear Keyframes
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {keyframes.map((kf, idx) => {
                          const isBeatActive =
                            Math.abs(currentTime - kf.time) < 1.2 ||
                            (keyframes[idx + 1]
                              ? currentTime >= kf.time && currentTime < keyframes[idx + 1].time
                              : currentTime >= kf.time);
                          return (
                            <button
                              key={`${kf.time}_${idx}`}
                              type="button"
                              onClick={() => {
                                const nextKf = keyframes[idx + 1];
                                const previewSec =
                                  idx === 0
                                    ? kf.time
                                    : Math.min(
                                        clipDuration,
                                        nextKf
                                          ? Math.min(kf.time + 0.5, (kf.time + nextKf.time) / 2)
                                          : kf.time + 0.5
                                      );
                                setCurrentTime(Math.max(0, previewSec));
                                setDraft({
                                  ...draft,
                                  cropFocalX: kf.focalX,
                                  cropFocalY: kf.focalY ?? focalY,
                                });
                              }}
                              title={kf.reason || `${kf.speakerLabel} at X=${kf.focalX}% Y=${kf.focalY ?? 42}%`}
                              className={`px-2.5 py-1.5 rounded-lg border text-[11px] text-left transition-colors cursor-pointer ${
                                isBeatActive && aiSpotlightOn
                                  ? 'bg-violet-600/30 border-violet-500 text-white'
                                  : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                              }`}
                            >
                              <span className="font-mono text-violet-300 mr-1.5">
                                {formatSeconds(kf.time)}
                              </span>
                              <span className="font-semibold">{kf.speakerLabel}</span>
                              <span className="font-mono text-zinc-400 ml-1.5">
                                {kf.focalX}%
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Strip Source Titles & Edge Trim + Subject Focus Presets */}
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="edge-trim-slider" className="text-zinc-300 font-medium">
                        Strip Top/Bottom Source Titles
                      </label>
                      <span className="font-mono text-emerald-400 tabular-nums">
                        {stripTitles ? `${edgeTrim}% Masked` : 'Off'}
                      </span>
                    </div>
                    <input
                      id="edge-trim-slider"
                      type="range"
                      min={0}
                      max={25}
                      step={1}
                      value={stripTitles ? edgeTrim : 0}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setDraft({
                          ...draft,
                          stripSourceTitles: val > 0,
                          topEdgeTrimPercent: val,
                        });
                      }}
                      className="w-full accent-emerald-500"
                    />
                    <p className="text-[11px] text-zinc-500">
                      Physically trims top channel titles, end-screens & bottom watermarks out of frame.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="crop-focal-x" className="text-zinc-300 font-medium">
                        Subject Framing Focus
                      </label>
                      <div className="flex items-center gap-1">
                        {(
                          [
                            [25, 'Left'],
                            [50, 'Center'],
                            [75, 'Right'],
                          ] as const
                        ).map(([pos, label]) => (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setDraft({ ...draft, cropFocalX: pos })}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium cursor-pointer ${
                              Math.abs(focalX - pos) <= 5
                                ? 'bg-violet-600 text-white'
                                : 'bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-white'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <span>Horizontal X Position</span>
                      <span className="font-mono tabular-nums">{focalX}%</span>
                    </div>
                    <input
                      id="crop-focal-x"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={focalX}
                      onChange={(e) => setDraft({ ...draft, cropFocalX: Number(e.target.value) })}
                      className="w-full accent-violet-500"
                    />
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <label htmlFor="crop-focal-y">Vertical Head Focus (Y)</label>
                      <span className="font-mono tabular-nums">{focalY}%</span>
                    </div>
                    <input
                      id="crop-focal-y"
                      type="range"
                      min={15}
                      max={75}
                      step={1}
                      value={focalY}
                      onChange={(e) => setDraft({ ...draft, cropFocalY: Number(e.target.value) })}
                      className="w-full accent-violet-500"
                    />
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <label htmlFor="crop-zoom">Base Zoom</label>
                      <span className="font-mono tabular-nums">{zoom.toFixed(2)}x</span>
                    </div>
                    <input
                      id="crop-zoom"
                      type="range"
                      min={1}
                      max={1.8}
                      step={0.05}
                      value={zoom}
                      onChange={(e) => setDraft({ ...draft, cropZoom: Number(e.target.value) })}
                      className="w-full accent-violet-500"
                    />
                  </div>
                </div>

                {/* Color LUT Grade & Outro CTA */}
                <div className="grid sm:grid-cols-2 gap-4 pt-3 border-t border-zinc-800/80">
                  <div className="space-y-1.5">
                    <label htmlFor="color-lut-select" className="block text-xs font-medium text-zinc-300">
                      Original Color Grade LUT
                    </label>
                    <select
                      id="color-lut-select"
                      value={colorGrade}
                      onChange={(e) =>
                        setDraft({ ...draft, colorGrade: e.target.value as ColorGradePreset })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                    >
                      <option value="cinema-crisp">Cinema Crisp (High-Retention Studio Look)</option>
                      <option value="warm-creator">Warm Creator (Podcast & Comedy LUT)</option>
                      <option value="high-contrast">High-Contrast Viral (Punchy Highlights)</option>
                      <option value="clean-natural">Clean Natural (Minimal Grade)</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="outro-cta-input" className="block text-xs font-medium text-zinc-300">
                      Outro Call-To-Action Card
                    </label>
                    <input
                      id="outro-cta-input"
                      type="text"
                      maxLength={40}
                      value={draft.outroCta ?? 'Follow for Part 2'}
                      onChange={(e) => setDraft({ ...draft, outroCta: e.target.value })}
                      placeholder="Follow for Part 2"
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                    />
                  </div>
                </div>

                {/* Originality & Audio Rights Controls */}
                <div className="pt-3 border-t border-zinc-800/80 space-y-3">
                  <div className="grid sm:grid-cols-2 gap-3">
                    <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={copyrightSafe}
                        onChange={(e) => setDraft({ ...draft, copyrightSafe: e.target.checked })}
                        className="mt-0.5 accent-emerald-500"
                      />
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold text-zinc-100">
                          Transformative Visual Guard
                        </p>
                        <p className="text-[11px] text-zinc-400">
                          Original color LUT, cut zooms, creator watermark & outro card.
                        </p>
                      </div>
                    </label>

                    <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={attributionOn}
                        onChange={(e) =>
                          setDraft({ ...draft, copyrightAttribution: e.target.checked })
                        }
                        className="mt-0.5 accent-emerald-500"
                      />
                      <div className="space-y-0.5">
                        <p className="text-xs font-semibold text-zinc-100">
                          Fair-Use Source Attribution
                        </p>
                        <p className="text-[11px] text-zinc-400">
                          Auto-appends transformative commentary credit in YouTube description.
                        </p>
                      </div>
                    </label>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="copyright-audio-mode" className="block text-xs font-medium text-zinc-300">
                      Content-ID Audio Safety Track
                    </label>
                    <select
                      id="copyright-audio-mode"
                      value={audioMode}
                      onChange={(e) =>
                        setDraft({ ...draft, copyrightAudioMode: e.target.value as CopyrightAudioMode })
                      }
                      className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                    >
                      <option value="safe-muted">
                        Clean Safe Audio Bed (Zero Copyrighted Music — Add Licensed YouTube Shorts Sound)
                      </option>
                      <option value="tempo-shift">
                        Transformative Commentary Tempo Shift (+4% Pacing)
                      </option>
                      <option value="original-commentary">
                        Original Voice Only (Use only for 100% original owned recordings)
                      </option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                    {safety.checks.map((chk) => (
                      <div
                        key={chk.id}
                        className={`px-2.5 py-1.5 rounded-md border flex items-center gap-1.5 ${
                          chk.passed
                            ? 'bg-emerald-950/25 border-emerald-800/50 text-emerald-300'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-500'
                        }`}
                      >
                        <Check className="w-3 h-3 shrink-0" />
                        <span className="truncate">{chk.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* 1c. Royalty-Free Background Music & Automatic Audio Ducking */}
          {(() => {
            const selectedTrackId: BackgroundMusicTrackId = draft.backgroundMusicTrackId || 'neon-pulse';
            const musicVol = draft.backgroundMusicVolume ?? 35;
            const autoDuck = draft.autoDuckingEnabled !== false;
            const duckDepth = draft.duckingDepthPercent ?? 75;
            const selectedTrackMeta = getMusicTrackById(selectedTrackId);

            return (
              <div
                data-testid="music-ducking-panel"
                className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Music className="w-4 h-4 text-violet-400" />
                    <span>Background Music & Auto-Ducking</span>
                  </h3>

                  {/* Real-Time Auto-Ducking Meter */}
                  <span
                    data-testid="live-ducking-meter"
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-semibold border tabular-nums ${
                      selectedTrackId === 'none' || musicVol === 0
                        ? 'bg-zinc-950 border-zinc-800 text-zinc-400'
                        : currentDucking.isDucking
                          ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-300'
                          : 'bg-violet-950/40 border-violet-700/60 text-violet-200'
                    }`}
                  >
                    {selectedTrackId === 'none' || musicVol === 0
                      ? 'Voice Only · Music Off'
                      : currentDucking.isDucking
                        ? `Ducking ${currentDucking.gainReductionDb.toFixed(1)} dB · Speech Priority`
                        : autoDuck
                          ? 'Full Bed · Pause / Outro Swell'
                          : `Fixed Bed · ${musicVol}%`}
                  </span>
                </div>

                {/* Royalty-Free Upbeat Track Selector */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {ROYALTY_FREE_MUSIC_TRACKS.map((track) => {
                    const isSelected = selectedTrackId === track.id;
                    const isPreviewing = auditioningTrackId === track.id;
                    return (
                      <div
                        key={track.id}
                        className={`p-3 rounded-lg border transition-colors flex items-start justify-between gap-2.5 ${
                          isSelected
                            ? 'bg-violet-950/45 border-violet-500 text-white'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setDraft({ ...draft, backgroundMusicTrackId: track.id })}
                          className="flex-1 min-w-0 text-left cursor-pointer space-y-0.5"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: track.accentHex }}
                            />
                            <span className="text-xs font-semibold truncate">{track.title}</span>
                            {track.bpm > 0 && (
                              <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                                {track.bpm} BPM
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-zinc-400 truncate">
                            {track.genre} · {track.mood}
                          </p>
                        </button>

                        {track.id !== 'none' && (
                          <button
                            type="button"
                            onClick={() => handleAuditionTrack(track.id)}
                            className={`h-7 px-2.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors ${
                              isPreviewing
                                ? 'bg-emerald-600 text-white'
                                : 'bg-zinc-900 border border-zinc-700 hover:border-violet-500 text-zinc-200'
                            }`}
                          >
                            {isPreviewing ? (
                              <>
                                <Pause className="w-3 h-3" />
                                <span>Stop</span>
                              </>
                            ) : (
                              <>
                                <Play className="w-3 h-3 fill-current" />
                                <span>Preview</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Track Description */}
                <p className="text-[11px] text-zinc-400">
                  <strong className="text-zinc-200">{selectedTrackMeta.title}:</strong>{' '}
                  {selectedTrackMeta.description}
                </p>

                {/* Mix Level & Auto Audio Ducking Controls */}
                <div className="grid sm:grid-cols-2 gap-4 pt-3 border-t border-zinc-800/80">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="music-mix-volume" className="text-zinc-300 font-medium">
                        Music Mix Volume
                      </label>
                      <span className="font-mono text-zinc-300 tabular-nums">{musicVol}%</span>
                    </div>
                    <input
                      id="music-mix-volume"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={musicVol}
                      onChange={(e) =>
                        setDraft({ ...draft, backgroundMusicVolume: Number(e.target.value) })
                      }
                      className="w-full accent-violet-500"
                    />
                    <p className="text-[11px] text-zinc-500">
                      Upbeat synth & drum bed mixed directly into the exported 9:16 MP4 audio track.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center justify-between gap-2 text-xs cursor-pointer">
                      <span className="text-zinc-300 font-medium">Auto Audio Ducking (Speech Priority)</span>
                      <input
                        type="checkbox"
                        aria-label="Auto Audio Ducking"
                        checked={autoDuck}
                        onChange={(e) =>
                          setDraft({ ...draft, autoDuckingEnabled: e.target.checked })
                        }
                        className="accent-emerald-500"
                      />
                    </label>
                    <div className="flex items-center justify-between text-[11px] text-zinc-400">
                      <label htmlFor="ducking-depth-slider">Ducking Reduction Depth</label>
                      <span className="font-mono text-emerald-400 tabular-nums">
                        {autoDuck ? `-${duckDepth}% under voice` : 'Disabled'}
                      </span>
                    </div>
                    <input
                      id="ducking-depth-slider"
                      type="range"
                      min={30}
                      max={90}
                      step={5}
                      disabled={!autoDuck}
                      value={duckDepth}
                      onChange={(e) =>
                        setDraft({ ...draft, duckingDepthPercent: Number(e.target.value) })
                      }
                      className="w-full accent-emerald-500 disabled:opacity-40"
                    />
                  </div>
                </div>
              </div>
            );
          })()}

          {/* 2. Hook, Title, Description & AI Regenerate */}
          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-violet-400" />
                <span>Hook & YouTube SEO Metadata</span>
              </h3>
              <button
                type="button"
                disabled={isRegenerating}
                onClick={handleRegenerateHook}
                className="h-8 px-3 rounded-lg border border-violet-500/40 bg-violet-950/40 hover:bg-violet-900/50 text-violet-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {isRegenerating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                <span>AI Regenerate Hook / Metadata</span>
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="clip-title-input" className="block text-xs font-medium text-zinc-300">
                  Shorts Title
                </label>
                <input
                  id="clip-title-input"
                  type="text"
                  maxLength={100}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="clip-hook-input" className="block text-xs font-medium text-zinc-300">
                  3-Second Hook Overlay
                </label>
                <input
                  id="clip-hook-input"
                  type="text"
                  maxLength={80}
                  value={draft.hookOverlay}
                  onChange={(e) => setDraft({ ...draft, hookOverlay: e.target.value })}
                  className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="clip-desc-input" className="block text-xs font-medium text-zinc-300">
                SEO Description
              </label>
              <textarea
                id="clip-desc-input"
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="clip-tags-input" className="block text-xs font-medium text-zinc-300">
                Hashtags (space or comma separated)
              </label>
              <input
                id="clip-tags-input"
                type="text"
                value={(draft.hashtags || []).join(' ')}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    hashtags: e.target.value
                      .split(/[\s,]+/)
                      .map((t) => t.trim())
                      .filter(Boolean)
                      .map((t) => (t.startsWith('#') ? t : `#${t}`))
                      .slice(0, 15),
                  })
                }
                className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200 focus:outline-none focus:border-violet-500"
              />
            </div>

            {/* Editing Cues List */}
            {(draft.editingCues || []).length > 0 && (
              <div className="pt-3 border-t border-zinc-800/70 space-y-2">
                <p className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>AI Director Editing Cues</span>
                </p>
                <div className="grid sm:grid-cols-2 gap-2">
                  {(draft.editingCues || []).map((cue, idx) => (
                    <div
                      key={`${cue.label}_${idx}`}
                      className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800/80 text-xs space-y-0.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-zinc-200">{cue.label}</span>
                        <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                          {formatSeconds(cue.time)} · {cue.type}
                        </span>
                      </div>
                      <p className="text-zinc-400 text-[11px]">{cue.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 3. Export, Render & Schedule/Publish */}
          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Download className="w-4 h-4 text-emerald-400" />
                <span>Export, Render & Publish</span>
              </h3>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime"
                  onChange={handleUploadLocalSource}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-zinc-400" />
                  <span>{uploadedVideoUrl ? 'Replace Source MP4' : 'Load Source MP4 for Render'}</span>
                </button>
              </div>
            </div>

            {/* Transparent Render Source Status (Zero screen recording!) */}
            <div
              data-testid="render-source-banner"
              className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs ${
                hasDirectMp4Source
                  ? 'bg-emerald-950/25 border-emerald-800/50 text-emerald-200'
                  : 'bg-sky-950/25 border-sky-800/50 text-sky-200'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Video className="w-3.5 h-3.5 shrink-0" />
                <span className="leading-snug">
                  {hasDirectMp4Source ? (
                    <>
                      <strong className="text-white">Genuine 9:16 MP4 Ready:</strong> Exports a clean H.264/AAC
                      .mp4 with your cropped footage, timed captions, upbeat music & automatic voice ducking.
                    </>
                  ) : (
                    <>
                      <strong className="text-white">MP4 & Google Drive Pipeline:</strong> Load a local MP4 or pick one
                      from Google Drive to render a clean 9:16 .mp4 with upbeat music & ducking (zero screen capture).
                    </>
                  )}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={isExportingVideo || isSavingMp4ToDrive || isPublishing}
                onClick={() => void handleRenderVerticalVideo()}
                className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isExportingVideo ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Film className="w-3.5 h-3.5 text-violet-400" />
                )}
                <span>Render 9:16 MP4</span>
              </button>

              <button
                type="button"
                disabled={isExportingVideo || isSavingMp4ToDrive || isPublishing}
                onClick={() => void handleSaveMp4ToDrive(false)}
                className="h-9 px-3.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 hover:bg-emerald-600/30 text-emerald-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                {isSavingMp4ToDrive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5 text-emerald-400" />
                )}
                <span>Save MP4 to Drive</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadBlob(generateSrt(draft), `${draft.id}_captions.srt`, 'text/plain;charset=utf-8')
                }
                className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-zinc-400" />
                <span>Download SRT</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    generateCapCutJson(draft, activeProject),
                    `${draft.id}_capcut.json`,
                    'application/json'
                  )
                }
                className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5 text-zinc-400" />
                <span>CapCut JSON</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    generateEditScript(draft, activeProject),
                    `${draft.id}_edit_script.md`,
                    'text/markdown'
                  )
                }
                className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-zinc-400" />
                <span>Edit Script</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void onSaveExportToDrive(
                    `ClipPulse_${draft.id}_EditScript.md`,
                    generateEditScript(draft, activeProject),
                    'text/plain'
                  )
                }
                className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <CloudUpload className="w-3.5 h-3.5 text-zinc-400" />
                <span>Save Script</span>
              </button>
            </div>

            {/* Google Drive MP4 Round-Trip Bar */}
            <div
              data-testid="drive-mp4-roundtrip"
              className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800/90 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Google Drive MP4 Round-Trip</span>
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Save generated .mp4 files directly to Google Drive, load Drive videos into Studio, or publish straight from Drive to YouTube.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {driveAccessToken ? (
                    <button
                      type="button"
                      onClick={() => setShowDrivePicker((v) => !v)}
                      className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{showDrivePicker ? 'Hide Drive MP4s' : 'Import MP4 from Drive'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onConnectDrive()}
                      className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Connect Google Drive</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isExportingVideo || isSavingMp4ToDrive || isPublishing}
                    onClick={() => void handleSaveMp4ToDrive(true)}
                    className="h-8 px-3 rounded-lg bg-violet-600/25 border border-violet-500/40 hover:bg-violet-600/35 text-xs font-semibold text-violet-100 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <CloudUpload className="w-3.5 h-3.5 text-violet-300" />
                    <span>Save MP4 to Drive & Upload</span>
                  </button>
                </div>
              </div>

              {showDrivePicker && driveAccessToken && (
                <div className="pt-2.5 border-t border-zinc-800 space-y-2">
                  {isLoadingDriveVideos ? (
                    <div className="flex items-center gap-2 text-xs text-zinc-400 py-1">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-400" />
                      <span>Loading MP4 videos from Google Drive...</span>
                    </div>
                  ) : drivePickerError ? (
                    <p className="text-xs text-red-300">{drivePickerError}</p>
                  ) : driveVideos.length === 0 ? (
                    <p className="text-xs text-zinc-400">
                      No .mp4 / .webm video files found in your Google Drive yet. Click &ldquo;Save MP4 to Drive&rdquo; above to store your first Short.
                    </p>
                  ) : (
                    <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                      {driveVideos.map((file) => {
                        const isBusy = busyDriveFileId === file.id;
                        const sizeLabel = file.size
                          ? `${(Number(file.size) / (1024 * 1024)).toFixed(2)} MB`
                          : '';
                        return (
                          <div
                            key={file.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-zinc-900 border border-zinc-800 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="font-medium text-zinc-100 truncate">{file.name}</p>
                              <p className="text-[10px] text-zinc-500">
                                {sizeLabel ? `${sizeLabel} · ` : ''}
                                {file.mimeType}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={async () => {
                                  setBusyDriveFileId(file.id);
                                  try {
                                    await onLoadDriveVideoToStudio(file);
                                    setShowDrivePicker(false);
                                  } finally {
                                    setBusyDriveFileId(null);
                                  }
                                }}
                                className="h-7 px-2.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {isBusy ? 'Loading...' : 'Load in Studio'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || isPublishing}
                                onClick={async () => {
                                  setBusyDriveFileId(file.id);
                                  setIsPublishing(true);
                                  setPublishError(null);
                                  try {
                                    const res = await onUploadDriveFileToYouTube(file, {
                                      clip: draft,
                                      privacyStatus: publishPrivacy,
                                      stayInStudio: true,
                                      onProgress: (s) => {
                                        setPublishProgress(s);
                                        setStatusMessage(s);
                                      },
                                    });
                                    if (res) {
                                      setPublishResult({
                                        mode: res.mode,
                                        youtubeVideoId: res.youtubeVideoId,
                                        status: res.status,
                                        privacy: publishPrivacy,
                                      });
                                    }
                                  } catch (err) {
                                    setPublishError(
                                      err instanceof Error ? err.message : 'Drive-to-YouTube upload failed.'
                                    );
                                  } finally {
                                    setPublishProgress(null);
                                    setBusyDriveFileId(null);
                                    setIsPublishing(false);
                                  }
                                }}
                                className="h-7 px-2.5 rounded bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Upload to YouTube
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Publish / Schedule Controls + Real YouTube OAuth Status */}
            <div className="pt-4 border-t border-zinc-800/80 space-y-3.5">
              {!hasYouTubeToken ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-lg bg-amber-950/35 border border-amber-800/60 text-xs text-amber-200">
                  <p className="leading-relaxed">
                    <span className="font-semibold text-amber-100">Not connected to YouTube yet: </span>
                    Connect your YouTube channel so Upload to YouTube publishes a real 9:16 MP4 Short directly to your channel.
                  </p>
                  <button
                    type="button"
                    onClick={() => void onConnectYouTube()}
                    className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Connect YouTube</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-emerald-950/30 border border-emerald-800/50 text-xs text-emerald-200">
                  <span>
                    Direct YouTube Upload Active · Channel:{' '}
                    <strong className="text-white">{connectedChannelTitle || 'Connected Channel'}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => void onConnectYouTube()}
                    className="text-[11px] font-medium text-emerald-300 hover:text-white underline underline-offset-2 cursor-pointer"
                  >
                    Switch / Reconnect
                  </button>
                </div>
              )}

              {/* Two clean responsive rows so Privacy, Date, Schedule, and Upload buttons NEVER clip horizontally */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="studio-privacy" className="block text-xs font-medium text-zinc-400">
                    Privacy
                  </label>
                  <select
                    id="studio-privacy"
                    value={publishPrivacy}
                    onChange={(e) => setPublishPrivacy(e.target.value as PrivacyStatus)}
                    className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                  >
                    <option value="public">Public (Shows on Shorts tab)</option>
                    <option value="unlisted">Unlisted (YouTube Studio link only)</option>
                    <option value="private">Private (YouTube Studio only)</option>
                  </select>
                </div>

                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="studio-schedule-dt" className="block text-xs font-medium text-zinc-400">
                    Schedule Date & Time
                  </label>
                  <input
                    id="studio-schedule-dt"
                    type="datetime-local"
                    value={scheduleDateTime}
                    onChange={(e) => setScheduleDateTime(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 font-mono focus:outline-none focus:border-violet-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isPublishing || isExportingVideo || isSavingMp4ToDrive}
                  onClick={() => void handlePublishAction(false)}
                  className="w-full h-10 px-4 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <CalendarPlus className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>Schedule Short</span>
                </button>
                <button
                  type="button"
                  disabled={isPublishing || isExportingVideo || isSavingMp4ToDrive}
                  onClick={() => void handlePublishAction(true)}
                  className="w-full h-10 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {isPublishing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {isPublishing
                      ? 'Uploading...'
                      : hasYouTubeToken
                        ? 'Upload MP4 to YouTube'
                        : 'Sandbox Preview'}
                  </span>
                </button>
              </div>

              {/* Inline live progress stage right below the Upload button */}
              {publishProgress && (
                <div
                  role="status"
                  className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg bg-violet-950/40 border border-violet-700/50 text-xs text-violet-100"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-violet-400 shrink-0" />
                  <span>{publishProgress}</span>
                </div>
              )}

              {/* Real Video Gate — Prevents synthetic Studio Canvas uploads; connects Local MP4 or Drive MP4 */}
              {realVideoGate && (
                <div
                  role="alert"
                  data-testid="real-video-gate"
                  className="p-4 rounded-lg bg-amber-950/40 border border-amber-700/70 text-xs text-amber-100 space-y-3"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold text-white">
                        Load your raw MP4 so only the real 9:16 video clip is rendered &amp; uploaded
                      </p>
                      <p className="leading-relaxed text-amber-200/90">{realVideoGate.message}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Load Local MP4</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRealVideoGate(null);
                        if (driveAccessToken) {
                          setShowDrivePicker(true);
                        } else {
                          void onConnectDrive();
                        }
                      }}
                      className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{driveAccessToken ? 'Pick MP4 from Google Drive' : 'Connect Google Drive'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Inline error message with 1-click Reconnect YouTube recovery */}
              {publishError && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg bg-red-950/45 border border-red-800/70 text-xs text-red-200 space-y-2.5"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{publishError}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {/YouTube Data API v3/i.test(publishError) && (
                      <a
                        href={YOUTUBE_API_ENABLE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Enable API on {OAUTH_GCP_PROJECT_ID}</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void onConnectYouTube()}
                      className="h-8 px-3 rounded-lg bg-red-900/70 hover:bg-red-800/80 border border-red-700/70 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Reconnect YouTube</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPublishError(null)}
                      className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-xs font-medium cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {/* Inline upload confirmation with direct YouTube Shorts & YouTube Studio links */}
              {publishResult && (
                <div
                  role="status"
                  className={`p-3.5 rounded-lg border text-xs space-y-2.5 ${
                    publishResult.mode === 'youtube'
                      ? 'bg-emerald-950/40 border-emerald-700/60 text-emerald-100'
                      : 'bg-amber-950/35 border-amber-700/60 text-amber-100'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        publishResult.mode === 'youtube' ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    />
                    <div className="space-y-1">
                      <p className="font-semibold text-white">
                        {publishResult.mode === 'youtube'
                          ? `Uploaded to YouTube! Video ID: ${publishResult.youtubeVideoId}`
                          : `Saved to Sandbox Preview (${publishResult.youtubeVideoId}) — NOT uploaded to YouTube`}
                      </p>
                      <p className="text-[11px] opacity-90">
                        {publishResult.mode === 'youtube'
                          ? publishResult.privacy === 'public'
                            ? 'YouTube is processing your 9:16 Short. Open YouTube Studio to monitor HD processing or view it on Shorts.'
                            : `Uploaded as ${publishResult.privacy}. Open YouTube Studio to view it or switch visibility to Public.`
                          : 'Connect your YouTube channel above to upload real 9:16 videos directly to YouTube.'}
                      </p>
                    </div>
                  </div>
                  {publishResult.mode === 'youtube' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`https://studio.youtube.com/video/${publishResult.youtubeVideoId}/edit`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Open in YouTube Studio</span>
                      </a>
                      <a
                        href={`https://www.youtube.com/shorts/${publishResult.youtubeVideoId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="h-8 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>View Short on YouTube</span>
                      </a>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
