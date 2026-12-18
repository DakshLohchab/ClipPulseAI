import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCopyrightSafeMetadata,
  buildYouTubePublishPayload,
  computeCopyrightSafetyScore,
  computeCropRect,
  computeDashboardKpis,
  computeViralityScore,
  formatSeconds,
  formatSrtTime,
  generateCapCutJson,
  generateEditScript,
  generateSrt,
  getActiveCaption,
  normalizeGeneratedClip,
  parseBatchYouTubeUrls,
  parseYouTubeUrl,
  sanitizeClipBounds,
} from './studioLogic';
import type { GeneratedClip, ScheduledPost, VideoProject } from '../types/studio';

test('parseYouTubeUrl accepts watch, short youtu.be, live, and shorts links', () => {
  const watch = parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s');
  assert.equal(watch.valid, true);
  assert.equal(watch.videoId, 'dQw4w9WgXcQ');
  assert.equal(watch.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  const short = parseYouTubeUrl('https://youtu.be/M7lc1UVf-VE?si=abc');
  assert.equal(short.valid, true);
  assert.equal(short.videoId, 'M7lc1UVf-VE');

  const live = parseYouTubeUrl('https://youtube.com/live/jfKfPfyJRdk');
  assert.equal(live.valid, true);
  assert.equal(live.videoId, 'jfKfPfyJRdk');
});

test('parseYouTubeUrl rejects invalid domains, empty input, and bad video IDs', () => {
  assert.equal(parseYouTubeUrl('').valid, false);
  assert.equal(parseYouTubeUrl('https://vimeo.com/123456789').valid, false);
  assert.equal(parseYouTubeUrl('javascript:alert(1)').valid, false);
  assert.equal(parseYouTubeUrl('https://www.youtube.com/watch?v=short').valid, false);
});

test('formatSeconds and formatSrtTime format timestamps deterministically', () => {
  assert.equal(formatSeconds(0), '00:00');
  assert.equal(formatSeconds(75), '01:15');
  assert.equal(formatSeconds(3665), '1:01:05');
  assert.equal(formatSrtTime(12.5), '00:00:12,500');
});

test('computeViralityScore calculates weighted score clamped to 0..100', () => {
  const score = computeViralityScore({
    hookStrength: 96,
    pacingEnergy: 90,
    emotionalPeak: 88,
    replayValue: 84,
  });
  assert.equal(score, 91);
});

test('generateSrt, generateCapCutJson, and generateEditScript produce valid exports', () => {
  const clip: GeneratedClip = {
    id: 'clip_1',
    ownerId: 'user_1',
    projectId: 'proj_1',
    title: 'Why 90% of Founders Miss This #Shorts',
    description: 'Key founder insight from our deep-dive episode.',
    hashtags: ['#Shorts', '#Startups', '#Growth'],
    startTime: 120,
    endTime: 152,
    startFormatted: '02:00',
    endFormatted: '02:32',
    viralityScore: 93,
    hookStrength: 96,
    pacingEnergy: 92,
    emotionalPeak: 91,
    replayValue: 90,
    aiReasoning: 'Opens with a sharp contrarian hook and maintains tight cadence.',
    hookOverlay: '90% OF FOUNDERS MISS THIS',
    captionStyle: 'bold-yellow',
    captionFontSize: 28,
    captionYPosition: 68,
    captions: [
      { id: 'c1', start: 0, end: 2.2, text: 'Ninety percent of founders build backwards.', highlightWord: 'backwards' },
      { id: 'c2', start: 2.2, end: 4.8, text: 'Start with distribution on day one.', highlightWord: 'distribution' },
    ],
    editingCues: [
      { time: 0, type: 'zoom', label: 'Punch-in 115%', detail: 'Tighten frame on opening claim' },
    ],
    status: 'ready',
    privacyStatus: 'unlisted',
    sandboxMode: true,
    createdAt: '2026-12-09T10:00:00Z',
    updatedAt: '2026-12-09T10:00:00Z',
  };

  const srt = generateSrt(clip);
  assert.match(srt, /00:00:00,000 --> 00:00:02,200/);
  assert.match(srt, /Start with distribution on day one\./);

  const capcut = JSON.parse(generateCapCutJson(clip));
  assert.equal(capcut.canvas_config.ratio, '9:16');
  assert.equal(capcut.tracks.length, 3);

  const script = generateEditScript(clip);
  assert.match(script, /Why 90% of Founders Miss This/);
  assert.match(script, /Punch-in 115%/);

  assert.equal(getActiveCaption(clip.captions, 1.0)?.id, 'c1');
  assert.equal(getActiveCaption(clip.captions, 3.0)?.id, 'c2');
  assert.equal(getActiveCaption(clip.captions, 10.0), null);
});

test('buildYouTubePublishPayload enforces #Shorts tag and private status for scheduled publishAt', () => {
  const scheduled = buildYouTubePublishPayload(
    {
      title: 'The 3-Second Retention Rule',
      description: 'How top channels keep viewers watching.',
      hashtags: ['#CreatorEconomy', '#YouTubeTips'],
    },
    { privacyStatus: 'public', scheduledFor: '2026-12-20T18:00:00.000Z' }
  );

  assert.match(scheduled.body.snippet.title, /#Shorts/);
  assert.equal(scheduled.body.status.privacyStatus, 'private');
  assert.equal(scheduled.body.status.publishAt, '2026-12-20T18:00:00.000Z');
});

test('computeDashboardKpis and sanitizeClipBounds enforce boundaries', () => {
  const projects: VideoProject[] = [
    {
      id: 'p1',
      ownerId: 'u1',
      youtubeUrl: 'https://www.youtube.com/watch?v=M7lc1UVf-VE',
      youtubeVideoId: 'M7lc1UVf-VE',
      title: 'Demo',
      channelName: 'Channel',
      thumbnailUrl: '',
      durationSeconds: 600,
      targetClipCount: 3,
      targetDurationRange: '30-45s',
      nicheTone: 'Podcast',
      publishMode: 'review_queue',
      status: 'clips_ready',
      clipsCount: 3,
      avgViralityScore: 90,
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  const posts: ScheduledPost[] = [
    {
      id: 's1',
      ownerId: 'u1',
      projectId: 'p1',
      clipId: 'c1',
      title: 'Short',
      description: '',
      hashtags: ['#Shorts'],
      thumbnailUrl: '',
      privacyStatus: 'public',
      scheduledFor: '2026-12-10T12:00:00Z',
      status: 'scheduled',
      publishMode: 'sandbox',
      apiRequestLog: '{}',
      createdAt: '2026-12-09T00:00:00Z',
      updatedAt: '2026-12-09T00:00:00Z',
    },
  ];
  const kpis = computeDashboardKpis(projects, [], posts);
  assert.equal(kpis.totalVideos, 1);
  assert.equal(kpis.totalShorts, 3);
  assert.equal(kpis.scheduledOrPublished, 1);
  assert.equal(kpis.avgViralityScore, 90);

  const sanitized = sanitizeClipBounds({
    id: 'c1',
    ownerId: 'u1',
    projectId: 'p1',
    title: 'A'.repeat(200),
    description: 'desc',
    hashtags: Array.from({ length: 30 }, (_, i) => `#tag${i}`),
    startTime: 50,
    endTime: 40,
    startFormatted: '00:50',
    endFormatted: '00:40',
    viralityScore: 140,
    hookStrength: 90,
    pacingEnergy: 90,
    emotionalPeak: 90,
    replayValue: 90,
    aiReasoning: 'good',
    hookOverlay: 'HOOK',
    captionStyle: 'bold-yellow',
    captionFontSize: 100,
    captionYPosition: 5,
    captions: [],
    editingCues: [],
    status: 'ready',
    privacyStatus: 'unlisted',
    sandboxMode: true,
    createdAt: '',
    updatedAt: '',
  });
  assert.equal(sanitized.title.length, 120);
  assert.equal(sanitized.hashtags.length, 15);
  assert.equal(sanitized.endTime > sanitized.startTime, true);
  assert.equal(sanitized.viralityScore, 100);
  assert.equal(sanitized.captionFontSize, 64);
  assert.equal(sanitized.captionYPosition, 10);
});

test('studio utilities and normalizeGeneratedClip safely handle undefined array fields', () => {
  const partialClip = {
    id: 'clip_partial',
    title: 'Partial Clip #Shorts',
    startTime: 10,
    endTime: 40,
  } as unknown as GeneratedClip;

  assert.match(generateSrt(partialClip), /Partial Clip #Shorts/);
  const capcut = JSON.parse(generateCapCutJson(partialClip));
  assert.equal(Array.isArray(capcut.metadata.hashtags), true);
  assert.equal(Array.isArray(capcut.tracks[2].cues), true);
  assert.match(generateEditScript(partialClip), /Partial Clip #Shorts/);

  const payload = buildYouTubePublishPayload(partialClip, { privacyStatus: 'unlisted' });
  assert.deepEqual(payload.body.snippet.tags, ['Shorts', 'ClipPulseAI']);
  assert.equal(getActiveCaption(undefined, 1.5), null);

  const normalized = normalizeGeneratedClip(partialClip, {
    ownerId: 'owner_1',
    projectId: 'proj_1',
  });
  assert.equal(Array.isArray(normalized.captions), true);
  assert.equal(Array.isArray(normalized.editingCues), true);
  assert.equal(Array.isArray(normalized.hashtags), true);

  const sanitized = sanitizeClipBounds(partialClip);
  assert.deepEqual(sanitized.captions, []);
  assert.deepEqual(sanitized.editingCues, []);
  assert.deepEqual(sanitized.hashtags, []);
});

test('parseBatchYouTubeUrls parses, deduplicates, and separates invalid entries', () => {
  const result = parseBatchYouTubeUrls(`
    https://www.youtube.com/watch?v=M7lc1UVf-VE
    https://youtu.be/M7lc1UVf-VE
    https://youtube.com/live/aqz-KE-bpKQ
    https://vimeo.com/123456
  `);
  assert.equal(result.validItems.length, 2);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.invalidEntries.length, 1);
  assert.equal(result.validItems[0].videoId, 'M7lc1UVf-VE');
  assert.equal(result.validItems[1].videoId, 'aqz-KE-bpKQ');
});

test('computeCropRect preserves 16:9 fit in smart-blur and pans horizontally in center-fill', () => {
  const blurRect = computeCropRect({
    sourceWidth: 1280,
    sourceHeight: 720,
    canvasWidth: 540,
    canvasHeight: 960,
    mode: 'smart-blur',
    focalX: 50,
    zoom: 1,
  });
  assert.equal(Math.round(blurRect.dw), 540);
  assert.equal(blurRect.dh < 960, true);

  const leftPan = computeCropRect({
    sourceWidth: 1280,
    sourceHeight: 720,
    canvasWidth: 540,
    canvasHeight: 960,
    mode: 'center-fill',
    focalX: 0,
    zoom: 1,
  });
  const rightPan = computeCropRect({
    sourceWidth: 1280,
    sourceHeight: 720,
    canvasWidth: 540,
    canvasHeight: 960,
    mode: 'center-fill',
    focalX: 100,
    zoom: 1,
  });
  assert.equal(leftPan.dx, 0);
  assert.equal(rightPan.dx < 0, true);
});

test('applyCopyrightSafeMetadata and computeCopyrightSafetyScore enforce attribution and checks', () => {
  const meta = applyCopyrightSafeMetadata(
    {
      title: 'Incredible Goal Breakdown',
      description: 'Tactical breakdown of the finish.',
      hashtags: ['Football', '#Goals'],
      copyrightSafe: true,
      copyrightAttribution: true,
    },
    'FC Highlights'
  );
  assert.match(meta.title, /#Shorts/);
  assert.match(meta.description, /Credit: FC Highlights/);
  assert.equal(meta.hashtags.includes('#Shorts'), true);

  const safe = computeCopyrightSafetyScore({
    copyrightSafe: true,
    copyrightAudioMode: 'safe-muted',
    copyrightAttribution: true,
    stripSourceTitles: true,
    topEdgeTrimPercent: 14,
    hookOverlay: 'UNREAL FINISH',
    captions: [{ id: '1', start: 0, end: 2, text: 'Watch this move.' }],
  });
  assert.equal(safe.score, 100);
  assert.equal(safe.level, 'high');
  assert.equal(safe.checks.length, 5);
});

test('multi-cut timeline builder, playhead split, and active cut playback skip disabled cuts', async () => {
  const {
    buildDefaultCutList,
    splitCutAtTime,
    computeEffectiveCutDuration,
    getActiveCutAtTime,
    getColorGradeFilter,
  } = await import('./studioLogic');

  const cuts = buildDefaultCutList({ id: 'c1', startTime: 20, endTime: 50 });
  assert.equal(cuts.length, 3);
  assert.equal(computeEffectiveCutDuration(cuts), 30);

  const split = splitCutAtTime(cuts, 14);
  assert.equal(split.length, 4);

  // Disable second cut to simulate cutting out dead air
  const trimmed = cuts.map((c, idx) => (idx === 1 ? { ...c, enabled: false } : c));
  const effDur = computeEffectiveCutDuration(trimmed);
  assert.equal(effDur < 30, true);

  // Elapsed time right after Cut 1 must jump straight into Cut 3's start offset
  const afterCut1 = getActiveCutAtTime(trimmed, trimmed[0].end + 0.5);
  assert.equal(afterCut1.cut?.id, trimmed[2].id);
  assert.equal(afterCut1.sourceOffsetSec >= trimmed[2].start, true);

  assert.match(getColorGradeFilter('cinema-crisp'), /contrast/);
  assert.match(getColorGradeFilter('warm-creator'), /sepia/);
});

test('extractClipObjectsFromModelText parses standard, fenced, alternate-key, and partially malformed JSON', async () => {
  const { extractClipObjectsFromModelText } = await import('./studioLogic');

  const fenced = '```json\n{"shorts":[{"title":"Hook 1 #Shorts","startTime":10,"endTime":40},]}\n```';
  const res1 = extractClipObjectsFromModelText(fenced);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].title, 'Hook 1 #Shorts');

  // Simulate exact 1-char syntax glitch in clip #3 after 2 valid clips
  const brokenTail =
    '{"clips":[{"title":"Clip One #Shorts","startTime":5,"endTime":35},{"title":"Clip Two #Shorts","startTime":60,"endTime":95},{"title" "Broken Missing Colon","startTime":120}]}';
  const salvaged = extractClipObjectsFromModelText(brokenTail);
  assert.equal(salvaged.length, 2);
  assert.equal(salvaged[0].title, 'Clip One #Shorts');
  assert.equal(salvaged[1].title, 'Clip Two #Shorts');

  assert.deepEqual(extractClipObjectsFromModelText(''), []);
});

test('source validation checks the end of the last enabled cut at its actual timestamp', async () => {
  const { buildDefaultCutList, sourceRangeError } = await import('./studioLogic');
  const cuts = buildDefaultCutList({ id: 'demo', startTime: 90, endTime: 120 });
  assert.equal(sourceRangeError(120, 90, cuts), null);
  assert.match(sourceRangeError(30, 90, cuts)!, /too short/);
  assert.match(sourceRangeError(NaN, 90, cuts)!, /duration/);
  cuts[2].enabled = false;
  assert.equal(sourceRangeError(112, 90, cuts), null);
  assert.match(sourceRangeError(120, 90, [])!, /Enable/);
});

test('schedule input preserves the local time when converted back to UTC', async () => {
  const { localScheduleInput } = await import('./studioLogic');
  const date = new Date('2026-12-17T10:00:00Z');
  assert.equal(new Date(localScheduleInput(date)).getTime(), date.getTime());
});

test('normalizeUploadVideoMimeType and hasYouTubeUploadScope validate YouTube upload prerequisites', async () => {
  const { normalizeUploadVideoMimeType, hasYouTubeUploadScope } = await import('./studioLogic');

  assert.equal(normalizeUploadVideoMimeType('video/webm;codecs=vp8'), 'video/webm');
  assert.equal(normalizeUploadVideoMimeType('video/webm;codecs=vp9'), 'video/webm');
  assert.equal(normalizeUploadVideoMimeType('video/mp4; codecs="avc1.42E01E"'), 'video/mp4');
  assert.equal(normalizeUploadVideoMimeType('application/octet-stream'), 'video/webm');
  assert.equal(normalizeUploadVideoMimeType(''), 'video/webm');

  assert.equal(
    hasYouTubeUploadScope(
      'openid email https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload'
    ),
    true
  );
  assert.equal(
    hasYouTubeUploadScope('openid email https://www.googleapis.com/auth/youtube.readonly'),
    false
  );
  assert.equal(hasYouTubeUploadScope(''), false);
});

test('computeDuckingGain ducks music smoothly during speech/captions and swells back on pauses and outro', async () => {
  const { computeDuckingGain } = await import('./studioLogic');

  // Muted music returns 0 gain
  const muted = computeDuckingGain({
    musicVolume: 0,
    autoDucking: true,
    speechEnergy: 0.8,
    captionActive: true,
  });
  assert.equal(muted.effectiveGain, 0);
  assert.equal(muted.isDucking, false);

  // Silence / gap between phrases holds full music bed level
  const pauseBed = computeDuckingGain({
    musicVolume: 50,
    autoDucking: true,
    speechEnergy: 0.01,
    captionActive: false,
  });
  assert.equal(pauseBed.isDucking, false);
  assert.equal(pauseBed.gainReductionDb, 0);
  assert.equal(pauseBed.effectiveGain, 0.3);

  // Active speech / caption lowers gain by ~75% (~ -12 dB)
  const ducked = computeDuckingGain({
    musicVolume: 50,
    autoDucking: true,
    speechEnergy: 0.65,
    captionActive: true,
    duckingDepthPercent: 75,
  });
  assert.equal(ducked.isDucking, true);
  assert.equal(ducked.effectiveGain < pauseBed.effectiveGain * 0.3, true);
  assert.equal(ducked.gainReductionDb <= -10, true);

  // Outro swells music back up cleanly even if caption was active
  const outro = computeDuckingGain({
    musicVolume: 50,
    autoDucking: true,
    speechEnergy: 0.65,
    captionActive: true,
    isOutro: true,
  });
  assert.equal(outro.isDucking, false);
  assert.equal(outro.effectiveGain, pauseBed.effectiveGain);
});

test('computeCropRect honors focalY and getInterpolatedSpotlightAtTime smoothly tracks dialogue speakers', async () => {
  const { computeCropRect, getInterpolatedSpotlightAtTime } = await import('./studioLogic');

  const topFocus = computeCropRect({
    sourceWidth: 1280,
    sourceHeight: 720,
    canvasWidth: 540,
    canvasHeight: 960,
    mode: 'center-fill',
    focalX: 50,
    focalY: 20,
    zoom: 1.25,
  });
  const bottomFocus = computeCropRect({
    sourceWidth: 1280,
    sourceHeight: 720,
    canvasWidth: 540,
    canvasHeight: 960,
    mode: 'center-fill',
    focalX: 50,
    focalY: 80,
    zoom: 1.25,
  });
  assert.equal(topFocus.dy > bottomFocus.dy, true);

  // Empty keyframes gracefully fall back to manual focus values
  const emptySpot = getInterpolatedSpotlightAtTime([], 2.5, 32, 38, 1.1);
  assert.equal(emptySpot.focalX, 32);
  assert.equal(emptySpot.focalY, 38);
  assert.equal(emptySpot.zoom, 1.1);
  assert.equal(emptySpot.activeIndex, -1);

  const keyframes = [
    { time: 0, focalX: 20, focalY: 36, zoom: 1.08, speakerLabel: 'Left Speaker · Raju' },
    { time: 4, focalX: 80, focalY: 42, zoom: 1.15, speakerLabel: 'Right Speaker · Shyam' },
  ];

  // Holds steady on Left Speaker throughout turn 1
  const duringLeft = getInterpolatedSpotlightAtTime(keyframes, 2.0);
  assert.equal(duringLeft.focalX, 20);
  assert.equal(duringLeft.speakerLabel, 'Left Speaker · Raju');
  assert.equal(duringLeft.activeIndex, 0);

  // Mid-pan at 4.225s (halfway through 0.45s smoothstep transition)
  const midPan = getInterpolatedSpotlightAtTime(keyframes, 4.225);
  assert.equal(Math.round(midPan.focalX), 50);
  assert.equal(midPan.speakerLabel, 'Right Speaker · Shyam');
  assert.equal(midPan.activeIndex, 1);

  // Locks solidly on Right Speaker after pan settles
  const duringRight = getInterpolatedSpotlightAtTime(keyframes, 5.2);
  assert.equal(duringRight.focalX, 80);
  assert.equal(duringRight.focalY, 42);
  assert.equal(duringRight.zoom, 1.15);
});

test('computePreviewSeekTarget maps full videos cleanly and wraps short attached videos from 0s', async () => {
  const { computePreviewSeekTarget } = await import('./studioLogic');

  const full = computePreviewSeekTarget({
    videoDuration: 900,
    clipStartTime: 450,
    sourceOffsetSec: 12.5,
  });
  assert.equal(full.isClippedToFile, false);
  assert.equal(full.effectiveOffsetSec, 450);
  assert.equal(full.targetSec, 462.5);

  // If a user attaches a shorter 20s test clip while clipStartTime is 450s, it plays from 0s instead of freezing at 19.9s
  const shortFile = computePreviewSeekTarget({
    videoDuration: 20,
    clipStartTime: 450,
    sourceOffsetSec: 6.2,
  });
  assert.equal(shortFile.isClippedToFile, true);
  assert.equal(shortFile.effectiveOffsetSec, 0);
  assert.equal(shortFile.targetSec, 6.2);
});

test('computeBudgetedTimeoutMs caps attempt timeouts and skips below 5000ms remaining', async () => {
  const {
    computeBudgetedTimeoutMs,
    DISCOVER_SERVER_BUDGET_MS,
    DISCOVER_CLIENT_TIMEOUT_MS,
  } = await import('./studioLogic');

  assert.equal(DISCOVER_CLIENT_TIMEOUT_MS > DISCOVER_SERVER_BUDGET_MS, true);
  const start = 1_000_000;
  const deadline = start + DISCOVER_SERVER_BUDGET_MS;

  assert.equal(computeBudgetedTimeoutMs(deadline, 35000, start), 35000);
  assert.equal(computeBudgetedTimeoutMs(deadline, 20000, start + 73000), 12000);
  assert.equal(computeBudgetedTimeoutMs(deadline, 15000, start + 80000), 5000);
  assert.equal(computeBudgetedTimeoutMs(deadline, 15000, start + 80001), null);
  assert.equal(computeBudgetedTimeoutMs(deadline, 15000, deadline + 2000), null);
});

test('shouldRetryFastTransientDiscover retries only fast transient failures once', async () => {
  const { shouldRetryFastTransientDiscover } = await import('./studioLogic');

  // Fast 502/503/504 on attempt 0 triggers a retry with a fresh timeout
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 502, hasClips: false, attemptIdx: 0, elapsedMs: 1200 }),
    true
  );
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 503, hasClips: false, attemptIdx: 0, elapsedMs: 8000 }),
    true
  );
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 504, hasClips: false, attemptIdx: 0, elapsedMs: 12000 }),
    true
  );

  // Slow 502/504 after server budget exhaustion does NOT retry again
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 504, hasClips: false, attemptIdx: 0, elapsedMs: 85000 }),
    false
  );

  // Non-transient status or second attempt never retries
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 429, hasClips: false, attemptIdx: 0, elapsedMs: 500 }),
    false
  );
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 502, hasClips: false, attemptIdx: 1, elapsedMs: 500 }),
    false
  );
  assert.equal(
    shouldRetryFastTransientDiscover({ status: 200, hasClips: true, attemptIdx: 0, elapsedMs: 500 }),
    false
  );
});

test('buildDeterministicFallbackClips produces non-overlapping distributed starter clips', async () => {
  const { buildDeterministicFallbackClips } = await import('./studioLogic');
  const clips = buildDeterministicFallbackClips({
    clipCount: 3,
    title: 'How We Built a 10M View Engine #Shorts',
    channelName: 'Signal Studio',
    safeTotalDur: 600,
    minDur: 30,
    maxDur: 45,
    nicheTone: 'Podcast',
  });

  assert.equal(clips.length, 3);
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const start = Number(clip.startTime);
    const end = Number(clip.endTime);
    assert.equal(end > start, true);
    assert.equal(Array.isArray(clip.captions) && clip.captions.length >= 4, true);
    assert.equal(String(clip.title).includes('#Shorts'), true);
    if (i > 0) {
      assert.equal(start >= Number(clips[i - 1].endTime), true);
    }
  }
});
