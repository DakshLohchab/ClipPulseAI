import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  CalendarClock,
  Film,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Scissors,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import {
  clearDriveToken,
  clearYouTubeToken,
  getCachedDriveToken,
  getCachedYouTubeToken,
  logoutUser,
  signInWithEmail,
  signInWithGoogle,
  subscribeToAuth,
} from './lib/firebase';
import {
  deleteScheduledPostFromFirestore,
  loadClipsForProject,
  loadScheduledPosts,
  loadUserProfile,
  loadUserProjects,
  saveClipToFirestore,
  saveProjectToFirestore,
  saveScheduledPostToFirestore,
  saveUserProfile,
} from './lib/firestoreStore';
import { createSeedProjects, SAMPLE_VIDEO_PRESET, STUDIO_ASSETS } from './data/sampleProjects';
import type {
  ApiHealthStatus,
  BatchQueueItem,
  DriveFileItem,
  DurationRange,
  GeneratedClip,
  NavSection,
  NicheTone,
  PipelineProgressStep,
  PrivacyStatus,
  PublishMode,
  ScheduledPost,
  UserProfileSettings,
  VideoProject,
} from './types/studio';
import { AuthOnboarding } from './components/AuthOnboarding';
import { DashboardView } from './components/DashboardView';
import { ShortsStudioView } from './components/ShortsStudioView';
import { CreativeLabView } from './components/CreativeLabView';
import { SchedulerView } from './components/SchedulerView';
import { DriveAssetsView } from './components/DriveAssetsView';
import { SettingsView } from './components/SettingsView';
import {
  DISCOVER_CLIENT_TIMEOUT_MS,
  applyCopyrightSafeMetadata,
  loadClipStudioPrefs,
  normalizeGeneratedClip,
  parseYouTubeUrl,
  shouldRetryFastTransientDiscover,
  saveClipStudioPrefs,
} from './utils/studioLogic';
import {
  deleteDriveFileDirect,
  type DirectYouTubeUploadResult,
  downloadDriveFileBlobDirect,
  OAUTH_GCP_PROJECT_ID,
  ServerRelayNotFoundError,
  transferDriveFileToYouTubeViaServer,
  uploadDriveBinaryFileDirect,
  uploadDriveFileDirect,
  uploadShortToYouTubeDirect,
  verifyYouTubeChannelAccess,
  YOUTUBE_API_ENABLE_URL,
} from './utils/googleApiClient';
import { renderVerticalShortVideo } from './utils/videoRenderer';
import type { RenderProgressEvent } from './utils/renderProgress';
import type { ColabBridgeStatus } from './utils/colabMcpBridge';
import { fetchColabBridgeStatus, getPreferColabGpu } from './utils/colabClient';
import { loadN8nWebhookUrl, saveN8nWebhookUrl } from './utils/n8nBridge';

const TEST_STORAGE_KEY = 'clippulse_test_workspace_v1';

const DEFAULT_SETTINGS: UserProfileSettings = {
  ownerId: 'test_creator',
  displayName: 'Alex Mercer',
  email: 'creator@clippulse.studio',
  photoUrl: STUDIO_ASSETS.creatorAvatar,
  youtubeChannelTitle: 'Signal & Scale Studio (Test Mode)',
  youtubeChannelId: 'UC_TEST_SIGNAL_SCALE',
  youtubeConnected: true,
  testMode: true,
  autoGenerateOnPaste: false,
  defaultPrivacy: 'unlisted',
  preferredPostingTime: '18:00',
  defaultCaptionPreset: 'bold-yellow',
  brandVoicePrompt:
    'Sharp, high-retention creator voice. Lead with quantified curiosity hooks, crisp pacing, and zero filler greetings.',
  n8nWebhookUrl: loadN8nWebhookUrl(),
};

const SECTION_LABELS: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  studio: '9:16 Shorts Studio',
  'creative-lab': 'AI Creative Lab',
  scheduler: 'Schedule & Auto-Post',
  drive: 'Google Drive Assets',
  settings: 'Settings & Rules',
};

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
  onCancel?: () => void;
}

