import type {
  BackgroundMusicTrackId,
  ClipCutSegment,
  ColorGradePreset,
  CopyrightAudioMode,
  CropFramingMode,
  CropSpotlightKeyframe,
  GeneratedClip,
  PrivacyStatus,
  ScheduledPost,
  VideoProject,
  ViralityBreakdown,
} from '../types/studio';

export interface ParsedYouTubeUrl {
  valid: boolean;
  videoId: string | null;
  canonicalUrl: string | null;
  error?: string;
}

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

/**
 * Validates and normalizes YouTube URLs supporting:
 * - youtube.com/watch?v=VIDEO_ID
 * - youtu.be/VIDEO_ID
 * - youtube.com/live/VIDEO_ID
 * - youtube.com/shorts/VIDEO_ID
 * - m.youtube.com/watch?v=VIDEO_ID
 */
export function parseYouTubeUrl(rawInput: string): ParsedYouTubeUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: 'Please paste a YouTube video URL to continue.',
    };
  }

  let parsed: URL;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withProtocol);
  } catch {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: 'That does not look like a valid URL. Use a youtube.com/watch?v=, youtu.be/, or youtube.com/live/ link.',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: 'Only http:// and https:// YouTube links are supported.',
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  let videoId: string | null = null;

  if (host === 'youtu.be') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    videoId = segments[0] ?? null;
  } else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v');
    } else if (
      parsed.pathname.startsWith('/live/') ||
      parsed.pathname.startsWith('/shorts/') ||
      parsed.pathname.startsWith('/embed/')
    ) {
      const segments = parsed.pathname.split('/').filter(Boolean);
      videoId = segments[1] ?? null;
    }
  } else {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: 'Unsupported host. Please enter a YouTube URL (youtube.com/watch?v=, youtu.be/, or youtube.com/live/).',
    };
  }

  if (!videoId || !YOUTUBE_ID_REGEX.test(videoId)) {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: 'Could not extract an 11-character YouTube video ID from that link.',
    };
  }

  return {
    valid: true,
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export interface BatchParsedUrlItem {
  raw: string;
  videoId: string;
  canonicalUrl: string;
}

export interface BatchParseResult {
  validItems: BatchParsedUrlItem[];
  invalidEntries: Array<{ raw: string; error: string }>;
  duplicateCount: number;
}

/**
 * Parses multi-line, comma-separated, or whitespace-separated YouTube URLs for batch processing.
 * Deduplicates by canonical YouTube videoId.
 */
export function parseBatchYouTubeUrls(rawInput: string): BatchParseResult {
  const tokens = rawInput
    .split(/[\r\n,;\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const seenIds = new Set<string>();
  const validItems: BatchParsedUrlItem[] = [];
  const invalidEntries: Array<{ raw: string; error: string }> = [];
  let duplicateCount = 0;

  for (const token of tokens) {
    const parsed = parseYouTubeUrl(token);
    if (parsed.valid && parsed.videoId && parsed.canonicalUrl) {
      if (seenIds.has(parsed.videoId)) {
        duplicateCount += 1;
      } else {
        seenIds.add(parsed.videoId);
        validItems.push({
          raw: token,
          videoId: parsed.videoId,
          canonicalUrl: parsed.canonicalUrl,
        });
      }
    } else {
      invalidEntries.push({
        raw: token,
        error: parsed.error || 'Invalid YouTube URL',
      });
    }
  }

  return { validItems, invalidEntries, duplicateCount };
}

export interface CropDrawRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Computes destination draw rectangle for 9:16 vertical framing without distorting aspect ratio.
 * - smart-blur: fits the full 16:9 frame cleanly across the canvas width (zero clipped action)
 * - center-fill: fills 9:16 canvas with subject-tracked focal pan (focalX, focalY 0..100) + zoom
 * - split-commentary: places the full frame cleanly in the upper 56% viewport so captions own the lower stage
 */
export function computeCropRect(params: {
  sourceWidth: number;
  sourceHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  mode: CropFramingMode;
  focalX?: number;
  focalY?: number;
  zoom?: number;
}): CropDrawRect {
  const sw = Math.max(1, params.sourceWidth);
  const sh = Math.max(1, params.sourceHeight);
  const cw = Math.max(1, params.canvasWidth);
  const ch = Math.max(1, params.canvasHeight);
  const focalRatio = Math.max(0, Math.min(1, (params.focalX ?? 50) / 100));
  const focalYRatio = Math.max(0, Math.min(1, (params.focalY ?? 50) / 100));
  const zoom = Math.max(1, Math.min(2, params.zoom ?? 1));

  const cleanZero = (n: number) => (Object.is(n, -0) ? 0 : n);

  if (params.mode === 'smart-blur') {
    const fitScale = Math.min(cw / sw, (ch * 0.56) / sh) * zoom;
    const dw = sw * fitScale;
    const dh = sh * fitScale;
    const dx = cleanZero((cw - dw) * focalRatio);
    const dy = cleanZero((ch - dh) * 0.44);
    return { dx, dy, dw, dh };
  }

  if (params.mode === 'split-commentary') {
    const stageH = ch * 0.52;
    const fitScale = Math.max(cw / sw, stageH / sh) * zoom;
    const dw = sw * fitScale;
    const dh = sh * fitScale;
    const dx = cleanZero((cw - dw) * focalRatio);
    const dy = cleanZero((stageH - dh) * focalYRatio + ch * 0.08);
    return { dx, dy, dw, dh };
  }

  // center-fill
  const coverScale = Math.max(cw / sw, ch / sh) * zoom;
  const dw = sw * coverScale;
  const dh = sh * coverScale;
  const dx = cleanZero((cw - dw) * focalRatio);
  const dy = cleanZero((ch - dh) * focalYRatio);
  return { dx, dy, dw, dh };
}

export interface InterpolatedSpotlight {
  focalX: number;
  focalY: number;
  zoom: number;
  speakerLabel: string;
  reason: string;
  activeIndex: number;
}

/**
 * Smoothly tracks active speakers across timeline keyframes.
 * Holds solidly on the current talking character, then performs a smooth 0.45s
 * eased pan whenever dialogue or action shifts to another speaker/subject.
 */
export function getInterpolatedSpotlightAtTime(
  keyframes: CropSpotlightKeyframe[] | undefined | null,
  elapsedSec: number,
  fallbackFocalX = 50,
  fallbackFocalY = 42,
  fallbackZoom = 1.0
): InterpolatedSpotlight {
  const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

  const safeFallbackX = clamp(fallbackFocalX, 0, 100);
  const safeFallbackY = clamp(fallbackFocalY, 10, 90);
  const safeFallbackZoom = clamp(fallbackZoom, 1.0, 1.8);

  if (!Array.isArray(keyframes) || keyframes.length === 0) {
    return {
      focalX: safeFallbackX,
      focalY: safeFallbackY,
      zoom: safeFallbackZoom,
      speakerLabel: 'Center Focus',
      reason: '',
      activeIndex: -1,
    };
  }

  const sorted = [...keyframes]
    .filter((k) => Number.isFinite(Number(k.time)) && Number.isFinite(Number(k.focalX)))
    .sort((a, b) => a.time - b.time);

  if (sorted.length === 0) {
    return {
      focalX: safeFallbackX,
      focalY: safeFallbackY,
      zoom: safeFallbackZoom,
      speakerLabel: 'Center Focus',
      reason: '',
      activeIndex: -1,
    };
  }

  const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  let activeIndex = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].time <= t) {
      activeIndex = i;
    } else {
      break;
    }
  }

  const curr = sorted[activeIndex];
  const currX = clamp(curr.focalX, 5, 95);
  const currY = clamp(curr.focalY ?? safeFallbackY, 15, 75);
  const currZoom = clamp(curr.zoom ?? safeFallbackZoom, 1.0, 1.45);

  if (activeIndex === 0) {
    return {
      focalX: Number(currX.toFixed(2)),
      focalY: Number(currY.toFixed(2)),
      zoom: Number(currZoom.toFixed(3)),
      speakerLabel: curr.speakerLabel || 'Active Speaker',
      reason: curr.reason || '',
      activeIndex: 0,
    };
  }

  const prev = sorted[activeIndex - 1];
  const prevX = clamp(prev.focalX, 5, 95);
  const prevY = clamp(prev.focalY ?? safeFallbackY, 15, 75);
  const prevZoom = clamp(prev.zoom ?? safeFallbackZoom, 1.0, 1.45);

  const transitionDur = 0.45;
  const delta = Math.max(0, t - curr.time);
  const u = Math.min(1, delta / transitionDur);
  const eased = u * u * (3 - 2 * u);

  return {
    focalX: Number((prevX + (currX - prevX) * eased).toFixed(2)),
    focalY: Number((prevY + (currY - prevY) * eased).toFixed(2)),
    zoom: Number((prevZoom + (currZoom - prevZoom) * eased).toFixed(3)),
    speakerLabel: curr.speakerLabel || 'Active Speaker',
    reason: curr.reason || '',
    activeIndex,
  };
}

