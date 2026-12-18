export type DurationRange = '15-30s' | '30-45s' | '45-60s';
export type NicheTone = 'High-Energy' | 'Educational' | 'Storytelling' | 'Comedy' | 'Podcast';
export type PublishMode = 'review_queue' | 'auto_publish';
export type ProjectStatus = 'analyzing' | 'clips_ready' | 'scheduled' | 'published' | 'failed';
export type ClipStatus = 'draft' | 'ready' | 'scheduled' | 'published';
export type PrivacyStatus = 'public' | 'unlisted' | 'private';
export type CaptionStylePreset = 'bold-yellow' | 'neon-cyan' | 'minimal-white' | 'viral-karaoke';
export type CropFramingMode = 'smart-blur' | 'center-fill' | 'split-commentary';
export type CopyrightAudioMode = 'safe-muted' | 'tempo-shift' | 'original-commentary';
export type VideoFormationTemplate =
  | 'original-commentary'
  | 'cinema-letterbox'
  | 'dynamic-multicut'
  | 'split-reaction';
export type ColorGradePreset = 'cinema-crisp' | 'warm-creator' | 'high-contrast' | 'clean-natural';
export type CutTransitionType = 'hard' | 'whip-zoom' | 'flash';
export type BackgroundMusicTrackId =
  | 'none'
  | 'neon-pulse'
  | 'momentum-beat'
  | 'sunny-funk'
  | 'viral-spark';

export interface BackgroundMusicTrack {
  id: BackgroundMusicTrackId;
  title: string;
  bpm: number;
  genre: string;
  mood: string;
  description: string;
  accentHex: string;
}

export interface ClipCutSegment {
  id: string;
  label: string;
  start: number; // relative seconds from clip start (0..duration)
  end: number;
  zoom: number; // 1.0..1.35 per-cut dynamic punch-in
  transition: CutTransitionType;
  enabled: boolean;
}

export type NavSection =
  | 'dashboard'
  | 'studio'
  | 'creative-lab'
  | 'scheduler'
  | 'drive'
  | 'settings';

export interface CaptionWord {
  word: string;
  start: number;
  end: number;
}

export interface CaptionSegment {
  id: string;
  start: number; // seconds relative to clip start (0..duration)
  end: number;
  text: string;
  highlightWord?: string;
}

export interface EditingCue {
  time: number; // seconds relative to clip start
  type: 'zoom' | 'sfx' | 'broll' | 'transition';
  label: string;
  detail: string;
}

export interface ViralityBreakdown {
  hookStrength: number;
  pacingEnergy: number;
  emotionalPeak: number;
  replayValue: number;
}

export interface CropSpotlightKeyframe {
  time: number; // relative seconds from clip start (0..duration)
  focalX: number; // 0..100 horizontal percentage of active speaker/subject
  focalY?: number; // 15..75 vertical percentage of subject head/upper body
  zoom?: number; // 1.0..1.45 dynamic crop scale for this beat
  speakerLabel: string; // e.g., "Left Speaker · Raju"
  reason?: string;
}

export interface GeneratedClip {
  id: string;
  ownerId: string;
  projectId: string;
  title: string;
  description: string;
  hashtags: string[];
  startTime: number;
  endTime: number;
  startFormatted: string;
  endFormatted: string;
  viralityScore: number;
  hookStrength: number;
  pacingEnergy: number;
  emotionalPeak: number;
  replayValue: number;
  aiReasoning: string;
  hookOverlay: string;
  captionStyle: CaptionStylePreset;
  captionFontSize: number;
  captionYPosition: number;
  captions: CaptionSegment[];
  editingCues: EditingCue[];
  // 9:16 Smart Framing, AI Speaker Spotlight, Multi-Cut Editing & YouTube Monetization settings
  cropMode?: CropFramingMode;
  cropFocalX?: number; // 0..100 (50 = center)
  cropFocalY?: number; // 15..75 (42 = head/upper torso framing)
  cropZoom?: number; // 1.0..1.8
  cropKeyframes?: CropSpotlightKeyframe[];
  aiSpotlightTracking?: boolean;
  aiSpotlightSummary?: string;
  topEdgeTrimPercent?: number; // 0..25% strips burned-in YouTube titles/channel bars
  stripSourceTitles?: boolean;
  formationTemplate?: VideoFormationTemplate;
  colorGrade?: ColorGradePreset;
  cuts?: ClipCutSegment[];
  outroCta?: string;
  copyrightSafe?: boolean;
  copyrightAudioMode?: CopyrightAudioMode;
  copyrightAttribution?: boolean;
  creatorHandle?: string;
  backgroundMusicTrackId?: BackgroundMusicTrackId;
  backgroundMusicVolume?: number; // 0..100
  autoDuckingEnabled?: boolean;
  duckingDepthPercent?: number; // 40..90 (default 75 -> lowers music to 25% under speech)
  status: ClipStatus;
  privacyStatus: PrivacyStatus;
  scheduledFor?: string;
  youtubeShortId?: string;
  sandboxMode: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VideoProject {
  id: string;
  ownerId: string;
  youtubeUrl: string;
  youtubeVideoId: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  durationSeconds: number;
  targetClipCount: number;
  targetDurationRange: DurationRange;
  nicheTone: NicheTone;
  publishMode: PublishMode;
  status: ProjectStatus;
  clipsCount: number;
  avgViralityScore: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledPost {
  id: string;
  ownerId: string;
  projectId: string;
  clipId: string;
  title: string;
  description: string;
  hashtags: string[];
  thumbnailUrl: string;
  privacyStatus: PrivacyStatus;
  scheduledFor: string;
  status: 'scheduled' | 'publishing' | 'published' | 'failed';
  publishMode: 'youtube' | 'sandbox';
  youtubeVideoId?: string;
  apiRequestLog: string;
  createdAt: string;
  updatedAt: string;
}

export interface UserProfileSettings {
  ownerId: string;
  displayName: string;
  email: string;
  photoUrl: string;
  youtubeChannelTitle: string;
  youtubeChannelId: string;
  youtubeConnected: boolean;
  testMode: boolean;
  autoGenerateOnPaste: boolean;
  defaultPrivacy: PrivacyStatus;
  preferredPostingTime: string;
  defaultCaptionPreset: CaptionStylePreset;
  brandVoicePrompt: string;
  n8nWebhookUrl?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
}

export interface ApiHealthStatus {
  status: 'ok';
  geminiConfigured: boolean;
  youtubeOAuthConfigured: boolean;
  youtubeDirectOAuthReady?: boolean;
  colabMcpReady?: boolean;
  colabWorkersOnline?: number;
  models: {
    clipDiscovery: string;
    videoAndImageAnalysis: string;
    audioTranscription: string;
    liveTranscription: string;
    fastRewrite: string;
    imageGeneration: string;
    videoGeneration: string;
    deepThinking: string;
  };
  timestamp: string;
}

export interface PipelineProgressStep {
  id: string;
  label: string;
  status: 'pending' | 'active' | 'done' | 'error';
}

export interface BatchQueueItem {
  id: string;
  url: string;
  videoId: string;
  status: 'queued' | 'fetching' | 'analyzing' | 'completed' | 'failed';
  title?: string;
  channelName?: string;
  thumbnailUrl?: string;
  targetClipCount: number;
  clipsGenerated: number;
  projectId?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}