export default function App() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isTestMode, setIsTestMode] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('autostart') === '1';
  });
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [settings, setSettings] = useState<UserProfileSettings>(DEFAULT_SETTINGS);
  const [profileExistsInFirestore, setProfileExistsInFirestore] = useState(false);

  const [projects, setProjects] = useState<VideoProject[]>([]);
  const [clips, setClips] = useState<GeneratedClip[]>([]);
  const [posts, setPosts] = useState<ScheduledPost[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [pipelineSteps, setPipelineSteps] = useState<PipelineProgressStep[]>([]);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [lastBatchConfig, setLastBatchConfig] = useState<{
    targetClipCount: number;
    targetDurationRange: DurationRange;
    nicheTone: NicheTone;
    publishMode: PublishMode;
  }>({
    targetClipCount: 3,
    targetDurationRange: '30-45s',
    nicheTone: 'Podcast',
    publishMode: 'review_queue',
  });

  const [apiHealth, setApiHealth] = useState<ApiHealthStatus | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [youtubeToken, setYoutubeToken] = useState<string | null>(() => getCachedYouTubeToken());
  const [driveRefreshNonce, setDriveRefreshNonce] = useState(0);
  const [projectSourceVideos, setProjectSourceVideos] = useState<
    Record<string, { url: string; fileName: string; driveFileId?: string }>
  >({});
  const [colabStatus, setColabStatus] = useState<ColabBridgeStatus | null>(null);
  const [preferColabGpu, setPreferColabGpuState] = useState<boolean>(() => getPreferColabGpu());

  const handleAttachProjectSourceVideo = (
    projectId: string,
    url: string,
    fileName: string,
    driveFileId?: string
  ) => {
    if (!projectId || !url) return;
    setProjectSourceVideos((prev) => ({
      ...prev,
      [projectId]: { url, fileName, driveFileId },
    }));
  };

  // Each project owns its attachment for this tab. Replacing B must not invalidate A.
  const sourceRefs = useRef(projectSourceVideos);
  useEffect(() => {
    for (const [id, old] of Object.entries(sourceRefs.current)) {
      if (projectSourceVideos[id]?.url !== old.url) URL.revokeObjectURL(old.url);
    }
    sourceRefs.current = projectSourceVideos;
  }, [projectSourceVideos]);
  useEffect(() => () => {
    for (const source of Object.values(sourceRefs.current)) URL.revokeObjectURL(source.url);
  }, []);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [isConfirmRunning, setIsConfirmRunning] = useState(false);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);
  const [fallbackBanner, setFallbackBanner] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const showGlobalNotice = (msg: string | null, durationMs?: number) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setGlobalNotice(msg);
    if (msg && durationMs && durationMs > 0) {
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null;
        setGlobalNotice(null);
      }, durationMs);
    }
  };

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Fetch API health once on boot
  const fetchApiHealth = async () => {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        const data = (await res.json()) as ApiHealthStatus;
        setApiHealth(data);
      }
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void fetchApiHealth();
    void fetchColabBridgeStatus()
      .then((res) => setColabStatus(res.status))
      .catch(() => {});
  }, []);

  // Load Test Mode seed or saved workspace
  const hydrateTestWorkspace = () => {
    try {
      const raw = localStorage.getItem(TEST_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          projects?: VideoProject[];
          clips?: GeneratedClip[];
          posts?: ScheduledPost[];
          settings?: UserProfileSettings;
        };
        if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
          const safeProjects = parsed.projects;
          const safeClips = Array.isArray(parsed.clips)
            ? parsed.clips.map((c, idx) => {
                const normalized = normalizeGeneratedClip(c, {
                  ownerId: 'test_creator',
                  projectId: c?.projectId || safeProjects[0].id,
                  index: idx,
                });
                const prefs = loadClipStudioPrefs(normalized.id);
                return prefs ? { ...normalized, ...prefs } : normalized;
              })
            : [];
          const safePosts = Array.isArray(parsed.posts) ? parsed.posts : [];
          setProjects(safeProjects);
          setClips(safeClips);
          setPosts(safePosts);
          const resolvedWebhook = parsed.settings?.n8nWebhookUrl ?? loadN8nWebhookUrl();
          if (resolvedWebhook) {
            saveN8nWebhookUrl(resolvedWebhook);
          }
          setSettings({
            ...DEFAULT_SETTINGS,
            ...(parsed.settings || {}),
            n8nWebhookUrl: resolvedWebhook,
          });
          setSelectedProjectId(safeProjects[0]?.id ?? null);
          setSelectedClipId(safeClips[0]?.id ?? null);
          return;
        }
      }
    } catch {
      // Fallback to fresh seed
    }
    const seed = createSeedProjects('test_creator');
    setProjects(seed.projects);
    setClips(seed.clips);
    setPosts(seed.posts);
    setSettings({ ...DEFAULT_SETTINGS, n8nWebhookUrl: loadN8nWebhookUrl() });
    setSelectedProjectId(seed.projects[0]?.id ?? null);
    setSelectedClipId(seed.clips[0]?.id ?? null);
  };

  // Persist Test Mode changes to localStorage
  useEffect(() => {
    if (!isTestMode || firebaseUser) return;
    if (projects.length === 0) return;
    try {
      localStorage.setItem(
        TEST_STORAGE_KEY,
        JSON.stringify({ projects, clips, posts, settings })
      );
    } catch {
      // ignore quota
    }
  }, [isTestMode, firebaseUser, projects, clips, posts, settings]);

  // Hydrate initial Test Mode if ?autostart=1
  useEffect(() => {
    if (isTestMode && !firebaseUser && projects.length === 0) {
      hydrateTestWorkspace();
    }
  }, [isTestMode]);

  // Subscribe to Firebase Auth & hydrate Cloud Firestore when signed in
  useEffect(() => {
    const unsub = subscribeToAuth((user) => {
      setFirebaseUser(user);
      setDriveToken(getCachedDriveToken());
      setYoutubeToken(getCachedYouTubeToken());
      setAuthReady(true);

      if (user) {
        setIsTestMode(false);
        void (async () => {
          try {
            const loadedProfile = await loadUserProfile(user.uid);
            const savedWebhook = loadN8nWebhookUrl();
            if (loadedProfile) {
              setSettings({ ...loadedProfile, n8nWebhookUrl: savedWebhook });
              setProfileExistsInFirestore(true);
            } else {
              const initialProfile: UserProfileSettings = {
                ...DEFAULT_SETTINGS,
                ownerId: user.uid,
                displayName: user.displayName || user.email?.split('@')[0] || 'Creator',
                email: user.email || '',
                photoUrl: user.photoURL || STUDIO_ASSETS.creatorAvatar,
                youtubeChannelTitle: `${user.displayName || 'Creator'} Channel`,
                youtubeConnected: Boolean(getCachedYouTubeToken()),
                testMode: !getCachedYouTubeToken(),
                n8nWebhookUrl: savedWebhook,
              };
              setSettings(initialProfile);
              if (user.emailVerified) {
                await saveUserProfile(user.uid, initialProfile, false);
                setProfileExistsInFirestore(true);
              }
            }

            const [loadedProjects, loadedPosts] = await Promise.all([
              loadUserProjects(user.uid),
              loadScheduledPosts(user.uid),
            ]);

            if (loadedProjects.length > 0) {
              const allClipsArrays = await Promise.all(
                loadedProjects.map((p) => loadClipsForProject(user.uid, p.id))
              );
              const allClips = allClipsArrays.flat().map((c, idx) => {
                const normalized = normalizeGeneratedClip(c, {
                  ownerId: user.uid,
                  projectId: c.projectId,
                  index: idx,
                });
                const prefs = loadClipStudioPrefs(normalized.id);
                return prefs ? { ...normalized, ...prefs } : normalized;
              });
              setProjects(loadedProjects);
              setClips(allClips);
              setPosts(loadedPosts);
              setSelectedProjectId(loadedProjects[0]?.id ?? null);
              setSelectedClipId(allClips[0]?.id ?? null);
            } else {
              const seed = createSeedProjects(user.uid);
              setProjects(seed.projects);
              setClips(seed.clips);
              setPosts(seed.posts);
              setSelectedProjectId(seed.projects[0]?.id ?? null);
              setSelectedClipId(seed.clips[0]?.id ?? null);
            }
          } catch (err) {
            console.error('Firestore hydration warning:', err);
            const seed = createSeedProjects(user.uid);
            setProjects(seed.projects);
            setClips(seed.clips);
            setPosts(seed.posts);
            setSelectedProjectId(seed.projects[0]?.id ?? null);
            setSelectedClipId(seed.clips[0]?.id ?? null);
          }
        })();
      }
    });
    return unsub;
  }, []);

  const canWriteFirestore = Boolean(firebaseUser && firebaseUser.emailVerified);
  const currentOwnerId = firebaseUser?.uid || 'test_creator';

  const handleGoogleSignIn = async (scopeMode: 'drive' | 'youtube') => {
    setIsAuthenticating(true);
    setAuthError(null);
    setGlobalError(null);
    try {
      const { user, accessToken } = await signInWithGoogle({ scopeMode });
      if (scopeMode === 'drive') {
        setDriveToken(accessToken);
        setDriveRefreshNonce((n) => n + 1);
      } else if (scopeMode === 'youtube') {
        if (!accessToken) {
          clearYouTubeToken();
          setYoutubeToken(null);
          setSettings((prev) => ({ ...prev, youtubeConnected: false }));
          throw new Error(
            'Google sign-in completed, but no YouTube OAuth access token was returned. Please retry and grant all YouTube permissions.'
          );
        }

        // Verify channel & youtube.upload scope directly against Google's CORS-enabled APIs
        // (avoids Cloud Run Authorization header interception and reverse-proxy header stripping!)
        let verifiedChannel;
        try {
          verifiedChannel = await verifyYouTubeChannelAccess(accessToken);
        } catch (verifyErr) {
          clearYouTubeToken();
          setYoutubeToken(null);
          setSettings((prev) => ({ ...prev, youtubeConnected: false }));
          throw verifyErr;
        }

        const channelTitle = verifiedChannel.channelTitle || user.displayName || 'Connected YouTube Channel';
        const channelId = verifiedChannel.channelId || '';
        setYoutubeToken(accessToken);
        setSettings((prev) => ({
          ...prev,
          youtubeConnected: true,
          testMode: false,
          youtubeChannelTitle: channelTitle,
          youtubeChannelId: channelId || prev.youtubeChannelId,
        }));
        showGlobalNotice(
          `Connected YouTube Channel "${channelTitle}". Direct YouTube Shorts uploads are verified and active.`,
          6000
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      setAuthError(msg);
      setGlobalError(msg);
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleEmailAuth = async (email: string, password: string, mode: 'login' | 'signup') => {
    setIsAuthenticating(true);
    setAuthError(null);
    try {
      await signInWithEmail(email, password, mode);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Email authentication failed.');
      throw err;
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleContinueTestMode = () => {
    setAuthError(null);
    setIsTestMode(true);
    hydrateTestWorkspace();
  };

  const handleSignOut = async () => {
    setProjectSourceVideos({});
    if (firebaseUser) {
      await logoutUser();
    }
    setDriveToken(null);
    setYoutubeToken(null);
    setIsTestMode(false);
    setActiveSection('dashboard');
  };

  // Animated 5-step AI Clip Discovery Pipeline
  const handleGenerateFromUrl = async (params: {
    sourceFile?: File;
    url: string;
    targetClipCount: number;
    targetDurationRange: DurationRange;
    nicheTone: NicheTone;
    publishMode: PublishMode;
  }) => {
    setIsProcessing(true);
    setPipelineError(null);
    setFallbackBanner(null);

    const steps: PipelineProgressStep[] = [
      { id: 'meta', label: 'Fetching Metadata', status: 'active' },
      { id: 'analyze', label: 'Multimodal AI Analysis', status: 'pending' },
      { id: 'score', label: 'Scoring Viral Hooks', status: 'pending' },
      { id: 'captions', label: 'Generating Timed Captions', status: 'pending' },
      { id: 'previews', label: 'Building 9:16 Previews', status: 'pending' },
    ];
    setPipelineSteps(steps);

    const advanceStep = (doneIdx: number) => {
      setPipelineSteps((prev) =>
        prev.map((s, idx) => ({
          ...s,
          status: idx <= doneIdx ? 'done' : idx === doneIdx + 1 ? 'active' : 'pending',
        }))
      );
    };

    try {
      // Step 1: Metadata
      const metaRes = await fetch('/api/youtube/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: params.url }),
      });
      const metaData = await metaRes.json().catch(() => null);
      if (!metaRes.ok || !metaData || typeof metaData !== 'object') {
        throw new Error(metaData?.error || 'Failed to read YouTube metadata.');
      }
      advanceStep(0);

      // Step 2-4: Server-side Gemini Structured Clip Discovery with fresh 120s AbortController per fast transient retry
      const progressTimer = window.setTimeout(() => advanceStep(1), 1100);
      const progressTimer2 = window.setTimeout(() => advanceStep(2), 2600);

      type DiscoverPayload = {
        error?: string;
        fallbackGenerated?: boolean;
        fallbackReason?: string;
        groundedInVideo?: boolean;
        modelUsed?: string;
        clips?: Partial<GeneratedClip>[];
        metadata?: {
          canonicalUrl?: string;
          videoId?: string;
          title?: string;
          channelName?: string;
          thumbnailUrl?: string;
          durationSeconds?: number;
        };
      };

      let discoverRes: Response | null = null;
      let discoverData: DiscoverPayload | null = null;
      try {
        for (let attemptIdx = 0; attemptIdx < 2; attemptIdx++) {
          if (attemptIdx > 0) {
            await new Promise((r) => window.setTimeout(r, 1500));
          }
          const attemptController = new AbortController();
          const abortTimer = window.setTimeout(
            () => attemptController.abort(),
            DISCOVER_CLIENT_TIMEOUT_MS
          );
          const attemptStart = Date.now();
          try {
            discoverRes = await fetch('/api/clips/discover', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: attemptController.signal,
              body: JSON.stringify({
                url: params.url,
                targetClipCount: params.targetClipCount,
                targetDurationRange: params.targetDurationRange,
                nicheTone: params.nicheTone,
                brandVoicePrompt: settings.brandVoicePrompt,
                defaultCaptionPreset: settings.defaultCaptionPreset,
              }),
            });
          } finally {
            window.clearTimeout(abortTimer);
          }
          discoverData = (await discoverRes.json().catch(() => null)) as DiscoverPayload | null;
          const hasClips =
            discoverRes.ok &&
            Boolean(discoverData && Array.isArray(discoverData.clips) && discoverData.clips.length > 0);
          if (hasClips) break;
          const elapsedMs = Date.now() - attemptStart;
          if (
            !shouldRetryFastTransientDiscover({
              status: discoverRes.status,
              hasClips,
              attemptIdx,
              elapsedMs,
            })
          ) {
            break;
          }
        }
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          throw new Error(
            'Clip generation took longer than expected. Please try again or choose a shorter clip count.'
          );
        }
        throw fetchErr;
      } finally {
        window.clearTimeout(progressTimer);
        window.clearTimeout(progressTimer2);
      }

      if (!discoverRes || !discoverRes.ok) {
        throw new Error(discoverData?.error || 'AI clip discovery failed. Please try Generate Shorts again.');
      }
      if (!discoverData || !Array.isArray(discoverData.clips) || discoverData.clips.length === 0) {
        throw new Error(
          'Clip discovery returned an empty response. Please try clicking Generate Shorts again.'
        );
      }

      advanceStep(3);
      const now = new Date().toISOString();
      const projectId = `proj_${Date.now().toString(36)}`;
      const returnedClips = discoverData.clips.map((c, idx) =>
        normalizeGeneratedClip(c, {
          ownerId: currentOwnerId,
          projectId,
          privacyStatus: settings.defaultPrivacy,
          index: idx,
        })
      );

      const resolvedMeta = discoverData.metadata || metaData;
      const avgScore =
        returnedClips.length > 0
          ? Math.round(
              returnedClips.reduce((sum, c) => sum + c.viralityScore, 0) / returnedClips.length
            )
          : 88;

      const newProject: VideoProject = {
        id: projectId,
        ownerId: currentOwnerId,
        youtubeUrl: resolvedMeta.canonicalUrl || params.url,
        youtubeVideoId: resolvedMeta.videoId || metaData.videoId || '',
        title: resolvedMeta.title || metaData.title || 'YouTube Video',
        channelName: resolvedMeta.channelName || metaData.channelName || 'YouTube Creator',
        thumbnailUrl: resolvedMeta.thumbnailUrl || metaData.thumbnailUrl || STUDIO_ASSETS.thumbPodcast,
        durationSeconds: Number(resolvedMeta.durationSeconds || metaData.durationSeconds || 900),
        targetClipCount: params.targetClipCount,
        targetDurationRange: params.targetDurationRange,
        nicheTone: params.nicheTone,
        publishMode: params.publishMode,
        status: 'clips_ready',
        clipsCount: returnedClips.length,
        avgViralityScore: avgScore,
        createdAt: now,
        updatedAt: now,
      };

      // Update local UI immediately so clips are never stalled waiting on cloud writes
      setProjects((prev) => [newProject, ...prev]);
      setClips((prev) => [...returnedClips, ...prev]);
      setSelectedProjectId(newProject.id);
      setSelectedClipId(returnedClips[0]?.id ?? null);

      if (canWriteFirestore) {
        void (async () => {
          try {
            await saveProjectToFirestore(newProject, false);
            await Promise.all(returnedClips.map((c) => saveClipToFirestore(c, false)));
          } catch (fsErr) {
            console.error('Background Firestore save warning:', fsErr);
          }
        })();
      }

      const sourceUrl = params.sourceFile ? URL.createObjectURL(params.sourceFile) : null;
      if (sourceUrl && params.sourceFile) {
        handleAttachProjectSourceVideo(projectId, sourceUrl, params.sourceFile.name);
      }
      advanceStep(4);
      setActiveSection('studio');
      if (sourceUrl && params.publishMode === 'auto_publish' && returnedClips[0] && youtubeToken) {
        // The React project state has not committed yet. Pass this specific file and project.
        await handleScheduleOrPublishClip(returnedClips[0], {
          privacyStatus: settings.defaultPrivacy,
          sourceVideoUrl: sourceUrl,
          project: newProject,
          publishNow: true,
        }).catch(() => { /* Publish displays its own error. Keep the generated clips. */ });
        return;
      }
      if (discoverData.fallbackGenerated) {
        setFallbackBanner(
          'AI hit a free-tier limit, so ClipPulse AI created starter clips automatically. Click "Regenerate Hook" or edit captions in Shorts Studio and render/upload right away.'
        );
      } else {
        showGlobalNotice(
          params.publishMode === 'auto_publish' && !youtubeToken
            ? 'Clips ready. Connect YouTube and confirm the upload in Studio.'
            : 'Clips ready for review. ' + (sourceUrl ? 'Original attached.' : 'Attach the original once to export.'),
          5000
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected error analyzing YouTube URL.';
      setPipelineError(msg);
      setPipelineSteps((prev) =>
        prev.map((s) => (s.status === 'active' ? { ...s, status: 'error' } : s))
      );
    } finally {
      setIsProcessing(false);
    }
  };

  // Process a single item in the simultaneous Batch Queue
  const processSingleBatchItem = async (
    item: BatchQueueItem,
    cfg: {
      targetClipCount: number;
      targetDurationRange: DurationRange;
      nicheTone: NicheTone;
      publishMode: PublishMode;
    }
  ) => {
    const updateItem = (patch: Partial<BatchQueueItem>) => {
      setBatchQueue((prev) => prev.map((it) => (it.id === item.id ? { ...it, ...patch } : it)));
    };

    try {
      updateItem({ status: 'fetching', error: undefined, startedAt: new Date().toISOString() });
      const metaRes = await fetch('/api/youtube/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: item.url }),
      });
      const metaData = await metaRes.json().catch(() => null);
      if (!metaRes.ok || !metaData) {
        throw new Error(metaData?.error || 'Failed to read YouTube metadata.');
      }

      updateItem({
        status: 'analyzing',
        title: metaData.title,
        channelName: metaData.channelName,
        thumbnailUrl: metaData.thumbnailUrl,
      });

      type BatchDiscoverPayload = {
        error?: string;
        fallbackGenerated?: boolean;
        fallbackReason?: string;
        clips?: Partial<GeneratedClip>[];
        metadata?: {
          canonicalUrl?: string;
          videoId?: string;
          title?: string;
          channelName?: string;
          thumbnailUrl?: string;
          durationSeconds?: number;
        };
      };
      let discoverRes: Response | null = null;
      let discoverData: BatchDiscoverPayload | null = null;
      try {
        for (let attemptIdx = 0; attemptIdx < 2; attemptIdx++) {
          if (attemptIdx > 0) {
            await new Promise((r) => window.setTimeout(r, 1500));
          }
          const attemptController = new AbortController();
          const abortTimer = window.setTimeout(
            () => attemptController.abort(),
            DISCOVER_CLIENT_TIMEOUT_MS
          );
          const attemptStart = Date.now();
          try {
            discoverRes = await fetch('/api/clips/discover', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: attemptController.signal,
              body: JSON.stringify({
                url: item.url,
                targetClipCount: cfg.targetClipCount,
                targetDurationRange: cfg.targetDurationRange,
                nicheTone: cfg.nicheTone,
                brandVoicePrompt: settings.brandVoicePrompt,
                defaultCaptionPreset: settings.defaultCaptionPreset,
              }),
            });
          } finally {
            window.clearTimeout(abortTimer);
          }
          discoverData = (await discoverRes.json().catch(() => null)) as BatchDiscoverPayload | null;
          const hasClips =
            discoverRes.ok &&
            Boolean(discoverData && Array.isArray(discoverData.clips) && discoverData.clips.length > 0);
          if (hasClips) break;
          const elapsedMs = Date.now() - attemptStart;
          if (
            !shouldRetryFastTransientDiscover({
              status: discoverRes.status,
              hasClips,
              attemptIdx,
              elapsedMs,
            })
          ) {
            break;
          }
        }
      } catch (fetchErr) {
        if (fetchErr instanceof DOMException && fetchErr.name === 'AbortError') {
          throw new Error(
            'Clip generation took longer than expected. Please retry this queued video.'
          );
        }
        throw fetchErr;
      }

      if (!discoverRes || !discoverRes.ok) {
        throw new Error(discoverData?.error || 'AI clip discovery failed.');
      }
      if (!discoverData || !Array.isArray(discoverData.clips) || discoverData.clips.length === 0) {
        throw new Error('No clips were returned for this video.');
      }

      const now = new Date().toISOString();
      const projectId = `proj_${Date.now().toString(36)}_${item.videoId.slice(0, 4)}`;
      const returnedClips = discoverData.clips.map((c, idx) =>
        normalizeGeneratedClip(c, {
          ownerId: currentOwnerId,
          projectId,
          privacyStatus: settings.defaultPrivacy,
          index: idx,
        })
      );

      const resolvedMeta = discoverData.metadata || metaData;
      const avgScore = Math.round(
        returnedClips.reduce((sum, c) => sum + c.viralityScore, 0) / returnedClips.length
      );

      const newProject: VideoProject = {
        id: projectId,
        ownerId: currentOwnerId,
        youtubeUrl: resolvedMeta.canonicalUrl || item.url,
        youtubeVideoId: resolvedMeta.videoId || item.videoId,
        title: resolvedMeta.title || metaData.title || 'YouTube Video',
        channelName: resolvedMeta.channelName || metaData.channelName || 'YouTube Creator',
        thumbnailUrl: resolvedMeta.thumbnailUrl || metaData.thumbnailUrl || STUDIO_ASSETS.thumbPodcast,
        durationSeconds: Number(resolvedMeta.durationSeconds || metaData.durationSeconds || 600),
        targetClipCount: cfg.targetClipCount,
        targetDurationRange: cfg.targetDurationRange,
        nicheTone: cfg.nicheTone,
        publishMode: cfg.publishMode,
        status: 'clips_ready',
        clipsCount: returnedClips.length,
        avgViralityScore: avgScore,
        createdAt: now,
        updatedAt: now,
      };

      setProjects((prev) => [newProject, ...prev]);
      setClips((prev) => [...returnedClips, ...prev]);
      if (discoverData.fallbackGenerated) {
        setFallbackBanner(
          'AI hit a free-tier limit on a queued video, so starter clips were created automatically. Open Studio to click "Regenerate Hook", edit captions, or render/upload.'
        );
      }

      if (canWriteFirestore) {
        void (async () => {
          try {
            await saveProjectToFirestore(newProject, false);
            await Promise.all(returnedClips.map((c) => saveClipToFirestore(c, false)));
          } catch (fsErr) {
            console.error('Background batch Firestore save warning:', fsErr);
          }
        })();
      }

      updateItem({
        status: 'completed',
        title: newProject.title,
        channelName: newProject.channelName,
        thumbnailUrl: newProject.thumbnailUrl,
        clipsGenerated: returnedClips.length,
        projectId: newProject.id,
        completedAt: new Date().toISOString(),
      });
    } catch (err) {
      updateItem({
        status: 'failed',
        error: err instanceof Error ? err.message : 'Failed to process video.',
      });
    }
  };

  // Simultaneous Batch Processing Queue (up to 3 concurrent workers)
  const handleRunBatchUrls = async (params: {
    urls: string[];
    targetClipCount: number;
    targetDurationRange: DurationRange;
    nicheTone: NicheTone;
    publishMode: PublishMode;
  }) => {
    const newItems: BatchQueueItem[] = params.urls
      .map((url, idx): BatchQueueItem | null => {
        const parsed = parseYouTubeUrl(url);
        if (!parsed.valid || !parsed.videoId || !parsed.canonicalUrl) return null;
        return {
          id: `batch_${Date.now().toString(36)}_${idx}`,
          url: parsed.canonicalUrl,
          videoId: parsed.videoId,
          status: 'queued',
          targetClipCount: params.targetClipCount,
          clipsGenerated: 0,
        };
      })
      .filter((x): x is BatchQueueItem => x !== null);

    if (newItems.length === 0) return;

    const cfg = {
      targetClipCount: params.targetClipCount,
      targetDurationRange: params.targetDurationRange,
      nicheTone: params.nicheTone,
      publishMode: params.publishMode,
    };
    setLastBatchConfig(cfg);
    setBatchQueue((prev) => [...newItems, ...prev]);
    setIsBatchRunning(true);

    try {
      const queueCopy = [...newItems];
      const concurrency = Math.min(3, queueCopy.length);
      const workers = Array.from({ length: concurrency }, async (_, workerIdx) => {
        if (workerIdx > 0) {
          await new Promise((resolve) => setTimeout(resolve, workerIdx * 500));
        }
        while (queueCopy.length > 0) {
          const next = queueCopy.shift();
          if (!next) break;
          await processSingleBatchItem(next, cfg);
        }
      });
      await Promise.all(workers);
      showGlobalNotice(
        `Batch queue finished processing ${newItems.length} ${newItems.length === 1 ? 'video' : 'videos'}.`,
        5000
      );
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleRetryBatchItem = async (itemId: string) => {
    const target = batchQueue.find((it) => it.id === itemId);
    if (!target) return;
    setIsBatchRunning(true);
    try {
      await processSingleBatchItem(target, lastBatchConfig);
    } finally {
      setIsBatchRunning(false);
    }
  };

  const handleClearCompletedBatch = () => {
    setBatchQueue((prev) => prev.filter((item) => item.status !== 'completed'));
  };

  // One-click Sample Video flow: animates pipeline and opens the flagship sample episode in 9:16 Studio
  const handleTrySampleVideo = async () => {
    setPipelineError(null);
    setIsProcessing(true);
    const steps: PipelineProgressStep[] = [
      { id: 'meta', label: 'Fetching Metadata', status: 'active' },
      { id: 'analyze', label: 'Multimodal AI Analysis', status: 'pending' },
      { id: 'score', label: 'Scoring Viral Hooks', status: 'pending' },
      { id: 'captions', label: 'Generating Timed Captions', status: 'pending' },
      { id: 'previews', label: 'Building 9:16 Previews', status: 'pending' },
    ];
    setPipelineSteps(steps);

    for (let i = 0; i < steps.length; i++) {
      await new Promise((r) => setTimeout(r, 220));
      setPipelineSteps((prev) =>
        prev.map((s, idx) => ({
          ...s,
          status: idx <= i ? 'done' : idx === i + 1 ? 'active' : 'pending',
        }))
      );
    }

    const existingSample = projects.find((p) => p.youtubeUrl === SAMPLE_VIDEO_PRESET.url);
    if (existingSample) {
      const firstClip = clips.find((c) => c.projectId === existingSample.id);
      setSelectedProjectId(existingSample.id);
      if (firstClip) setSelectedClipId(firstClip.id);
    } else {
      const seed = createSeedProjects(currentOwnerId);
      setProjects((prev) => [seed.projects[0], ...prev]);
      setClips((prev) => [
        ...seed.clips.filter((c) => c.projectId === seed.projects[0].id),
        ...prev,
      ]);
      setSelectedProjectId(seed.projects[0].id);
      setSelectedClipId(seed.clips[0].id);
    }

    setIsProcessing(false);
    setActiveSection('studio');
    showGlobalNotice('Loaded sample episode in the 9:16 Vertical Shorts Studio.', 4000);
  };

  const handleUpdateClip = async (updatedClip: GeneratedClip) => {
    saveClipStudioPrefs(updatedClip);
    setClips((prev) => prev.map((c) => (c.id === updatedClip.id ? updatedClip : c)));
    if (canWriteFirestore) {
      await saveClipToFirestore(updatedClip, true);
    }
  };

  const handleApplyStyleToProjectClips = async (sourceClip: GeneratedClip) => {
    const projectTargets = clips.filter((c) => c.projectId === sourceClip.projectId);
    const updatedList = clips.map((c) =>
      c.projectId === sourceClip.projectId
        ? {
            ...c,
            captionStyle: sourceClip.captionStyle,
            captionFontSize: sourceClip.captionFontSize,
            captionYPosition: sourceClip.captionYPosition,
            cropMode: sourceClip.cropMode,
            cropFocalX: sourceClip.cropFocalX,
            cropFocalY: sourceClip.cropFocalY,
            cropZoom: sourceClip.cropZoom,
            aiSpotlightTracking: sourceClip.aiSpotlightTracking,
            topEdgeTrimPercent: sourceClip.topEdgeTrimPercent,
            stripSourceTitles: sourceClip.stripSourceTitles,
            colorGrade: sourceClip.colorGrade,
            outroCta: sourceClip.outroCta,
            copyrightSafe: sourceClip.copyrightSafe,
            copyrightAudioMode: sourceClip.copyrightAudioMode,
            copyrightAttribution: sourceClip.copyrightAttribution,
            backgroundMusicTrackId: sourceClip.backgroundMusicTrackId,
            backgroundMusicVolume: sourceClip.backgroundMusicVolume,
            autoDuckingEnabled: sourceClip.autoDuckingEnabled,
            duckingDepthPercent: sourceClip.duckingDepthPercent,
            updatedAt: new Date().toISOString(),
          }
        : c
    );
    updatedList
      .filter((c) => c.projectId === sourceClip.projectId)
      .forEach((c) => saveClipStudioPrefs(c));
    setClips(updatedList);
    if (canWriteFirestore) {
      await Promise.all(
        updatedList
          .filter((c) => c.projectId === sourceClip.projectId)
          .map((c) => saveClipToFirestore(c, true).catch(() => {}))
      );
    }
    showGlobalNotice(
      `Applied framing, edge trim, LUT, and caption style across all ${projectTargets.length} Shorts in this project.`,
      5000
    );
  };

  const handleQueueAllProjectClips = async (projectId: string, privacyStatus: PrivacyStatus) => {
    const projectTargets = clips.filter((c) => c.projectId === projectId);
    if (projectTargets.length === 0) return;
    const baseTime = Date.now() + 2 * 60 * 60 * 1000;
    const errors: Array<{ clipTitle: string; error: string }> = [];
    let succeeded = 0;

    for (let i = 0; i < projectTargets.length; i++) {
      const targetClip = projectTargets[i];
      const scheduledIso = new Date(baseTime + i * 4 * 60 * 60 * 1000).toISOString();
      try {
        await handleScheduleOrPublishClip(targetClip, {
          privacyStatus,
          scheduledFor: scheduledIso,
          publishNow: false,
          stayInStudio: true,
        });
        succeeded++;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        errors.push({
          clipTitle: targetClip.title,
          error: err instanceof Error ? err.message : 'Failed to queue clip.',
        });
      }
    }

    if (errors.length > 0) {
      setGlobalError(
        `Queued ${succeeded}/${projectTargets.length} Shorts. Failed: ${errors
          .map((e) => `${e.clipTitle} (${e.error})`)
          .join('; ')}`
      );
    } else {
      showGlobalNotice(
        `Queued all ${succeeded} Shorts sequentially without leaving Studio.`,
        6000
      );
    }
  };

  const handleBatchUploadAllProjectClips = async (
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
  ): Promise<{
    total: number;
    succeeded: number;
    failed: Array<{ clipId: string; clipTitle: string; error: string }>;
  }> => {
    const projectTargets = clips.filter((c) => c.projectId === projectId);
    const total = projectTargets.length;
    if (total === 0) {
      return { total: 0, succeeded: 0, failed: [] };
    }

    const attachedEntry = projectSourceVideos[projectId];
    const resolvedSourceUrl = options.sourceVideoUrl || attachedEntry?.url || null;
    const resolvedDriveId = options.driveSourceFileId || attachedEntry?.driveFileId;
    const resolvedDriveName = options.driveSourceFileName || attachedEntry?.fileName;
    const activeDriveToken = driveToken || getCachedDriveToken();
    const failed: Array<{ clipId: string; clipTitle: string; error: string }> = [];
    let succeeded = 0;

    for (let i = 0; i < total; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('Batch upload cancelled.', 'AbortError');
      }
      const targetClip = projectTargets[i];
      options.onClipProgress?.({
        index: i,
        total,
        clip: targetClip,
        progressEvent: {
          phase: 'preparing',
          phasePercent: 10,
          stageLabel: `Clip ${i + 1}/${total}: Preparing "${targetClip.title}"…`,
          detailText: `Rendering & uploading clip ${i + 1} of ${total}`,
          resetMonotonic: true,
        },
      });
      try {
        await handleScheduleOrPublishClip(targetClip, {
          privacyStatus: options.privacyStatus,
          scheduledFor: options.scheduledFor,
          publishNow: !options.scheduledFor,
          uploadedVideoEl: options.uploadedVideoEl,
          sourceVideoUrl: resolvedSourceUrl,
          driveSourceFileId: resolvedDriveId,
          driveSourceFileName: resolvedDriveName,
          hasUploadedVideo: options.hasUploadedVideo ?? Boolean(resolvedSourceUrl),
          autoSaveToDrive: Boolean(activeDriveToken),
          stayInStudio: true,
          signal: options.signal,
          onProgress: (stage) => {
            options.onClipProgress?.({
              index: i,
              total,
              clip: targetClip,
              stage: `Clip ${i + 1}/${total}: ${stage}`,
            });
          },
          onProgressEvent: (ev) => {
            options.onClipProgress?.({
              index: i,
              total,
              clip: targetClip,
              progressEvent: {
                ...ev,
                stageLabel: `Clip ${i + 1}/${total}: ${ev.stageLabel}`,
              },
            });
          },
        });
        succeeded++;
      } catch (err) {
        if (options.signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          throw err instanceof DOMException && err.name === 'AbortError'
            ? err
            : new DOMException('Batch upload cancelled.', 'AbortError');
        }
        failed.push({
          clipId: targetClip.id,
          clipTitle: targetClip.title,
          error: err instanceof Error ? err.message : 'Upload failed.',
        });
      }
    }

    if (failed.length > 0) {
      setGlobalError(
        `Uploaded ${succeeded}/${total} Shorts. Failed: ${failed
          .map((f) => `${f.clipTitle} (${f.error})`)
          .join('; ')}`
      );
    } else {
      showGlobalNotice(
        `Successfully processed and uploaded all ${succeeded} Shorts from this project.`,
        8000
      );
    }

    return { total, succeeded, failed };
  };

  const parseApiResponse = async (res: Response): Promise<Record<string, unknown>> => {
    const rawText = await res.text();
    if (!rawText) return {};
    try {
      return JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      const cleaned = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return {
        error:
          res.status === 413
            ? 'Upload exceeds the server request size limit (HTTP 413).'
            : cleaned
              ? `Server returned HTTP ${res.status}: ${cleaned.slice(0, 220)}`
              : `Publish request failed (HTTP ${res.status}).`,
      };
    }
  };

  const executeYouTubePublish = async (params: {
    title: string;
    description: string;
    hashtags: string[];
    privacyStatus: PrivacyStatus;
    scheduledFor?: string;
    ytToken: string | null;
    renderedBlob?: Blob | null;
    videoMimeType?: string;
    signal?: AbortSignal;
    phasePercentStart?: number;
    sourceLabel?: string;
    onProgress?: (stage: string) => void;
    onProgressEvent?: (ev: RenderProgressEvent) => void;
  }): Promise<{
    mode: 'youtube' | 'sandbox';
    uploadedToYouTube: boolean;
    status: 'published' | 'scheduled';
    youtubeVideoId: string;
    requestLog: string;
  }> => {
    const {
      title,
      description,
      hashtags,
      privacyStatus,
      scheduledFor,
      ytToken,
      renderedBlob,
      signal,
      phasePercentStart = 0,
      sourceLabel,
      onProgress,
      onProgressEvent,
    } = params;
    const videoMimeType = (params.videoMimeType || 'video/webm').split(';')[0] || 'video/webm';

    if (signal?.aborted) {
      throw new DOMException('Render aborted by user.', 'AbortError');
    }

    const fetchWithTimeout = async (url: string, init: RequestInit, timeoutMs: number, stepName: string) => {
      if (signal?.aborted) {
        throw new DOMException(`${stepName} cancelled.`, 'AbortError');
      }
      const controller = new AbortController();
      const onExtAbort = () => controller.abort();
      signal?.addEventListener('abort', onExtAbort, { once: true });
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(url, { ...init, signal: controller.signal });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (signal?.aborted) {
            throw new DOMException(`${stepName} cancelled.`, 'AbortError');
          }
          throw new Error(`${stepName} timed out after ${Math.round(timeoutMs / 1000)}s. Please retry.`);
        }
        throw err;
      } finally {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onExtAbort);
      }
    };

    // Live uploads must obtain a real YouTube session and video ID.
    if (ytToken) {
      if (!renderedBlob || renderedBlob.size < 100) {
        throw new Error('Rendered 9:16 video stream was empty. Please retry.');
      }
      try {
        return await uploadShortToYouTubeDirect({
          accessToken: ytToken,
          title,
          description,
          hashtags,
          privacyStatus,
          scheduledFor,
          renderedBlob,
          videoMimeType,
          signal,
          phasePercentStart,
          sourceLabel,
          onProgress,
          onProgressEvent,
        });
      } catch (ytErr) {
        const msg = ytErr instanceof Error ? ytErr.message : 'YouTube upload failed.';
        if (/session expired|HTTP 401/i.test(msg)) {
          clearYouTubeToken();
          setYoutubeToken(null);
        }
        throw ytErr;
      }
    }

    // Transparent Sandbox Preview Mode when YouTube OAuth is not connected yet
    onProgress?.('Validating Sandbox Preview payload...');
    const initRes = await fetchWithTimeout(
      '/api/youtube/publish/init',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description,
          hashtags,
          privacyStatus,
          scheduledFor,
          videoSize: 0,
          videoMimeType,
        }),
      },
      20000,
      'Sandbox preview'
    );
    const initData = await parseApiResponse(initRes);
    if (!initRes.ok) {
      throw new Error(String(initData.error || `Sandbox preview failed (HTTP ${initRes.status}).`));
    }
    return {
      mode: 'sandbox',
      uploadedToYouTube: false,
      status: initData.status === 'published' ? 'published' : 'scheduled',
      youtubeVideoId: String(initData.youtubeVideoId || `sbx_${Date.now().toString(36)}`),
      requestLog: String(initData.requestLog || '{}'),
    };
  };

  const saveRenderedVideoToDriveAndFetch = async (params: {
    clipTitle: string;
    clipId: string;
    blob: Blob;
    mimeType: string;
    signal?: AbortSignal;
    onProgress?: (stage: string) => void;
    onProgressEvent?: (ev: RenderProgressEvent) => void;
  }): Promise<{
    driveFile: DriveFileItem;
    uploadBlob: Blob;
    uploadMime: string;
  } | null> => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    if (!activeDriveToken) return null;

    const ext = params.mimeType.includes('mp4') ? 'mp4' : 'webm';
    const slug = (params.clipTitle || params.clipId)
      .replace(/#shorts/gi, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 36);
    const driveFileName = `ClipPulse_${slug || params.clipId}_9x16.${ext}`;

    params.onProgress?.(`Saving "${driveFileName}" to Google Drive...`);
    params.onProgressEvent?.({
      phase: 'saving-drive',
      phasePercent: 3,
      stageLabel: 'Saving 9:16 MP4 to Google Drive…',
      detailText: `Uploading ${(params.blob.size / (1024 * 1024)).toFixed(2)} MB to your Drive`,
      bytesUploaded: 0,
      bytesTotal: params.blob.size,
    });

    const savedDriveFile = await uploadDriveBinaryFileDirect(
      activeDriveToken,
      driveFileName,
      params.blob,
      params.mimeType,
      {
        signal: params.signal,
        onProgress: ({ percent, loadedBytes, totalBytes }) => {
          params.onProgress?.(`Saving MP4 to Google Drive (${percent}%)...`);
          params.onProgressEvent?.({
            phase: 'saving-drive',
            phasePercent: percent,
            stageLabel: `Saving MP4 to Google Drive (${percent}%)`,
            detailText: `Archiving "${driveFileName}" on Drive before YouTube upload`,
            bytesUploaded: loadedBytes,
            bytesTotal: totalBytes,
          });
        },
      }
    );

    setDriveRefreshNonce((n) => n + 1);
    if (params.signal?.aborted) {
      throw new DOMException('Render aborted by user.', 'AbortError');
    }
    if (!savedDriveFile?.id) {
      throw new Error('Google Drive upload did not return a confirmed file ID.');
    }

    params.onProgress?.(`"${savedDriveFile.name || driveFileName}" saved to Drive; starting YouTube upload...`);
    params.onProgressEvent?.({
      phase: 'uploading',
      phasePercent: 5,
      stageLabel: 'Drive MP4 confirmed; starting YouTube upload…',
      detailText: `Uploading verified 9:16 MP4 "${savedDriveFile.name || driveFileName}" directly to YouTube`,
      bytesUploaded: 0,
      bytesTotal: params.blob.size,
    });

    return {
      driveFile: savedDriveFile,
      uploadBlob: params.blob,
      uploadMime: params.mimeType,
    };
  };

  const handleScheduleOrPublishClip = async (
    clip: GeneratedClip,
    options: {
      privacyStatus: PrivacyStatus;
      scheduledFor?: string;
      publishNow: boolean;
      uploadedVideoEl?: HTMLVideoElement | null;
      sourceVideoUrl?: string | null;
      driveSourceFileId?: string;
      driveSourceFileName?: string;
      hasUploadedVideo?: boolean;
      videoStartsAtClipStart?: boolean;
      project?: VideoProject;
      preRenderedVideo?: { blob: Blob; mimeType: string } | null;
      preSavedDriveFile?: DriveFileItem | null;
      preUploadedResult?: DirectYouTubeUploadResult | null;
      autoSaveToDrive?: boolean;
      stayInStudio?: boolean;
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => {
    setGlobalError(null);
    const ytToken = youtubeToken || getCachedYouTubeToken();
    const activeDriveToken = driveToken || getCachedDriveToken();
    const parentProject = options.project || projects.find((p) => p.id === clip.projectId) || null;
    const safeMeta = applyCopyrightSafeMetadata(clip, parentProject?.channelName);
    const attachedEntry = projectSourceVideos[clip.projectId];
    const attachedSourceUrl = options.sourceVideoUrl || attachedEntry?.url || null;
    const effectiveDriveSourceFileId = options.driveSourceFileId || attachedEntry?.driveFileId;
    const effectiveDriveSourceFileName = options.driveSourceFileName || attachedEntry?.fileName;

    try {
      let renderedBlob: Blob | null = options.preRenderedVideo?.blob ?? null;
      let videoMimeType = options.preRenderedVideo?.mimeType || 'video/webm';
      let savedDriveFile: DriveFileItem | null = options.preSavedDriveFile ?? null;

      if (ytToken && !options.publishNow && !(Date.parse(options.scheduledFor || '') > Date.now())) {
        throw new Error('Select a future time for scheduled uploads.');
      }

      let data: {
        mode: 'youtube' | 'sandbox';
        uploadedToYouTube: boolean;
        status: 'published' | 'scheduled';
        youtubeVideoId: string;
        requestLog: string;
      };

      if (options.preUploadedResult) {
        data = options.preUploadedResult;
      } else {
        if (ytToken && !renderedBlob) {
          options.onProgress?.('Rendering 9:16 vertical Short...');
          showGlobalNotice(
            activeDriveToken
              ? `Rendering 9:16 MP4 for "${safeMeta.title}", saving to Google Drive, and uploading to YouTube...`
              : `Rendering 9:16 video for "${safeMeta.title}" and uploading directly to YouTube...`
          );
          const rendered = await renderVerticalShortVideo({
            clip: {
              ...clip,
              creatorHandle:
                clip.creatorHandle || settings.youtubeChannelTitle || settings.displayName || 'clippulse',
            },
            project: parentProject,
            uploadedVideoEl: options.uploadedVideoEl,
            sourceVideoUrl: attachedSourceUrl,
            driveSourceFileId: effectiveDriveSourceFileId,
            driveSourceFileName: effectiveDriveSourceFileName,
            hasUploadedVideo: Boolean(options.hasUploadedVideo || attachedSourceUrl),
            videoStartsAtClipStart: options.videoStartsAtClipStart,
            signal: options.signal,
            onProgress: options.onProgress,
            onProgressEvent: options.onProgressEvent,
          });
          renderedBlob = rendered.blob;
          videoMimeType = rendered.mimeType;

          if (activeDriveToken && options.autoSaveToDrive !== false) {
            const driveStep = await saveRenderedVideoToDriveAndFetch({
              clipTitle: safeMeta.title,
              clipId: clip.id,
              blob: renderedBlob,
              mimeType: videoMimeType,
              signal: options.signal,
              onProgress: options.onProgress,
              onProgressEvent: options.onProgressEvent,
            });
            if (driveStep) {
              savedDriveFile = driveStep.driveFile;
              renderedBlob = driveStep.uploadBlob;
              videoMimeType = driveStep.uploadMime;
            }
          }
        }

        data = await executeYouTubePublish({
          title: safeMeta.title,
          description: safeMeta.description,
          hashtags: safeMeta.hashtags,
          privacyStatus: options.privacyStatus,
          scheduledFor: options.publishNow ? undefined : options.scheduledFor,
          ytToken,
          renderedBlob,
          videoMimeType,
          signal: options.signal,
          phasePercentStart: savedDriveFile ? 15 : 0,
          sourceLabel: savedDriveFile?.name,
          onProgress: options.onProgress,
          onProgressEvent: options.onProgressEvent,
        });
      }

      const now = new Date().toISOString();
      const isRealYouTube = data.mode === 'youtube' && Boolean(data.uploadedToYouTube);
      let enrichedLog = data.requestLog || '{}';
      if (savedDriveFile?.id) {
        try {
          const parsedLog = JSON.parse(enrichedLog) as Record<string, unknown>;
          enrichedLog = JSON.stringify(
            {
              ...parsedLog,
              driveFileId: savedDriveFile.id,
              driveFileName: savedDriveFile.name,
              driveWebViewLink: savedDriveFile.webViewLink || null,
            },
            null,
            2
          );
        } catch {
          // keep original log
        }
      }

      const newPost: ScheduledPost = {
        id: `post_${Date.now().toString(36)}`,
        ownerId: currentOwnerId,
        projectId: clip.projectId,
        clipId: clip.id,
        title: safeMeta.title,
        description: safeMeta.description,
        hashtags: safeMeta.hashtags,
        thumbnailUrl: parentProject?.thumbnailUrl || STUDIO_ASSETS.thumbPodcast,
        privacyStatus: options.privacyStatus,
        scheduledFor: options.publishNow ? now : options.scheduledFor || now,
        status: data.status === 'published' ? 'published' : 'scheduled',
        publishMode: isRealYouTube ? 'youtube' : 'sandbox',
        youtubeVideoId: data.youtubeVideoId,
        apiRequestLog: enrichedLog,
        createdAt: now,
        updatedAt: now,
      };

      setPosts((prev) => [newPost, ...prev]);
      const updatedClip: GeneratedClip = {
        ...clip,
        title: safeMeta.title,
        description: safeMeta.description,
        hashtags: safeMeta.hashtags,
        status: newPost.status === 'published' ? 'published' : 'scheduled',
        privacyStatus: options.privacyStatus,
        scheduledFor: newPost.scheduledFor,
        youtubeShortId: newPost.youtubeVideoId,
        sandboxMode: !isRealYouTube,
      };
      setClips((prev) => prev.map((c) => (c.id === updatedClip.id ? updatedClip : c)));

      if (canWriteFirestore) {
        void Promise.all([
          saveScheduledPostToFirestore(newPost, false),
          saveClipToFirestore(updatedClip, true),
        ]).catch((err) => console.error('Background publish Firestore sync warning:', err));
      }

      if (isRealYouTube) {
        const visibilityHint = options.publishNow
          ? 'Check processing and visibility in YouTube Studio.'
          : 'Check the scheduled release in YouTube Studio.';
        showGlobalNotice(
          savedDriveFile
            ? `Saved "${savedDriveFile.name}" to Google Drive & uploaded to YouTube (ID: ${data.youtubeVideoId}). ${visibilityHint}`
            : `Uploaded "${safeMeta.title}" to YouTube (ID: ${data.youtubeVideoId}). ${visibilityHint}`,
          9000
        );
      } else {
        showGlobalNotice(
          `Saved "${safeMeta.title}" in Sandbox Preview (NOT uploaded to YouTube). Click "Connect YouTube Channel" to upload live.`,
          9000
        );
      }
      if (!options.stayInStudio) {
        setActiveSection('scheduler');
      }
      return {
        ...data,
        driveFileId: savedDriveFile?.id,
        driveFileUrl: savedDriveFile?.webViewLink,
        driveFileName: savedDriveFile?.name,
        fileSizeBytes: renderedBlob?.size ?? (savedDriveFile?.size ? Number(savedDriveFile.size) : undefined),
        mimeType: videoMimeType,
      };
    } catch (err) {
      showGlobalNotice(null);
      const msg = err instanceof Error ? err.message : 'YouTube publish request failed.';
      setGlobalError(msg);
      throw err;
    }
  };

  const handlePublishQueuedNow = async (
    post: ScheduledPost,
    options?: {
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ): Promise<{
    youtubeVideoId?: string;
    driveFileUrl?: string;
    driveFileName?: string;
    fileSizeBytes?: number;
    mimeType?: string;
  }> => {
    setGlobalError(null);
    if (post.publishMode === 'youtube' && post.youtubeVideoId) {
      throw new Error('Already uploaded. Manage this video in YouTube Studio.');
    }
    const clip = clips.find((c) => c.id === post.clipId);
    const parentProject = projects.find((p) => p.id === post.projectId) || null;
    const ytToken = youtubeToken || getCachedYouTubeToken();
    const activeDriveToken = driveToken || getCachedDriveToken();

    try {
      let renderedBlob: Blob | null = null;
      let videoMimeType = 'video/webm';
      let savedDriveFile: DriveFileItem | null = null;

      if (ytToken && clip) {
        const attachedEntry = projectSourceVideos[clip.projectId];
        const attachedSourceUrl = attachedEntry?.url || null;
        showGlobalNotice(
          activeDriveToken
            ? `Rendering 9:16 MP4 for "${post.title}", saving to Google Drive, and uploading to YouTube...`
            : `Rendering 9:16 video for "${post.title}" and uploading to YouTube...`
        );
        const rendered = await renderVerticalShortVideo({
          clip: {
            ...clip,
            creatorHandle:
              clip.creatorHandle || settings.youtubeChannelTitle || settings.displayName || 'clippulse',
          },
          project: parentProject,
          sourceVideoUrl: attachedSourceUrl,
          driveSourceFileId: attachedEntry?.driveFileId,
          driveSourceFileName: attachedEntry?.fileName,
          hasUploadedVideo: Boolean(attachedSourceUrl),
          signal: options?.signal,
          onProgress: (stage) => {
            showGlobalNotice(`${post.title}: ${stage}`);
            options?.onProgress?.(stage);
          },
          onProgressEvent: options?.onProgressEvent,
        });
        renderedBlob = rendered.blob;
        videoMimeType = rendered.mimeType;

        if (activeDriveToken) {
          const driveStep = await saveRenderedVideoToDriveAndFetch({
            clipTitle: post.title,
            clipId: clip.id,
            blob: renderedBlob,
            mimeType: videoMimeType,
            signal: options?.signal,
            onProgress: (stage) => {
              showGlobalNotice(`${post.title}: ${stage}`);
              options?.onProgress?.(stage);
            },
            onProgressEvent: options?.onProgressEvent,
          });
          if (driveStep) {
            savedDriveFile = driveStep.driveFile;
            renderedBlob = driveStep.uploadBlob;
            videoMimeType = driveStep.uploadMime;
          }
        }
      }

      const data = await executeYouTubePublish({
        title: post.title,
        description: post.description,
        hashtags: post.hashtags,
        privacyStatus: post.privacyStatus,
        ytToken,
        renderedBlob,
        videoMimeType,
        signal: options?.signal,
        phasePercentStart: savedDriveFile ? 15 : 0,
        sourceLabel: savedDriveFile?.name,
        onProgress: (stage) => {
          showGlobalNotice(`${post.title}: ${stage}`);
          options?.onProgress?.(stage);
        },
        onProgressEvent: options?.onProgressEvent,
      });

      const isRealYouTube = data.mode === 'youtube' && Boolean(data.uploadedToYouTube);
      const updatedPost: ScheduledPost = {
        ...post,
        status: 'published',
        publishMode: isRealYouTube ? 'youtube' : 'sandbox',
        youtubeVideoId: data.youtubeVideoId || post.youtubeVideoId,
        apiRequestLog: data.requestLog || post.apiRequestLog,
        updatedAt: new Date().toISOString(),
      };
      setPosts((prev) => prev.map((p) => (p.id === post.id ? updatedPost : p)));
      if (canWriteFirestore) {
        void saveScheduledPostToFirestore(updatedPost, true).catch(() => {});
      }

      if (clip) {
        const updatedClip: GeneratedClip = {
          ...clip,
          status: 'published',
          sandboxMode: !isRealYouTube,
          youtubeShortId: updatedPost.youtubeVideoId,
        };
        setClips((prev) => prev.map((c) => (c.id === clip.id ? updatedClip : c)));
        if (canWriteFirestore) {
          void saveClipToFirestore(updatedClip, true).catch(() => {});
        }
      }

      showGlobalNotice(
        isRealYouTube
          ? savedDriveFile
            ? `Saved "${savedDriveFile.name}" to Google Drive & uploaded "${post.title}" to YouTube (ID: ${updatedPost.youtubeVideoId}).`
            : `Uploaded "${post.title}" directly to YouTube (ID: ${updatedPost.youtubeVideoId}).`
          : `Simulated "${post.title}" in Sandbox Mode. Connect YouTube Channel to upload live.`,
        8000
      );
      return {
        youtubeVideoId: updatedPost.youtubeVideoId,
        driveFileUrl: savedDriveFile?.webViewLink,
        driveFileName: savedDriveFile?.name,
        fileSizeBytes: renderedBlob?.size,
        mimeType: videoMimeType,
      };
    } catch (err) {
      showGlobalNotice(null);
      const msg = err instanceof Error ? err.message : 'YouTube upload failed.';
      setGlobalError(msg);
      throw err;
    }
  };

  const handleDeletePost = async (postId: string) => {
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    if (canWriteFirestore) {
      await deleteScheduledPostFromFirestore(postId);
    }
  };

  // Explicit user confirmation modal before ANY mutating Google Drive API call
  const requestSaveExportToDrive = async (
    fileName: string,
    content: string,
    mimeType: string
  ) => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    if (!activeDriveToken) {
      showGlobalNotice('Connect Google Drive first to save exports to Google Drive.');
      setActiveSection('drive');
      return;
    }
    setConfirmDialog({
      title: 'Save file to Google Drive?',
      description: `This will create "${fileName}" in your Google Drive account.`,
      confirmLabel: 'Save to Drive',
      onConfirm: async () => {
        await uploadDriveFileDirect(activeDriveToken, fileName, content, mimeType);
        setDriveRefreshNonce((n) => n + 1);
        showGlobalNotice(`Saved "${fileName}" to Google Drive.`, 4000);
      },
    });
  };

  const requestSaveVideoToDrive = async (
    fileName: string,
    blob: Blob,
    mimeType = 'video/mp4',
    afterSave?: (savedFile: DriveFileItem) => Promise<void>,
    options?: {
      signal?: AbortSignal;
      onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void;
    }
  ): Promise<DriveFileItem | null> => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    if (!activeDriveToken) {
      showGlobalNotice('Click "Connect Drive" first so ClipPulse can save .mp4 videos to your Google Drive.');
      return null;
    }
    const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
    return new Promise<DriveFileItem | null>((resolve, reject) => {
      setConfirmDialog({
        title: afterSave
          ? 'Save MP4 to Google Drive & Upload to YouTube?'
          : 'Save MP4 Video to Google Drive?',
        description: afterSave
          ? `This will save "${fileName}" (${sizeMb} MB) to your Google Drive, then upload the same rendered file to your connected YouTube channel.`
          : `This will upload "${fileName}" (${sizeMb} MB) directly to your Google Drive account.`,
        confirmLabel: afterSave ? 'Save to Drive & Upload' : 'Save MP4 to Drive',
        onCancel: () => {
          resolve(null);
        },
        onConfirm: async () => {
          try {
            const savedFile = await uploadDriveBinaryFileDirect(
              activeDriveToken,
              fileName,
              blob,
              mimeType,
              {
                signal: options?.signal,
                onProgress: options?.onProgress,
              }
            );
            setDriveRefreshNonce((n) => n + 1);
            showGlobalNotice(
              `Saved "${savedFile.name || fileName}" to Google Drive.`,
              afterSave ? undefined : 5000
            );
            if (afterSave) {
              await afterSave(savedFile);
            }
            resolve(savedFile);
          } catch (err) {
            reject(err);
            throw err;
          }
        },
      });
    });
  };

  const handleLoadDriveVideoToStudio = async (
    file: DriveFileItem,
    navigateToStudio = true,
    targetClip?: GeneratedClip
  ): Promise<void> => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    if (!activeDriveToken) {
      setGlobalError('Connect Google Drive first to load videos from Drive.');
      return;
    }
    setGlobalError(null);
    showGlobalNotice(`Downloading "${file.name}" from Google Drive...`);
    try {
      const targetProjectId = targetClip?.projectId || selectedProjectId || projects[0]?.id;
      if (!targetProjectId) throw new Error('Create a project before attaching video.');
      const blob = await downloadDriveFileBlobDirect(activeDriveToken, file.id);
      handleAttachProjectSourceVideo(targetProjectId, URL.createObjectURL(blob), file.name, file.id);
      if (navigateToStudio) {
        setSelectedProjectId(targetProjectId);
        if (targetClip) setSelectedClipId(targetClip.id);
        setActiveSection('studio');
      }
      showGlobalNotice(`Loaded "${file.name}" from Google Drive into 9:16 Shorts Studio.`, 5000);
    } catch (err) {
      showGlobalNotice(null);
      const msg = err instanceof Error ? err.message : 'Failed to load video from Google Drive.';
      if (/session expired|HTTP 401/i.test(msg)) {
        clearDriveToken();
        setDriveToken(null);
      }
      setGlobalError(msg);
      throw err;
    }
  };

  const handleUploadDriveFileToYouTube = async (
    file: DriveFileItem,
    options?: {
      clip?: GeneratedClip;
      privacyStatus?: PrivacyStatus;
      scheduledFor?: string;
      stayInStudio?: boolean;
      signal?: AbortSignal;
      onProgress?: (stage: string) => void;
      onProgressEvent?: (ev: RenderProgressEvent) => void;
    }
  ) => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    const ytToken = youtubeToken || getCachedYouTubeToken();
    if (!ytToken) {
      throw new Error('Connect your YouTube channel first to upload Drive videos to YouTube.');
    }
    const targetClip = options?.clip || clips.find((c) => c.id === selectedClipId) || clips[0];
    if (!targetClip) {
      throw new Error('Select or generate a clip first so YouTube has title and Shorts metadata.');
    }
    const privacy = options?.privacyStatus || settings.defaultPrivacy || 'public';
    const parentProject = projects.find((p) => p.id === targetClip.projectId) || null;
    const safeMeta = applyCopyrightSafeMetadata(targetClip, parentProject?.channelName);
    const resolvedMime =
      file.mimeType && file.mimeType.startsWith('video/')
        ? file.mimeType
        : file.name.toLowerCase().endsWith('.webm')
          ? 'video/webm'
          : 'video/mp4';

    try {
      const relayResult = await transferDriveFileToYouTubeViaServer({
        youtubeAccessToken: ytToken,
        driveAccessToken: activeDriveToken,
        driveFileId: file.id,
        title: safeMeta.title,
        description: safeMeta.description,
        tags: safeMeta.hashtags,
        privacyStatus: privacy,
        scheduledFor: options?.scheduledFor,
        mimeType: resolvedMime,
        fileSizeBytes: Number(file.size || 0) || undefined,
        fileName: file.name,
        signal: options?.signal,
        phasePercentStart: 0,
        onProgress: options?.onProgress,
        onProgressEvent: options?.onProgressEvent,
      });

      return await handleScheduleOrPublishClip(targetClip, {
        privacyStatus: privacy,
        scheduledFor: options?.scheduledFor,
        publishNow: !options?.scheduledFor,
        preSavedDriveFile: file,
        preUploadedResult: relayResult,
        stayInStudio: options?.stayInStudio ?? true,
        signal: options?.signal,
        onProgress: options?.onProgress,
        onProgressEvent: options?.onProgressEvent,
      });
    } catch (relayErr) {
      if (!(relayErr instanceof ServerRelayNotFoundError)) {
        const msg = relayErr instanceof Error ? relayErr.message : '';
        if (/session expired|HTTP 401/i.test(msg)) {
          if (/drive/i.test(msg)) {
            clearDriveToken();
            setDriveToken(null);
          } else {
            clearYouTubeToken();
            setYoutubeToken(null);
          }
        }
        throw relayErr;
      }
    }

    if (!activeDriveToken) {
      throw new Error('Connect Google Drive first to fetch the MP4 from Drive.');
    }

    options?.onProgress?.(`Fetching "${file.name}" from Google Drive...`);
    options?.onProgressEvent?.({
      phase: 'uploading',
      phasePercent: 2,
      stageLabel: `Fetching "${file.name}" from Google Drive…`,
      detailText: 'Downloading binary MP4 directly from your Google Drive.',
    });
    const driveBlob = await downloadDriveFileBlobDirect(activeDriveToken, file.id, {
      signal: options?.signal,
      onProgress: ({ percent, loadedBytes, totalBytes }) => {
        const mappedPct = Math.max(3, Math.min(20, Math.round((percent / 100) * 20)));
        options?.onProgressEvent?.({
          phase: 'uploading',
          phasePercent: mappedPct,
          stageLabel: `Fetching "${file.name}" from Drive (${percent}%)`,
          detailText: 'Streaming Drive MP4 directly before YouTube upload.',
          bytesUploaded: loadedBytes,
          bytesTotal: totalBytes,
        });
      },
    });

    return handleScheduleOrPublishClip(targetClip, {
      privacyStatus: privacy,
      scheduledFor: options?.scheduledFor,
      publishNow: !options?.scheduledFor,
      preRenderedVideo: { blob: driveBlob, mimeType: resolvedMime },
      preSavedDriveFile: file,
      stayInStudio: options?.stayInStudio ?? true,
      signal: options?.signal,
      onProgress: options?.onProgress,
      onProgressEvent: options?.onProgressEvent,
    });
  };

  const requestDeleteFromDrive = async (file: DriveFileItem) => {
    const activeDriveToken = driveToken || getCachedDriveToken();
    if (!activeDriveToken) return;
    setConfirmDialog({
      title: 'Delete file from Google Drive?',
      description: `Permanently delete "${file.name}" from Google Drive? This action cannot be undone.`,
      confirmLabel: 'Delete File',
      destructive: true,
      onConfirm: async () => {
        await deleteDriveFileDirect(activeDriveToken, file.id);
        setDriveRefreshNonce((n) => n + 1);
        showGlobalNotice(`Deleted "${file.name}" from Google Drive.`, 4000);
      },
    });
  };

  const handleSaveSettings = async (updated: UserProfileSettings) => {
    const cleanWebhook = (updated.n8nWebhookUrl || '').trim();
    saveN8nWebhookUrl(cleanWebhook);
    const nextSettings: UserProfileSettings = {
      ...updated,
      n8nWebhookUrl: cleanWebhook,
    };
    setSettings(nextSettings);
    if (canWriteFirestore && firebaseUser) {
      await saveUserProfile(firebaseUser.uid, nextSettings, profileExistsInFirestore);
      setProfileExistsInFirestore(true);
    }
  };

  const handleDisconnectYouTube = async () => {
    clearYouTubeToken();
    setYoutubeToken(null);
    const updated: UserProfileSettings = {
      ...settings,
      youtubeConnected: false,
      youtubeChannelTitle: '',
      youtubeChannelId: '',
    };
    await handleSaveSettings(updated);
  };

  // Auth / Onboarding Gate
  if (!authReady) {
    return (
      <div className="min-h-screen bg-zinc-950 text-zinc-300 flex items-center justify-center text-sm">
        Loading ClipPulse AI...
      </div>
    );
  }

  if (!firebaseUser && !isTestMode) {
    return (
      <AuthOnboarding
        onGoogleSignIn={handleGoogleSignIn}
        onEmailAuth={handleEmailAuth}
        onContinueTestMode={handleContinueTestMode}
        authError={authError}
        isAuthenticating={isAuthenticating}
      />
    );
  }

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'studio', label: '9:16 Shorts Studio', icon: <Scissors className="w-4 h-4" /> },
    { id: 'creative-lab', label: 'AI Creative Lab', icon: <Sparkles className="w-4 h-4" /> },
    { id: 'scheduler', label: 'Schedule & Auto-Post', icon: <CalendarClock className="w-4 h-4" /> },
    { id: 'drive', label: 'Google Drive', icon: <FolderOpen className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings & Rules', icon: <Settings className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/65 z-40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        aria-label="Primary studio navigation"
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-64 bg-zinc-950 border-r border-zinc-800/90 flex flex-col justify-between transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="p-5 space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-violet-600 flex items-center justify-center shrink-0">
                <Film className="w-4 h-4 text-white" />
              </div>
              <span className="text-base font-bold tracking-tight text-white whitespace-nowrap">
                ClipPulse AI
              </span>
            </div>
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden p-1.5 text-zinc-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveSection(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full px-3 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-zinc-900 text-white border border-zinc-800'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/50 border border-transparent'
                  }`}
                >
                  <span className={active ? 'text-violet-400' : 'text-zinc-500'}>{item.icon}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Account Footer */}
        <div className="p-4 border-t border-zinc-800/90 space-y-3">
          <div className="flex items-center gap-3">
            <img
              src={settings.photoUrl || STUDIO_ASSETS.creatorAvatar}
              alt={settings.displayName}
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.src = STUDIO_ASSETS.creatorAvatar;
              }}
              className="w-9 h-9 rounded-full object-cover border border-zinc-800 shrink-0"
            />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">{settings.displayName}</p>
              <p className="text-[11px] text-zinc-400 truncate">
                {firebaseUser ? 'Cloud Sync Active' : 'Test Mode Workspace'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="w-full h-9 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-300 inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{firebaseUser ? 'Sign Out' : 'Exit Test Mode'}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Contextual Top Bar */}
        <header className="sticky top-0 z-30 h-16 px-4 sm:px-6 lg:px-8 bg-zinc-950/90 backdrop-blur border-b border-zinc-800/80 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-zinc-500 hidden sm:inline whitespace-nowrap">ClipPulse AI</span>
              <span className="text-zinc-700 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-white truncate">{SECTION_LABELS[activeSection]}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {activeSection !== 'dashboard' && (
              <button
                type="button"
                onClick={() => setActiveSection('dashboard')}
                className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Video</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Workspace Canvas */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto space-y-5">
          {globalError && (
            <div
              role="alert"
              className="px-4 py-3 rounded-xl bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <span className="leading-relaxed">{globalError}</span>
                {/YouTube Data API v3/i.test(globalError) && (
                  <a
                    href={YOUTUBE_API_ENABLE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-7 px-3 rounded-lg bg-red-800/80 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <span>Enable on {OAUTH_GCP_PROJECT_ID}</span>
                  </a>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setGlobalError(null)}
                className="text-red-300 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {fallbackBanner && (
            <div
              role="status"
              data-testid="fallback-clips-banner"
              className="px-4 py-3 rounded-xl bg-amber-950/40 border border-amber-700/60 text-xs text-amber-200 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{fallbackBanner}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss starter clips notice"
                onClick={() => setFallbackBanner(null)}
                className="text-amber-300 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {globalNotice && (
            <div
              role="status"
              className="px-4 py-3 rounded-xl bg-emerald-950/40 border border-emerald-800/60 text-xs text-emerald-200 flex items-center justify-between gap-3"
            >
              <span>{globalNotice}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setGlobalNotice(null)}
                className="text-emerald-300 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeSection === 'dashboard' && (
            <DashboardView
              projects={projects}
              clips={clips}
              posts={posts}
              autoGenerateOnPaste={settings.autoGenerateOnPaste}
              isProcessing={isProcessing}
              pipelineSteps={pipelineSteps}
              pipelineError={pipelineError}
              batchQueue={batchQueue}
              isBatchRunning={isBatchRunning}
              onGenerateFromUrl={handleGenerateFromUrl}
              onRunBatchUrls={handleRunBatchUrls}
              onRetryBatchItem={handleRetryBatchItem}
              onClearCompletedBatch={handleClearCompletedBatch}
              onTrySampleVideo={handleTrySampleVideo}
              onOpenProjectInStudio={(projectId) => {
                setSelectedProjectId(projectId);
                const first = clips.find((c) => c.projectId === projectId);
                if (first) setSelectedClipId(first.id);
                setActiveSection('studio');
              }}
              onDismissError={() => setPipelineError(null)}
            />
          )}

          {activeSection === 'studio' && (
            <ShortsStudioView
              projects={projects}
              clips={clips}
              selectedProjectId={selectedProjectId}
              selectedClipId={selectedClipId}
              brandVoicePrompt={settings.brandVoicePrompt}
              n8nWebhookUrl={settings.n8nWebhookUrl}
              hasYouTubeToken={Boolean(youtubeToken)}
              driveAccessToken={driveToken}
              driveRefreshNonce={driveRefreshNonce}
              projectSourceVideos={projectSourceVideos}
              onAttachProjectSourceVideo={handleAttachProjectSourceVideo}
              colabStatus={colabStatus}
              preferColabGpu={preferColabGpu}
              onOpenColabSettings={() => setActiveSection('settings')}
              connectedChannelTitle={settings.youtubeChannelTitle}
              onConnectYouTube={() => handleGoogleSignIn('youtube')}
              onConnectDrive={() => handleGoogleSignIn('drive')}
              onSelectProject={(projectId) => {
                setSelectedProjectId(projectId);
                const first = clips.find((c) => c.projectId === projectId);
                if (first) setSelectedClipId(first.id);
              }}
              onSelectClip={setSelectedClipId}
              onUpdateClip={handleUpdateClip}
              onApplyStyleToAll={handleApplyStyleToProjectClips}
              onQueueAllProjectClips={handleQueueAllProjectClips}
              onBatchUploadAllClips={handleBatchUploadAllProjectClips}
              onScheduleClip={handleScheduleOrPublishClip}
              onSaveExportToDrive={requestSaveExportToDrive}
              onSaveVideoToDrive={requestSaveVideoToDrive}
              onLoadDriveVideoToStudio={(file) => handleLoadDriveVideoToStudio(file, false)}
              onUploadDriveFileToYouTube={handleUploadDriveFileToYouTube}
            />
          )}

          {activeSection === 'creative-lab' && (
            <CreativeLabView projects={projects} onSaveTextToDrive={requestSaveExportToDrive} />
          )}

          {activeSection === 'scheduler' && (
            <SchedulerView
              posts={posts}
              clips={clips}
              projects={projects}
              activeClipId={selectedClipId}
              onSelectClip={setSelectedClipId}
              hasYouTubeToken={Boolean(youtubeToken)}
              driveAccessToken={driveToken}
              driveRefreshNonce={driveRefreshNonce}
              projectSourceVideos={projectSourceVideos}
              onAttachProjectSourceVideo={handleAttachProjectSourceVideo}
              connectedChannelTitle={settings.youtubeChannelTitle}
              onConnectYouTube={() => handleGoogleSignIn('youtube')}
              onConnectDrive={() => handleGoogleSignIn('drive')}
              onPublishOrSchedule={handleScheduleOrPublishClip}
              onPublishQueuedNow={handlePublishQueuedNow}
              onDeletePost={handleDeletePost}
            />
          )}

          {activeSection === 'drive' && (
            <DriveAssetsView
              driveAccessToken={driveToken}
              hasYouTubeToken={Boolean(youtubeToken)}
              n8nWebhookUrl={settings.n8nWebhookUrl}
              clips={clips}
              projects={projects}
              activeClipId={selectedClipId}
              onSelectClip={setSelectedClipId}
              projectSourceVideos={projectSourceVideos}
              onAttachProjectSourceVideo={handleAttachProjectSourceVideo}
              onConnectDrive={() => handleGoogleSignIn('drive')}
              onConnectYouTube={() => handleGoogleSignIn('youtube')}
              onRequestSaveToDrive={requestSaveExportToDrive}
              onRequestSaveVideoToDrive={requestSaveVideoToDrive}
              onPublishClipThroughDrive={handleScheduleOrPublishClip}
              onBatchUploadAllClips={handleBatchUploadAllProjectClips}
              onLoadVideoToStudio={(file, clip) => handleLoadDriveVideoToStudio(file, true, clip)}
              onUploadDriveVideoToYouTube={(file, clip, privacy, opts) =>
                handleUploadDriveFileToYouTube(file, {
                  clip,
                  privacyStatus: privacy,
                  stayInStudio: false,
                  signal: opts?.signal,
                  onProgress: opts?.onProgress,
                  onProgressEvent: opts?.onProgressEvent,
                })
              }
              onRequestDeleteFromDrive={requestDeleteFromDrive}
              driveRefreshNonce={driveRefreshNonce}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              settings={settings}
              apiHealth={apiHealth}
              driveAccessToken={driveToken}
              onConnectDrive={() => handleGoogleSignIn('drive')}
              onSaveExportToDrive={requestSaveExportToDrive}
              onColabBridgeChanged={(nextStatus, nextPrefer) => {
                setColabStatus(nextStatus);
                setPreferColabGpuState(nextPrefer);
              }}
              onSaveSettings={handleSaveSettings}
              onConnectYouTube={() => handleGoogleSignIn('youtube')}
              onDisconnectYouTube={handleDisconnectYouTube}
              onRefreshHealth={fetchApiHealth}
            />
          )}
        </main>
      </div>

      {/* Explicit Confirmation Modal for Google Drive Mutations */}
      {confirmDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-zinc-900 border border-zinc-800 rounded-xl p-6 space-y-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertTriangle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  confirmDialog.destructive ? 'text-red-400' : 'text-violet-400'
                }`}
              />
              <div className="space-y-1.5">
                <h2 id="confirm-modal-title" className="text-base font-bold text-white">
                  {confirmDialog.title}
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed">{confirmDialog.description}</p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={isConfirmRunning}
                onClick={() => {
                  confirmDialog.onCancel?.();
                  setConfirmDialog(null);
                }}
                className="h-9 px-4 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isConfirmRunning}
                onClick={async () => {
                  setIsConfirmRunning(true);
                  try {
                    await confirmDialog.onConfirm();
                    setConfirmDialog(null);
                  } catch (err) {
                    const msg =
                      err instanceof Error ? err.message : 'Google Drive action failed.';
                    if (/session expired|HTTP 401/i.test(msg)) {
                      clearDriveToken();
                      setDriveToken(null);
                    }
                    setGlobalError(msg);
                    setConfirmDialog(null);
                  } finally {
                    setIsConfirmRunning(false);
                  }
                }}
                className={`h-9 px-4 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                  confirmDialog.destructive
                    ? 'bg-red-600 hover:bg-red-500'
                    : 'bg-violet-600 hover:bg-violet-500'
                }`}
              >
                {isConfirmRunning ? 'Working...' : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