/**
 * Ensures copyright-safe fair-use attribution & transformative commentary framing in metadata.
 */
export function applyCopyrightSafeMetadata(
  clip: Pick<GeneratedClip, 'title' | 'description' | 'hashtags' | 'copyrightSafe' | 'copyrightAttribution'>,
  sourceChannelName?: string
): { title: string; description: string; hashtags: string[] } {
  const baseTitle = String(clip.title || 'Untitled Short').trim();
  const title = baseTitle.toLowerCase().includes('#shorts')
    ? baseTitle
    : `${baseTitle.slice(0, 90)} #Shorts`.trim();

  let description = String(clip.description || '').trim();
  const shouldCredit = clip.copyrightSafe !== false && clip.copyrightAttribution !== false;
  if (shouldCredit) {
    const channelLabel = (sourceChannelName || 'Original Creator').trim();
    const creditLine = `Transformative commentary & highlight breakdown. Credit: ${channelLabel}.`;
    if (!description.toLowerCase().includes('credit:')) {
      description = description ? `${description}\n\n${creditLine}` : creditLine;
    }
  }

  const baseTags = Array.isArray(clip.hashtags) ? clip.hashtags : ['#Shorts'];
  const normalizedTags = baseTags
    .map((h) => String(h || '').trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`));
  if (!normalizedTags.some((t) => t.toLowerCase() === '#shorts')) {
    normalizedTags.unshift('#Shorts');
  }

  return { title, description, hashtags: normalizedTags.slice(0, 15) };
}

export interface CopyrightSafetyAssessment {
  score: number;
  level: 'high' | 'moderate' | 'review';
  checks: Array<{ id: string; label: string; passed: boolean }>;
}

/**
 * Maps a creator Color LUT preset to a Canvas/CSS visual grade filter string.
 */
export function getColorGradeFilter(preset?: ColorGradePreset, copyrightSafe = true): string {
  switch (preset) {
    case 'cinema-crisp':
      return 'contrast(1.10) saturate(1.12) brightness(1.02)';
    case 'warm-creator':
      return 'contrast(1.07) saturate(1.18) sepia(0.09) brightness(1.03)';
    case 'high-contrast':
      return 'contrast(1.18) saturate(1.22) brightness(0.99)';
    case 'clean-natural':
      return copyrightSafe ? 'contrast(1.04) saturate(1.05)' : 'none';
    default:
      return copyrightSafe ? 'contrast(1.08) saturate(1.10)' : 'none';
  }
}

/**
 * Generates a balanced 3-beat viral Short cut timeline (Hook -> Peak Punch-In -> Payoff)
 * so every clip ships with real multi-cut pacing out of the box.
 */
export function buildDefaultCutList(
  clip: Pick<GeneratedClip, 'id' | 'startTime' | 'endTime' | 'cuts'>
): ClipCutSegment[] {
  if (Array.isArray(clip.cuts) && clip.cuts.length > 0) {
    return clip.cuts;
  }
  const dur = Math.max(6, Math.round((Number(clip.endTime) || 30) - (Number(clip.startTime) || 0)));
  const t1 = Math.max(2, Math.round(dur * 0.28));
  const t2 = Math.max(t1 + 2, Math.round(dur * 0.68));

  return [
    {
      id: `${clip.id || 'cut'}_1`,
      label: 'Hook Cut',
      start: 0,
      end: t1,
      zoom: 1.04,
      transition: 'hard',
      enabled: true,
    },
    {
      id: `${clip.id || 'cut'}_2`,
      label: 'Peak Punch-In',
      start: t1,
      end: t2,
      zoom: 1.14,
      transition: 'whip-zoom',
      enabled: true,
    },
    {
      id: `${clip.id || 'cut'}_3`,
      label: 'Payoff & Loop',
      start: t2,
      end: dur,
      zoom: 1.02,
      transition: 'flash',
      enabled: true,
    },
  ];
}

/**
 * Splits the active cut segment containing relativeTimeSec into two independent cuts.
 */
export function splitCutAtTime(
  cuts: ClipCutSegment[],
  relativeTimeSec: number
): ClipCutSegment[] {
  const t = Number(relativeTimeSec.toFixed(1));
  const next: ClipCutSegment[] = [];
  let didSplit = false;

  for (const cut of cuts) {
    if (!didSplit && t > cut.start + 1 && t < cut.end - 1) {
      didSplit = true;
      next.push({
        ...cut,
        end: t,
      });
      next.push({
        id: `${cut.id}_s${Math.round(t * 10)}`,
        label: `Cut ${next.length + 1}`,
        start: t,
        end: cut.end,
        zoom: cut.zoom >= 1.12 ? 1.02 : 1.14,
        transition: 'whip-zoom',
        enabled: true,
      });
    } else {
      next.push(cut);
    }
  }
  return next;
}

/**
 * Computes total active playback duration across all enabled cut segments.
 */
export function computeEffectiveCutDuration(cuts: ClipCutSegment[]): number {
  const enabled = cuts.filter((c) => c.enabled && c.end > c.start);
  if (enabled.length === 0) return 0;
  return Number(
    enabled.reduce((sum, c) => sum + Math.max(0.5, c.end - c.start), 0).toFixed(2)
  );
}

/**
 * Maps elapsed output playback time across enabled cuts (skipping disabled/trimmed dead air).
 */
export function getActiveCutAtTime(
  cuts: ClipCutSegment[],
  elapsedSec: number
): {
  cut: ClipCutSegment | null;
  activeIndex: number;
  totalActive: number;
  sourceOffsetSec: number;
  cutProgress: number;
  isTransitionFrame: boolean;
} {
  const enabled = cuts.filter((c) => c.enabled && c.end > c.start);
  if (enabled.length === 0) {
    return {
      cut: null,
      activeIndex: 0,
      totalActive: 0,
      sourceOffsetSec: Math.max(0, elapsedSec),
      cutProgress: 0,
      isTransitionFrame: false,
    };
  }

  let cursor = 0;
  for (let i = 0; i < enabled.length; i++) {
    const cut = enabled[i];
    const segDur = Math.max(0.5, cut.end - cut.start);
    if (elapsedSec < cursor + segDur || i === enabled.length - 1) {
      const localT = Math.max(0, Math.min(segDur, elapsedSec - cursor));
      return {
        cut,
        activeIndex: i,
        totalActive: enabled.length,
        sourceOffsetSec: cut.start + localT,
        cutProgress: localT / segDur,
        isTransitionFrame: i > 0 && localT < 0.14,
      };
    }
    cursor += segDur;
  }

  const last = enabled[enabled.length - 1];
  return {
    cut: last,
    activeIndex: enabled.length - 1,
    totalActive: enabled.length,
    sourceOffsetSec: last.end,
    cutProgress: 1,
    isTransitionFrame: false,
  };
}

/**
 * Evaluates YouTube Partner Program (YPP) originality, title-stripping, and copyright-safety readiness.
 */
export function computeCopyrightSafetyScore(
  clip: Partial<GeneratedClip>
): CopyrightSafetyAssessment {
  const stripsTitles =
    clip.stripSourceTitles !== false && (Number(clip.topEdgeTrimPercent ?? 14) >= 8);
  const visualTransform = clip.copyrightSafe !== false;
  const audioMode: CopyrightAudioMode = clip.copyrightAudioMode || 'safe-muted';
  const hasRoyaltyFreeTrack =
    Boolean(clip.backgroundMusicTrackId) && clip.backgroundMusicTrackId !== 'none';
  const cleanAudio =
    audioMode === 'safe-muted' || audioMode === 'tempo-shift' || hasRoyaltyFreeTrack;
  const attribution = clip.copyrightAttribution !== false;
  const originalOverlay =
    Boolean(String(clip.hookOverlay || '').trim()) &&
    (Array.isArray(clip.captions) ? clip.captions.length > 0 : false);
  const enabledCuts = Array.isArray(clip.cuts)
    ? clip.cuts.filter((c) => c.enabled).length
    : 3; // Default 3-beat cut template active
  const hasMultiCut = enabledCuts >= 2;

  const checks = [
    { id: 'strip_titles', label: 'Source Titles & Watermarks Masked', passed: stripsTitles },
    { id: 'multicut', label: 'Multi-Cut Pacing & Dynamic Zooms', passed: hasMultiCut },
    { id: 'visual', label: 'Original 9:16 Formation & Color LUT', passed: visualTransform },
    { id: 'audio', label: 'Content-ID Safe Audio Bed', passed: cleanAudio },
    { id: 'commentary', label: 'Original Hook, Captions & Attribution', passed: originalOverlay && attribution },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const level = score >= 85 ? 'high' : score >= 60 ? 'moderate' : 'review';
  return { score, level, checks };
}

/**
 * Formats seconds into MM:SS or HH:MM:SS.
 */
export function formatSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Computes weighted overall virality score (0-100).
 */
export function computeViralityScore(breakdown: ViralityBreakdown): number {
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const weighted =
    clamp(breakdown.hookStrength) * 0.35 +
    clamp(breakdown.pacingEnergy) * 0.25 +
    clamp(breakdown.emotionalPeak) * 0.25 +
    clamp(breakdown.replayValue) * 0.15;
  return Math.round(weighted);
}

/**
 * Formats seconds to SRT timestamp: HH:MM:SS,mmm
 */
export function formatSrtTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(secs)},${pad3(Math.min(999, ms))}`;
}

/**
 * Generates an industry-standard SubRip (.srt) subtitle file for a clip.
 */
export function generateSrt(clip: GeneratedClip): string {
  const captions = Array.isArray(clip?.captions) ? clip.captions : [];
  if (!captions.length) {
    return `1\n00:00:00,000 --> 00:00:03,000\n${clip?.hookOverlay || clip?.title || 'Short Clip'}\n`;
  }
  return captions
    .map((seg, idx) => {
      const start = formatSrtTime(seg.start);
      const end = formatSrtTime(Math.max(seg.end, seg.start + 0.4));
      return `${idx + 1}\n${start} --> ${end}\n${String(seg.text || '').trim()}\n`;
    })
    .join('\n');
}

/**
 * Generates a structured CapCut-compatible timeline project JSON export.
 */
export function generateCapCutJson(clip: GeneratedClip, project?: VideoProject | null): string {
  const captions = Array.isArray(clip?.captions) ? clip.captions : [];
  const editingCues = Array.isArray(clip?.editingCues) ? clip.editingCues : [];
  const hashtags = Array.isArray(clip?.hashtags) ? clip.hashtags : [];
  const durationMicros = Math.max(1, Math.round((clip.endTime - clip.startTime) * 1_000_000));
  const payload = {
    schema: 'clippulse.capcut.v1',
    exportedAt: new Date().toISOString(),
    canvas_config: {
      width: 1080,
      height: 1920,
      ratio: '9:16',
      fps: 30,
    },
    source: {
      projectTitle: project?.title ?? clip.title,
      youtubeUrl: project?.youtubeUrl ?? '',
      trimStartSec: clip.startTime,
      trimEndSec: clip.endTime,
      durationMicros,
    },
    metadata: {
      title: clip.title,
      description: clip.description,
      hashtags,
      viralityScore: clip.viralityScore,
      hookOverlay: clip.hookOverlay,
    },
    caption_style: {
      preset: clip.captionStyle,
      fontSize: clip.captionFontSize,
      yPositionPercent: clip.captionYPosition,
    },
    tracks: [
      {
        type: 'video',
        segments: [
          {
            id: `vid_${clip.id}`,
            source_timerange: {
              start: Math.round(clip.startTime * 1_000_000),
              duration: durationMicros,
            },
            target_timerange: { start: 0, duration: durationMicros },
            crop_ratio: '9:16',
          },
        ],
      },
      {
        type: 'text',
        segments: [
          {
            id: `hook_${clip.id}`,
            role: 'hook_banner',
            text: clip.hookOverlay || '',
            target_timerange: { start: 0, duration: 3_000_000 },
          },
          ...captions.map((c) => ({
            id: c.id,
            role: 'karaoke_caption',
            text: c.text,
            highlight: c.highlightWord ?? null,
            target_timerange: {
              start: Math.round(c.start * 1_000_000),
              duration: Math.max(300_000, Math.round((c.end - c.start) * 1_000_000)),
            },
          })),
        ],
      },
      {
        type: 'markers',
        cues: editingCues,
      },
    ],
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Generates a Markdown production edit script for editors or external tools.
 */
export function generateEditScript(clip: GeneratedClip, project?: VideoProject | null): string {
  const hashtags = Array.isArray(clip?.hashtags) ? clip.hashtags : [];
  const editingCues = Array.isArray(clip?.editingCues) ? clip.editingCues : [];
  const captions = Array.isArray(clip?.captions) ? clip.captions : [];
  const lines = [
    `# ${clip.title}`,
    ``,
    `- Source Video: ${project?.title ?? 'Untitled'} (${project?.youtubeUrl ?? 'N/A'})`,
    `- Segment: ${clip.startFormatted} – ${clip.endFormatted} (${Math.max(1, Math.round(clip.endTime - clip.startTime))}s)`,
    `- Virality Score: ${clip.viralityScore}/100 (Hook ${clip.hookStrength} · Pacing ${clip.pacingEnergy} · Emotion ${clip.emotionalPeak} · Replay ${clip.replayValue})`,
    `- 3-Second Hook Overlay: ${clip.hookOverlay || ''}`,
    `- Hashtags: ${hashtags.join(' ')}`,
    ``,
    `## Why This Clip Performs`,
    clip.aiReasoning || '',
    ``,
    `## Description`,
    clip.description || '',
    ``,
    `## Editing Cues`,
    ...editingCues.map(
      (cue) => `- [${formatSeconds(cue.time)}] (${String(cue.type || 'zoom').toUpperCase()}) ${cue.label}: ${cue.detail}`
    ),
    ``,
    `## Timed Captions`,
    ...captions.map(
      (cap) => `- [${formatSeconds(cap.start)} - ${formatSeconds(cap.end)}] ${cap.text}`
    ),
    ``,
  ];
  return lines.join('\n');
}

export interface YouTubePublishPayload {
  endpoint: string;
  method: 'POST';
  part: string;
  body: {
    snippet: {
      title: string;
      description: string;
      tags: string[];
      categoryId: string;
    };
    status: {
      privacyStatus: PrivacyStatus;
      selfDeclaredMadeForKids: boolean;
      publishAt?: string;
    };
  };
}

/**
 * Builds and validates a YouTube Data API v3 videos.insert metadata payload.
 */
export function buildYouTubePublishPayload(
  clip: Pick<GeneratedClip, 'title' | 'description' | 'hashtags'>,
  options: { privacyStatus: PrivacyStatus; scheduledFor?: string | null }
): YouTubePublishPayload {
  const hashtags = Array.isArray(clip?.hashtags) ? clip.hashtags : [];
  const cleanTags = hashtags
    .map((t) => String(t || '').replace(/^#/, '').trim())
    .filter(Boolean)
    .slice(0, 15);

  const normalizedTitle = String(clip?.title || 'Untitled Short').trim().slice(0, 100);
  const titleWithShorts = normalizedTitle.toLowerCase().includes('#shorts')
    ? normalizedTitle
    : `${normalizedTitle.slice(0, 92)} #Shorts`.trim();

  const isScheduled = Boolean(options.scheduledFor && options.scheduledFor.trim());
  const effectivePrivacy: PrivacyStatus = isScheduled ? 'private' : options.privacyStatus;

  const statusObj: YouTubePublishPayload['body']['status'] = {
    privacyStatus: effectivePrivacy,
    selfDeclaredMadeForKids: false,
  };

  if (isScheduled && options.scheduledFor) {
    const parsedDate = new Date(options.scheduledFor);
    if (!Number.isNaN(parsedDate.getTime())) {
      statusObj.publishAt = parsedDate.toISOString();
    }
  }

  return {
    endpoint:
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    method: 'POST',
    part: 'snippet,status',
    body: {
      snippet: {
        title: titleWithShorts,
        description: `${String(clip?.description || '').trim()}\n\n${hashtags.join(' ')}`.trim().slice(0, 4900),
        tags: cleanTags.length ? cleanTags : ['Shorts', 'ClipPulseAI'],
        categoryId: '22',
      },
      status: statusObj,
    },
  };
}

export interface DashboardKpis {
  totalVideos: number;
  totalShorts: number;
  scheduledOrPublished: number;
  avgViralityScore: number;
}

export function computeDashboardKpis(
  projects: VideoProject[],
  clips: GeneratedClip[],
  posts: ScheduledPost[]
): DashboardKpis {
  const safeProjects = Array.isArray(projects) ? projects : [];
  const safeClips = Array.isArray(clips) ? clips : [];
  const safePosts = Array.isArray(posts) ? posts : [];

  const totalVideos = safeProjects.length;
  const totalShorts =
    safeClips.length > 0
      ? safeClips.length
      : safeProjects.reduce((sum, p) => sum + (p.clipsCount || 0), 0);

  const publishedOrScheduledPostCount = safePosts.filter(
    (p) => p.status === 'scheduled' || p.status === 'published'
  ).length;
  const scheduledClipCount = safeClips.filter(
    (c) => c.status === 'scheduled' || c.status === 'published'
  ).length;
  const scheduledOrPublished = Math.max(publishedOrScheduledPostCount, scheduledClipCount);

  let avgViralityScore = 0;
  if (safeClips.length > 0) {
    avgViralityScore = Math.round(
      safeClips.reduce((sum, c) => sum + (Number(c.viralityScore) || 0), 0) / safeClips.length
    );
  } else if (safeProjects.length > 0) {
    const scored = safeProjects.filter((p) => p.avgViralityScore > 0);
    if (scored.length > 0) {
      avgViralityScore = Math.round(
        scored.reduce((sum, p) => sum + p.avgViralityScore, 0) / scored.length
      );
    }
  }

  return {
    totalVideos,
    totalShorts,
    scheduledOrPublished,
    avgViralityScore,
  };
}

/**
 * Finds the active caption segment for a given relative playback time (in seconds).
 */
export function getActiveCaption(
  captions: GeneratedClip['captions'] | undefined | null,
  relativeTimeSeconds: number
): GeneratedClip['captions'][number] | null {
  if (!Array.isArray(captions)) return null;
  for (const seg of captions) {
    if (relativeTimeSeconds >= seg.start && relativeTimeSeconds <= seg.end) {
      return seg;
    }
  }
  return null;
}

/**
 * Normalizes a partial/untrusted clip object (from API or storage) so all arrays and fields are safe.
 */
export function normalizeGeneratedClip(
  raw: Partial<GeneratedClip>,
  defaults: {
    ownerId: string;
    projectId: string;
    privacyStatus?: PrivacyStatus;
    index?: number;
  }
): GeneratedClip {
  const now = new Date().toISOString();
  const startTime = Math.max(0, Number(raw.startTime) || 0);
  const endTime = Math.max(startTime + 1, Number(raw.endTime) || startTime + 30);
  return {
    id: raw.id || `clip_${Date.now()}_${defaults.index ?? 0}`,
    ownerId: raw.ownerId || defaults.ownerId,
    projectId: raw.projectId || defaults.projectId,
    title: String(raw.title || 'Untitled Short #Shorts').trim() || 'Untitled Short #Shorts',
    description: String(raw.description || ''),
    hashtags: Array.isArray(raw.hashtags)
      ? raw.hashtags.map((h) => String(h || '').trim()).filter(Boolean)
      : ['#Shorts'],
    startTime,
    endTime,
    startFormatted: raw.startFormatted || formatSeconds(startTime),
    endFormatted: raw.endFormatted || formatSeconds(endTime),
    viralityScore: Number.isFinite(Number(raw.viralityScore)) ? Number(raw.viralityScore) : 85,
    hookStrength: Number.isFinite(Number(raw.hookStrength)) ? Number(raw.hookStrength) : 85,
    pacingEnergy: Number.isFinite(Number(raw.pacingEnergy)) ? Number(raw.pacingEnergy) : 85,
    emotionalPeak: Number.isFinite(Number(raw.emotionalPeak)) ? Number(raw.emotionalPeak) : 85,
    replayValue: Number.isFinite(Number(raw.replayValue)) ? Number(raw.replayValue) : 85,
    aiReasoning: String(raw.aiReasoning || ''),
    hookOverlay: String(raw.hookOverlay || ''),
    captionStyle: raw.captionStyle || 'bold-yellow',
    captionFontSize: Number.isFinite(Number(raw.captionFontSize)) ? Number(raw.captionFontSize) : 28,
    captionYPosition: Number.isFinite(Number(raw.captionYPosition)) ? Number(raw.captionYPosition) : 68,
    captions: Array.isArray(raw.captions) ? raw.captions : [],
    editingCues: Array.isArray(raw.editingCues) ? raw.editingCues : [],
    cropMode: raw.cropMode || 'smart-blur',
    cropFocalX: Number.isFinite(Number(raw.cropFocalX)) ? Number(raw.cropFocalX) : 50,
    cropFocalY: Number.isFinite(Number(raw.cropFocalY)) ? Number(raw.cropFocalY) : 42,
    cropZoom: Number.isFinite(Number(raw.cropZoom)) ? Number(raw.cropZoom) : 1.0,
    cropKeyframes: Array.isArray(raw.cropKeyframes) ? raw.cropKeyframes : undefined,
    aiSpotlightTracking:
      raw.aiSpotlightTracking !== undefined ? Boolean(raw.aiSpotlightTracking) : true,
    aiSpotlightSummary: raw.aiSpotlightSummary ? String(raw.aiSpotlightSummary) : undefined,
    topEdgeTrimPercent: Number.isFinite(Number(raw.topEdgeTrimPercent))
      ? Number(raw.topEdgeTrimPercent)
      : 14,
    stripSourceTitles: raw.stripSourceTitles !== undefined ? Boolean(raw.stripSourceTitles) : true,
    formationTemplate: raw.formationTemplate || 'original-commentary',
    colorGrade: raw.colorGrade || 'cinema-crisp',
    cuts: Array.isArray(raw.cuts) && raw.cuts.length > 0 ? raw.cuts : undefined,
    outroCta: raw.outroCta || 'Follow for Part 2',
    copyrightSafe: raw.copyrightSafe !== undefined ? Boolean(raw.copyrightSafe) : true,
    copyrightAudioMode: raw.copyrightAudioMode || 'safe-muted',
    copyrightAttribution:
      raw.copyrightAttribution !== undefined ? Boolean(raw.copyrightAttribution) : true,
    creatorHandle: raw.creatorHandle || '',
    backgroundMusicTrackId: raw.backgroundMusicTrackId || 'neon-pulse',
    backgroundMusicVolume: Number.isFinite(Number(raw.backgroundMusicVolume))
      ? Math.max(0, Math.min(100, Number(raw.backgroundMusicVolume)))
      : 35,
    autoDuckingEnabled:
      raw.autoDuckingEnabled !== undefined ? Boolean(raw.autoDuckingEnabled) : true,
    duckingDepthPercent: Number.isFinite(Number(raw.duckingDepthPercent))
      ? Math.max(30, Math.min(90, Number(raw.duckingDepthPercent)))
      : 75,
    status: raw.status || 'ready',
    privacyStatus: defaults.privacyStatus || raw.privacyStatus || 'public',
    scheduledFor: raw.scheduledFor,
    youtubeShortId: raw.youtubeShortId,
    sandboxMode: Boolean(raw.sandboxMode),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || now,
  };
}

/**
 * Enforces firebase-blueprint.json length and array constraints before Firestore writes.
 */
export function sanitizeClipBounds(clip: GeneratedClip): GeneratedClip {
  const startTime = Math.max(0, Number(clip.startTime) || 0);
  const endTime = Math.max(startTime + 1, Number(clip.endTime) || startTime + 15);
  const hashtags = Array.isArray(clip.hashtags) ? clip.hashtags : [];
  const captions = Array.isArray(clip.captions) ? clip.captions : [];
  const editingCues = Array.isArray(clip.editingCues) ? clip.editingCues : [];

  return {
    ...clip,
    title: String(clip.title || '').trim().slice(0, 120) || 'Untitled Short #Shorts',
    description: String(clip.description || '').trim().slice(0, 2000),
    hashtags: hashtags
      .map((h) => String(h || '').trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 15),
    startTime,
    endTime,
    startFormatted: formatSeconds(startTime),
    endFormatted: formatSeconds(endTime),
    viralityScore: Math.max(0, Math.min(100, Math.round(Number(clip.viralityScore) || 0))),
    hookStrength: Math.max(0, Math.min(100, Math.round(Number(clip.hookStrength) || 0))),
    pacingEnergy: Math.max(0, Math.min(100, Math.round(Number(clip.pacingEnergy) || 0))),
    emotionalPeak: Math.max(0, Math.min(100, Math.round(Number(clip.emotionalPeak) || 0))),
    replayValue: Math.max(0, Math.min(100, Math.round(Number(clip.replayValue) || 0))),
    aiReasoning: String(clip.aiReasoning || '').trim().slice(0, 1000),
    hookOverlay: String(clip.hookOverlay || '').trim().slice(0, 120),
    captionFontSize: Math.max(12, Math.min(64, Math.round(Number(clip.captionFontSize) || 28))),
    captionYPosition: Math.max(10, Math.min(90, Math.round(Number(clip.captionYPosition) || 68))),
    captions: captions.slice(0, 120),
    editingCues: editingCues.slice(0, 20),
  };
}

/**
 * Extracts clip objects from Gemini JSON text resiliently.
 * Handles fenced JSON, alternate wrapper keys (clips/shorts/segments/items),
 * trailing commas, and partial truncation/single-object syntax glitches by
 * salvaging all syntactically valid clip objects via balanced-brace scanning.
 */
export function extractClipObjectsFromModelText(
  rawText: string | undefined
): Array<Record<string, unknown>> {
  const cleaned = (rawText ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return [];

  const unwrapArray = (parsed: unknown): Array<Record<string, unknown>> => {
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of ['clips', 'shorts', 'segments', 'highlights', 'items', 'videos']) {
        if (Array.isArray(obj[key])) {
          return (obj[key] as unknown[]).filter(
            (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')
          );
        }
      }
      for (const value of Object.values(obj)) {
        if (Array.isArray(value) && value.some((v) => v && typeof v === 'object')) {
          return value.filter(
            (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')
          );
        }
      }
    }
    return [];
  };

  const tryParseJson = (text: string): unknown | null => {
    try {
      return JSON.parse(text);
    } catch {
      // Repair common trailing commas before closing brackets/braces
      const repaired = text.replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(repaired);
      } catch {
        return null;
      }
    }
  };

  // Pass 1: Direct full JSON parse (or outer object/array slice)
  const direct = tryParseJson(cleaned);
  if (direct !== null) {
    const arr = unwrapArray(direct);
    if (arr.length > 0) return arr;
  }

  const firstBracket = cleaned.indexOf('[');
  const firstBrace = cleaned.indexOf('{');
  const startIdx =
    firstBrace === -1 ? firstBracket : firstBracket === -1 ? firstBrace : Math.min(firstBrace, firstBracket);
  const lastBrace = cleaned.lastIndexOf('}');
  const lastBracket = cleaned.lastIndexOf(']');
  const endIdx = Math.max(lastBrace, lastBracket);
  if (startIdx !== -1 && endIdx > startIdx) {
    const sliced = tryParseJson(cleaned.slice(startIdx, endIdx + 1));
    if (sliced !== null) {
      const arr = unwrapArray(sliced);
      if (arr.length > 0) return arr;
    }
  }

  // Pass 2: Balanced-brace scanner to salvage every complete valid clip object even if a later clip is malformed/truncated
  const salvaged: Array<Record<string, unknown>> = [];
  const clipsArrayStart = cleaned.search(/"(?:clips|shorts|segments|highlights)"\s*:\s*\[/i);
  const scanFrom = clipsArrayStart !== -1 ? cleaned.indexOf('[', clipsArrayStart) + 1 : 0;

  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let objStart = -1;

  for (let i = scanFrom; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart !== -1) {
          const candidateStr = cleaned.slice(objStart, i + 1);
          const parsedObj = tryParseJson(candidateStr);
          if (
            parsedObj &&
            typeof parsedObj === 'object' &&
            !Array.isArray(parsedObj) &&
            ('title' in parsedObj || 'startTime' in parsedObj || 'hookOverlay' in parsedObj)
          ) {
            salvaged.push(parsedObj as Record<string, unknown>);
          }
          objStart = -1;
        }
      }
    }
  }

  return salvaged;
}

export const SOURCE_REQUIRED =
  'Attach the full original video from your device or Drive. The YouTube link provides analysis and preview only.';

export function sourceRangeError(duration: number, offset: number, cuts: ClipCutSegment[]): string | null {
  const enabled = cuts.filter(c => c.enabled && c.end > c.start);
  if (!enabled.length) return 'Enable at least one cut before exporting.';
  const end = offset + Math.max(...enabled.map(c => c.end));
  if (!Number.isFinite(duration) || duration <= 0) return 'Could not read the video duration. Try an H.264 MP4.';
  if (!Number.isFinite(end) || offset < 0 || end > duration + 0.05) {
    return 'The source is too short for these timestamps. Attach the full original or adjust the cuts.';
  }
  return null;
}

export function localScheduleInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/**
 * Normalizes a browser MediaRecorder or video Content-Type header (e.g. "video/webm;codecs=vp8")
 * into a clean base MIME type accepted by YouTube Data API v3 resumable uploads.
 */
export function normalizeUploadVideoMimeType(rawMime: string | undefined | null): 'video/mp4' | 'video/webm' {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'video/mp4' || base === 'video/quicktime') {
    return 'video/mp4';
  }
  return 'video/webm';
}

/**
 * Verifies whether a Google OAuth tokeninfo scope string contains YouTube upload permission.
 */
export function hasYouTubeUploadScope(scopeString: string | undefined | null): boolean {
  const scopes = String(scopeString || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    scopes.includes('https://www.googleapis.com/auth/youtube.upload') ||
    scopes.includes('https://www.googleapis.com/auth/youtube') ||
    scopes.includes('https://www.googleapis.com/auth/youtube.force-ssl')
  );
}

export interface DuckingGainResult {
  effectiveGain: number; // 0..1 multiplier for WebAudio GainNode
  gainReductionDb: number; // 0 when untouched, negative dB when ducked (e.g. -12.0)
  isDucking: boolean;
}

/**
 * Computes real-time automatic audio ducking gain for background music in 9:16 Shorts.
 * Lowers background music smoothly whenever speech energy (RMS 0..1) or an active
 * spoken caption is present, then lets the beat swell back up during pauses or Outro CTA.
 */
export function computeDuckingGain(params: {
  musicVolume: number; // 0..100
  autoDucking: boolean;
  speechEnergy: number; // 0..1 normalized RMS from voice/video analyser
  captionActive: boolean;
  isOutro?: boolean;
  duckingDepthPercent?: number; // 30..90 (75 = reduces music by 75% to 0.25x during speech)
}): DuckingGainResult {
  const baseVol = Math.max(0, Math.min(1, (Number(params.musicVolume) || 0) / 100));
  if (baseVol <= 0.001) {
    return { effectiveGain: 0, gainReductionDb: 0, isDucking: false };
  }

  // Max music level normalized to keep headroom for dialogue (-4.5 dB ceiling)
  const fullGain = baseVol * 0.6;
  if (!params.autoDucking || params.isOutro) {
    return {
      effectiveGain: Number(fullGain.toFixed(4)),
      gainReductionDb: 0,
      isDucking: false,
    };
  }

  const energy = Math.max(0, Math.min(1, Number(params.speechEnergy) || 0));
  const speechTrigger = params.captionActive ? Math.max(energy, 0.72) : energy;

  if (speechTrigger < 0.08) {
    return {
      effectiveGain: Number(fullGain.toFixed(4)),
      gainReductionDb: 0,
      isDucking: false,
    };
  }

  const depthRatio = Math.max(
    0.3,
    Math.min(0.9, (Number(params.duckingDepthPercent ?? 75) || 75) / 100)
  );
  // Smooth knee so louder speech or active spoken captions trigger full ducking ratio
  const normalizedActivation = Math.min(1, (speechTrigger - 0.08) / 0.45);
  const multiplier = 1 - depthRatio * normalizedActivation;
  const effectiveGain = Math.max(0.01, fullGain * multiplier);
  const gainReductionDb = Number((20 * Math.log10(Math.max(0.05, multiplier))).toFixed(1));

  return {
    effectiveGain: Number(effectiveGain.toFixed(4)),
    gainReductionDb,
    isDucking: multiplier < 0.88,
  };
}

export interface ClipStudioPrefs {
  backgroundMusicTrackId?: BackgroundMusicTrackId;
  backgroundMusicVolume?: number;
  autoDuckingEnabled?: boolean;
  duckingDepthPercent?: number;
  cropMode?: CropFramingMode;
  cropFocalX?: number;
  cropFocalY?: number;
  cropZoom?: number;
  cropKeyframes?: CropSpotlightKeyframe[];
  aiSpotlightTracking?: boolean;
  aiSpotlightSummary?: string;
  topEdgeTrimPercent?: number;
  stripSourceTitles?: boolean;
  colorGrade?: ColorGradePreset;
  outroCta?: string;
  copyrightSafe?: boolean;
  copyrightAudioMode?: CopyrightAudioMode;
  copyrightAttribution?: boolean;
}

const CLIP_PREFS_STORAGE_KEY = 'clippulse_clip_studio_prefs_v1';

export function saveClipStudioPrefs(clip: GeneratedClip): void {
  if (typeof localStorage === 'undefined' || !clip?.id) return;
  try {
    const raw = localStorage.getItem(CLIP_PREFS_STORAGE_KEY);
    const map: Record<string, ClipStudioPrefs> = raw ? JSON.parse(raw) : {};
    map[clip.id] = {
      backgroundMusicTrackId: clip.backgroundMusicTrackId,
      backgroundMusicVolume: clip.backgroundMusicVolume,
      autoDuckingEnabled: clip.autoDuckingEnabled,
      duckingDepthPercent: clip.duckingDepthPercent,
      cropMode: clip.cropMode,
      cropFocalX: clip.cropFocalX,
      cropFocalY: clip.cropFocalY,
      cropZoom: clip.cropZoom,
      cropKeyframes: clip.cropKeyframes,
      aiSpotlightTracking: clip.aiSpotlightTracking,
      aiSpotlightSummary: clip.aiSpotlightSummary,
      topEdgeTrimPercent: clip.topEdgeTrimPercent,
      stripSourceTitles: clip.stripSourceTitles,
      colorGrade: clip.colorGrade,
      outroCta: clip.outroCta,
      copyrightSafe: clip.copyrightSafe,
      copyrightAudioMode: clip.copyrightAudioMode,
      copyrightAttribution: clip.copyrightAttribution,
    };
    localStorage.setItem(CLIP_PREFS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadClipStudioPrefs(clipId: string): ClipStudioPrefs | null {
  if (typeof localStorage === 'undefined' || !clipId) return null;
  try {
    const raw = localStorage.getItem(CLIP_PREFS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ClipStudioPrefs>;
    return map[clipId] ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolves the safe seek timestamp inside an attached <video> element for Studio preview.
 * If the user attached a shorter/pre-trimmed MP4 whose duration is shorter than clipStartTime,
 * preview maps smoothly from 0s instead of pinning on the last 0.1s frame.
 */
export function computePreviewSeekTarget(params: {
  videoDuration: number;
  clipStartTime: number;
  sourceOffsetSec: number;
}): { targetSec: number; effectiveOffsetSec: number; isClippedToFile: boolean } {
  const dur = Number.isFinite(params.videoDuration) && params.videoDuration > 0 ? params.videoDuration : 0;
  const start = Math.max(0, Number(params.clipStartTime) || 0);
  const offsetInClip = Math.max(0, Number(params.sourceOffsetSec) || 0);
  if (dur <= 0) {
    return { targetSec: 0, effectiveOffsetSec: 0, isClippedToFile: false };
  }
  const hasFullRange = dur > start + 1;
  const effectiveOffsetSec = hasFullRange ? start : 0;
  const rawTarget = effectiveOffsetSec + offsetInClip;
  const maxSafe = Math.max(0, dur - 0.15);
  const targetSec = hasFullRange
    ? Math.max(0, Math.min(maxSafe, rawTarget))
    : Math.min(maxSafe, rawTarget % Math.max(0.5, dur));
  return {
    targetSec: Number(targetSec.toFixed(3)),
    effectiveOffsetSec,
    isClippedToFile: !hasFullRange,
  };
}

export const DISCOVER_SERVER_BUDGET_MS = 85000;
export const DISCOVER_MIN_ATTEMPT_BUDGET_MS = 5000;
export const DISCOVER_CLIENT_TIMEOUT_MS = 120000;
export const DISCOVER_FAST_RETRY_THRESHOLD_MS = 45000;

/**
 * Computes the remaining wall-clock budget for a server discovery attempt.
 * Returns null when fewer than `minBudgetMs` remain so slow/near-expired stages are skipped.
 */
export function computeBudgetedTimeoutMs(
  deadlineMs: number,
  preferredTimeoutMs: number,
  nowMs: number = Date.now(),
  minBudgetMs: number = DISCOVER_MIN_ATTEMPT_BUDGET_MS
): number | null {
  const remainingMs = deadlineMs - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs < minBudgetMs) {
    return null;
  }
  return Math.min(preferredTimeoutMs, remainingMs);
}

/**
 * Retries a failed clip discovery HTTP response only when the previous attempt failed quickly
 * with a transient upstream status (502/503/504) or empty 2xx payload.
 */
export function shouldRetryFastTransientDiscover(params: {
  status: number;
  hasClips: boolean;
  attemptIdx: number;
  elapsedMs: number;
  fastFailureCutoffMs?: number;
}): boolean {
  if (params.attemptIdx > 0 || params.hasClips) return false;
  const isTransient =
    params.status === 502 ||
    params.status === 503 ||
    params.status === 504 ||
    (params.status >= 200 && params.status < 300 && !params.hasClips);
  if (!isTransient) return false;
  const cutoff = params.fastFailureCutoffMs ?? DISCOVER_FAST_RETRY_THRESHOLD_MS;
  return params.elapsedMs < cutoff;
}

/**
 * Builds evenly distributed, non-overlapping starter Shorts clips when Gemini hits
 * free-tier quota limits or timeouts so discovery degrades gracefully instead of failing.
 */
export function buildDeterministicFallbackClips(params: {
  clipCount: number;
  title: string;
  channelName: string;
  safeTotalDur: number;
  minDur: number;
  maxDur: number;
  nicheTone: string;
}): Array<Record<string, unknown>> {
  const count = Math.max(1, Math.min(10, Math.round(params.clipCount) || 3));
  const totalDur = Math.max(count * (params.minDur + 4), Math.round(params.safeTotalDur) || 300);
  const sliceLen = Math.floor(totalDur / count);
  const defaultDur = Math.max(params.minDur, Math.min(params.maxDur, Math.round((params.minDur + params.maxDur) / 2)));

  const cleanTitle = String(params.title || 'YouTube Highlight').replace(/#shorts/gi, '').trim();
  const baseTopic = cleanTitle.slice(0, 44).trim() || 'Key Moment';
  const channel = String(params.channelName || 'Creator').trim();
  const nicheTag =
    '#' +
    String(params.nicheTone || 'Shorts')
      .replace(/[^a-zA-Z0-9]+/g, '')
      .slice(0, 24);
  const hashtags = Array.from(new Set(['#Shorts', nicheTag || '#Creator', '#Highlights', '#ClipPulseAI']));

  const starterHooks = [
    'WAIT FOR THIS MOMENT',
    'DON’T SKIP THIS PART',
    'THE BIGGEST TAKEAWAY',
    'THIS CHANGED EVERYTHING',
    'KEY INSIGHT IN 30 SEC',
  ];

  return Array.from({ length: count }, (_, idx) => {
    const windowStart = idx * sliceLen;
    const slotOffset = Math.min(12, Math.floor(sliceLen * 0.15));
    const startTime = Math.min(Math.max(0, totalDur - params.minDur), windowStart + slotOffset);
    const endTime = Math.min(totalDur, startTime + defaultDur);
    const dur = Math.max(1, endTime - startTime);

    const captionSlices = 4;
    const capStep = Number((dur / captionSlices).toFixed(2));
    const captions = [
      `Opening hook from ${channel}`,
      `Core takeaway: ${baseTopic}`,
      `Tap to customize caption ${idx + 1}.3`,
      `Follow for more ${params.nicheTone.toLowerCase()} clips`,
    ].map((text, ci) => ({
      start: Number((ci * capStep).toFixed(2)),
      end: Number(Math.min(dur, (ci + 1) * capStep).toFixed(2)),
      text: text.slice(0, 120),
      highlightWord: ci === 0 ? 'hook' : ci === 1 ? 'takeaway' : undefined,
    }));

    return {
      title: `${baseTopic} · Pt ${idx + 1} #Shorts`.slice(0, 100),
      description: `Starter Short from "${cleanTitle}" by ${channel}. Customize captions, framing, or click AI Regenerate Hook in Studio before publishing.`,
      hashtags,
      startTime,
      endTime,
      hookStrength: 86,
      pacingEnergy: 84,
      emotionalPeak: 85,
      replayValue: 87,
      aiReasoning: `Evenly spaced starter segment (${formatSeconds(startTime)}–${formatSeconds(endTime)}) created automatically while AI quota was busy.`,
      hookOverlay: starterHooks[idx % starterHooks.length],
      captions,
      editingCues: [
        {
          time: 1,
          type: 'zoom',
          label: 'Hook Punch-In',
          detail: 'Subtle 108% zoom on the opening beat',
        },
        {
          time: Math.max(2, Math.round(dur * 0.55)),
          type: 'transition',
          label: 'Mid-Clip Beat Cut',
          detail: 'Keep pacing tight into the takeaway',
        },
      ],
      cropMode: 'center-fill',
      cropFocalX: 50,
    };
  });
}
