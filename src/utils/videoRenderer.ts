import type { GeneratedClip, VideoProject } from '../types/studio';
import {
  buildDefaultCutList,
  buildYouTubeClipStreamUrl,
  computeCropRect,
  computeDuckingGain,
  computeEffectiveCutDuration,
  getActiveCaption,
  getActiveCutAtTime,
  getColorGradeFilter,
  getInterpolatedSpotlightAtTime,
} from './studioLogic';
import { renderMusicTrackBuffer } from './musicEngine';
import { transcodeVideoToMp4 } from './googleApiClient';

export interface RenderedShortVideo {
  blob: Blob;
  base64: string;
  mimeType: string;
  durationSec: number;
  sourceKind: 'real-mp4';
}

export class RealVideoRequiredError extends Error {
  code = 'REAL_VIDEO_REQUIRED' as const;
  constructor(message: string) {
    super(message);
    this.name = 'RealVideoRequiredError';
  }
}

export interface VideoSampleFrame {
  timeSec: number;
  imageBase64: string;
}

/**
 * Samples evenly spaced JPEG frames from an active HTML5 video URL without disturbing
 * the user's live preview element, so Gemini Vision can locate speaking characters across time.
 */
export async function extractVideoSampleFrames(
  sourceUrl: string,
  baseOffsetSec: number,
  durationSec: number,
  sampleCount = 6
): Promise<VideoSampleFrame[]> {
  if (!sourceUrl) return [];
  const count = Math.max(2, Math.min(8, Math.round(sampleCount)));
  const safeDur = Math.max(2, Number.isFinite(durationSec) ? durationSec : 15);

  const probeVid = document.createElement('video');
  probeVid.muted = true;
  probeVid.playsInline = true;
  probeVid.preload = 'auto';
  probeVid.crossOrigin = 'anonymous';
  probeVid.src = sourceUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Frame sampler timed out.')), 7000);
      probeVid.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      probeVid.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('Could not read source video frames.'));
      };
      probeVid.load();
    });

    if (!probeVid.videoWidth || !probeVid.videoHeight) return [];

    const maxW = 512;
    const scale = Math.min(1, maxW / probeVid.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(160, Math.round(probeVid.videoWidth * scale));
    canvas.height = Math.max(90, Math.round(probeVid.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return [];

    const vidDur =
      Number.isFinite(probeVid.duration) && probeVid.duration > 0 ? probeVid.duration : safeDur;
    const windowStart =
      vidDur <= baseOffsetSec + 2
        ? 0
        : Math.max(0, Math.min(Math.max(0, vidDur - 0.5), baseOffsetSec));
    const availableSpan = Math.max(0.5, Math.min(safeDur, vidDur - windowStart));

    const frames: VideoSampleFrame[] = [];
    for (let i = 0; i < count; i++) {
      const relT =
        count === 1
          ? 0
          : Number((((i + 0.35) / count) * Math.max(0.5, availableSpan - 0.25)).toFixed(2));
      const seekTarget = Math.max(0, Math.min(Math.max(0, vidDur - 0.1), windowStart + relT));

      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const tId = window.setTimeout(finish, 900);
        probeVid.onseeked = () => {
          window.clearTimeout(tId);
          finish();
        };
        probeVid.currentTime = seekTarget;
      });

      ctx.drawImage(probeVid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      const base64 = dataUrl.split(',')[1] || '';
      if (base64.length > 200) {
        frames.push({ timeSec: relT, imageBase64: base64 });
      }
    }

    return frames;
  } catch {
    return [];
  } finally {
    probeVid.pause();
    probeVid.removeAttribute('src');
    probeVid.load();
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode rendered video.'));
    reader.readAsDataURL(blob);
  });
}

function pickRecorderMimeType(): { mimeCandidate: string; baseMime: string } {
  const mimeCandidate = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    ? 'video/webm;codecs=vp8,opus'
    : MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
        ? 'video/webm;codecs=vp9,opus'
        : MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : MediaRecorder.isTypeSupported('video/webm')
            ? 'video/webm'
            : '';
  const baseMime = (mimeCandidate.split(';')[0] || 'video/webm').trim();
  return { mimeCandidate, baseMime };
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
      if (lines.length >= maxLines - 1) {
        current = words.slice(i).join(' ');
        break;
      }
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

/**
 * Renders a broadcast-grade, monetizable 9:16 vertical Short (MP4) exclusively from
 * real video footage (server-extracted YouTube clip MP4 or loaded local / Google Drive MP4)
 * with Gemini AI Speaker Spotlight crop, multi-cut zooms, Color LUT, karaoke captions,
 * and auto-ducked background music. Never substitutes synthetic Studio Canvas cards.
 */
export async function renderVerticalShortVideo(params: {
  clip: GeneratedClip;
  project?: VideoProject | null;
  uploadedVideoEl?: HTMLVideoElement | null;
  sourceVideoUrl?: string | null;
  hasUploadedVideo?: boolean;
  videoStartsAtClipStart?: boolean;
  maxDurationSec?: number;
  skipMp4Transcode?: boolean;
  onProgress?: (stage: string) => void;
}): Promise<RenderedShortVideo> {
  const { clip, project, uploadedVideoEl, onProgress } = params;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording (MediaRecorder) is unavailable in this browser. Please use Chrome or Edge.');
  }

  const cuts = buildDefaultCutList(clip);
  const effectiveDur =
    computeEffectiveCutDuration(cuts) || Math.max(5, (clip.endTime || 30) - (clip.startTime || 0));

  const cropMode = clip.cropMode || 'smart-blur';
  const cropFocalX = clip.cropFocalX ?? 50;
  const cropFocalY = clip.cropFocalY ?? 42;
  const baseZoom = clip.cropZoom ?? 1.0;
  const useAiSpotlight =
    clip.aiSpotlightTracking !== false &&
    Array.isArray(clip.cropKeyframes) &&
    clip.cropKeyframes.length > 0;
  const copyrightSafe = clip.copyrightSafe !== false;
  const stripTitles = clip.stripSourceTitles !== false;
  const edgeTrimPct = stripTitles ? Math.max(0, Math.min(25, clip.topEdgeTrimPercent ?? 14)) / 100 : 0;
  const lutFilter = getColorGradeFilter(clip.colorGrade, copyrightSafe);
  const creatorHandle =
    (clip.creatorHandle || project?.channelName || 'clippulse')
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '') || 'clippulse';
  const outroCta = (clip.outroCta || `Follow @${creatorHandle} for Part 2`).trim();

  let activeVideoEl: HTMLVideoElement | null = null;
  let videoStartsAtZero = Boolean(params.videoStartsAtClipStart);
  let ownedVideoEl: HTMLVideoElement | null = null;

  const sourceVideoSrc =
    params.sourceVideoUrl ||
    (uploadedVideoEl && params.hasUploadedVideo !== false && uploadedVideoEl.currentSrc
      ? uploadedVideoEl.currentSrc
      : '');

  if (sourceVideoSrc) {
    try {
      const cloneVid = document.createElement('video');
      cloneVid.playsInline = true;
      cloneVid.preload = 'auto';
      cloneVid.muted = false;
      cloneVid.crossOrigin = 'anonymous';
      cloneVid.src = sourceVideoSrc;
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('Source MP4 load timed out.')), 10000);
        cloneVid.onloadeddata = () => {
          window.clearTimeout(timer);
          resolve();
        };
        cloneVid.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('Source MP4 failed to load.'));
        };
        cloneVid.load();
      });
      if (cloneVid.videoWidth > 0 && cloneVid.readyState >= 2) {
        activeVideoEl = cloneVid;
        ownedVideoEl = cloneVid;
      }
    } catch {
      if (uploadedVideoEl && uploadedVideoEl.readyState >= 2 && uploadedVideoEl.videoWidth > 0) {
        activeVideoEl = uploadedVideoEl;
      }
    }
  } else if (
    uploadedVideoEl &&
    params.hasUploadedVideo !== false &&
    uploadedVideoEl.readyState >= 2 &&
    uploadedVideoEl.videoWidth > 0
  ) {
    activeVideoEl = uploadedVideoEl;
  }

  let extractionFailureReason = '';
  if (!activeVideoEl && project?.youtubeVideoId) {
    const streamUrl = buildYouTubeClipStreamUrl(
      project.youtubeVideoId,
      clip.startTime || 0,
      clip.endTime || (clip.startTime || 0) + 30
    );
    if (streamUrl) {
      onProgress?.('Extracting trimmed HD clip from YouTube...');
      try {
        const probeCtrl = new AbortController();
        const probeTimer = window.setTimeout(() => probeCtrl.abort(), 24000);
        const statusUrl = streamUrl.replace('/api/youtube/clip-video', '/api/youtube/clip-status');
        const statusRes = await fetch(statusUrl, { signal: probeCtrl.signal });
        window.clearTimeout(probeTimer);
        const statusData = (await statusRes.json().catch(() => null)) as {
          available?: boolean;
          reason?: string;
        } | null;

        if (statusRes.ok && statusData?.available) {
          const tempVid = document.createElement('video');
          tempVid.playsInline = true;
          tempVid.preload = 'auto';
          tempVid.muted = false;
          tempVid.crossOrigin = 'anonymous';
          tempVid.src = streamUrl;
          await new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error('Clip video stream load timed out.')), 12000);
            tempVid.onloadeddata = () => {
              window.clearTimeout(timer);
              resolve();
            };
            tempVid.onerror = () => {
              window.clearTimeout(timer);
              reject(new Error('Clip video stream failed to decode.'));
            };
            tempVid.load();
          });
          if (tempVid.videoWidth > 0 && tempVid.readyState >= 2) {
            activeVideoEl = tempVid;
            ownedVideoEl = tempVid;
            videoStartsAtZero = true;
          }
        } else if (statusData?.reason) {
          extractionFailureReason = statusData.reason;
        }
      } catch (err) {
        extractionFailureReason = err instanceof Error ? err.message : '';
      }
    }
  }

  if (!activeVideoEl || activeVideoEl.readyState < 2 || activeVideoEl.videoWidth <= 0) {
    const detail = extractionFailureReason ? ` (${extractionFailureReason})` : '';
    throw new RealVideoRequiredError(
      `Direct server YouTube MP4 extraction is blocked for this video link${detail}. Load the raw MP4 from your device or Google Drive so your real 9:16 Gemini-cropped clip can be rendered and uploaded.`
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = 540;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable in this browser.');
  }

  const renderDurationSec = Math.min(params.maxDurationSec ?? 15, Math.max(4, effectiveDur));

  const { mimeCandidate, baseMime } = pickRecorderMimeType();
  const fps = 24;
  const videoStream = canvas.captureStream(fps);
  const combinedStream = new MediaStream([...videoStream.getVideoTracks()]);

  // WebAudio mixing bus: Video Speech Audio -> Speech Analyser -> Destination
  // + Royalty-Free Upbeat Music Buffer -> Auto-Ducking GainNode -> Destination
  let audioCtx: AudioContext | null = null;
  let capturedRealAudio = false;
  let speechAnalyser: AnalyserNode | null = null;
  let speechSampleBuf: Uint8Array<ArrayBuffer> | null = null;
  let musicDuckGain: GainNode | null = null;
  let musicSourceNode: AudioBufferSourceNode | null = null;

  const musicTrackId = clip.backgroundMusicTrackId || 'neon-pulse';
  const musicVolume = clip.backgroundMusicVolume ?? 35;
  const autoDucking = clip.autoDuckingEnabled !== false;
  const duckingDepth = clip.duckingDepthPercent ?? 75;
  const hasMusicBed = musicTrackId !== 'none' && musicVolume > 0;

  try {
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioContextCtor) {
      const candidateCtx = new AudioContextCtor();
      if (candidateCtx.state === 'suspended') {
        await Promise.race([
          candidateCtx.resume().catch(() => {}),
          new Promise<void>((r) => window.setTimeout(r, 250)),
        ]);
      }
      if (candidateCtx.state === 'running') {
        audioCtx = candidateCtx;
        const dest = audioCtx.createMediaStreamDestination();

        if (ownedVideoEl) {
          try {
            const mediaSrc = audioCtx.createMediaElementSource(ownedVideoEl);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 256;
            speechAnalyser = analyser;
            speechSampleBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
            mediaSrc.connect(analyser);
            analyser.connect(dest);
            capturedRealAudio = true;
          } catch {
            // Fall through
          }
        }

        if (hasMusicBed) {
          try {
            const musicBuffer = await renderMusicTrackBuffer(
              audioCtx.sampleRate,
              musicTrackId,
              Math.max(4, renderDurationSec + 1)
            );
            const srcNode = audioCtx.createBufferSource();
            srcNode.buffer = musicBuffer;
            srcNode.loop = true;

            const duckGain = audioCtx.createGain();
            const initialDuck = computeDuckingGain({
              musicVolume,
              autoDucking,
              speechEnergy: 0,
              captionActive: Boolean(getActiveCaption(clip.captions || [], 0)),
              duckingDepthPercent: duckingDepth,
            });
            duckGain.gain.setValueAtTime(initialDuck.effectiveGain, audioCtx.currentTime);
            srcNode.connect(duckGain);
            duckGain.connect(dest);
            srcNode.start();
            musicSourceNode = srcNode;
            musicDuckGain = duckGain;
          } catch {
            // Ignore music synthesis error
          }
        }

        if (!capturedRealAudio && !musicSourceNode) {
          const gain = audioCtx.createGain();
          gain.gain.value = 0.0001;
          const osc = audioCtx.createOscillator();
          osc.frequency.value = 220;
          osc.connect(gain);
          gain.connect(dest);
          osc.start();
        }

        const audioTrack = dest.stream.getAudioTracks()[0];
        if (audioTrack && audioTrack.readyState === 'live') {
          combinedStream.addTrack(audioTrack);
        }
      } else {
        void candidateCtx.close().catch(() => {});
      }
    }
  } catch {
    // Video-only fallback if WebAudio fails
  }

  const updateLiveDucking = (t: number, sourceOffsetSec: number) => {
    if (!audioCtx || !musicDuckGain) return;
    let rms = 0;
    if (speechAnalyser && speechSampleBuf) {
      speechAnalyser.getByteTimeDomainData(speechSampleBuf);
      let sumSq = 0;
      for (let i = 0; i < speechSampleBuf.length; i++) {
        const centered = (speechSampleBuf[i] - 128) / 128;
        sumSq += centered * centered;
      }
      rms = Math.min(1, Math.sqrt(sumSq / speechSampleBuf.length) * 4.5);
    }
    const activeCap = Boolean(
      getActiveCaption(clip.captions || [], sourceOffsetSec) ||
        getActiveCaption(clip.captions || [], t)
    );
    const isOutro = renderDurationSec - t <= 1.2 && Boolean(outroCta);
    const duck = computeDuckingGain({
      musicVolume,
      autoDucking,
      speechEnergy: rms,
      captionActive: activeCap,
      isOutro,
      duckingDepthPercent: duckingDepth,
    });
    musicDuckGain.gain.setTargetAtTime(duck.effectiveGain, audioCtx.currentTime, 0.08);
  };

  const recorderOptions: MediaRecorderOptions = {
    videoBitsPerSecond: 2_000_000,
  };
  if (mimeCandidate) {
    recorderOptions.mimeType = mimeCandidate;
  }
  const recorder = new MediaRecorder(combinedStream, recorderOptions);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  let resolveDone!: (blob: Blob) => void;
  let rejectDone!: (err: Error) => void;
  let settled = false;
  const donePromise = new Promise<Blob>((resolve, reject) => {
    resolveDone = (b) => {
      if (settled) return;
      settled = true;
      resolve(b);
    };
    rejectDone = (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    };
  });

  recorder.onstop = () => {
    resolveDone(new Blob(chunks, { type: baseMime }));
  };
  recorder.onerror = () => {
    if (chunks.length > 0) {
      resolveDone(new Blob(chunks, { type: baseMime }));
    } else {
      rejectDone(new Error('Browser video encoder failed while recording the 9:16 clip.'));
    }
  };

  // Helper to draw a single 9:16 composite frame at elapsed time `t`
  const drawCompositeFrame = (t: number) => {
    const progress = Math.min(1, Math.max(0, t / renderDurationSec));
    const timelineT = t;
    const activeCutInfo = getActiveCutAtTime(cuts, timelineT);
    const cutZoom = activeCutInfo.cut?.zoom ?? 1.04;
    const isWhipZoom =
      activeCutInfo.isTransitionFrame && activeCutInfo.cut?.transition === 'whip-zoom';
    const isFlashCut =
      activeCutInfo.isTransitionFrame && activeCutInfo.cut?.transition === 'flash';

    ctx.save();
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const rawW = activeVideoEl!.videoWidth;
    const rawH = activeVideoEl!.videoHeight;
    const sy = Math.round(rawH * edgeTrimPct);
    const sh = Math.max(1, Math.round(rawH * (1 - edgeTrimPct * 1.45)));
    const sx = 0;
    const sw = rawW;

    const spotlight = useAiSpotlight
      ? getInterpolatedSpotlightAtTime(
          clip.cropKeyframes,
          timelineT,
          cropFocalX,
          cropFocalY,
          baseZoom
        )
      : {
          focalX: cropFocalX,
          focalY: cropFocalY,
          zoom: baseZoom,
          speakerLabel: 'Focus',
          reason: '',
          activeIndex: -1,
        };

    const dynamicZoom =
      Math.max(baseZoom, spotlight.zoom) *
      cutZoom *
      (isWhipZoom ? 1.09 : 1) *
      (copyrightSafe ? 1 + activeCutInfo.cutProgress * 0.04 : 1);

    if (cropMode === 'smart-blur' || cropMode === 'split-commentary') {
      ctx.save();
      ctx.filter = 'blur(26px) brightness(0.42) saturate(1.18)';
      const bgRect = computeCropRect({
        sourceWidth: sw,
        sourceHeight: sh,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        mode: 'center-fill',
        focalX: spotlight.focalX,
        focalY: spotlight.focalY,
        zoom: 1.15,
      });
      ctx.drawImage(activeVideoEl!, sx, sy, sw, sh, bgRect.dx, bgRect.dy, bgRect.dw, bgRect.dh);
      ctx.restore();
    }

    ctx.save();
    if (lutFilter !== 'none') ctx.filter = lutFilter;
    const rect = computeCropRect({
      sourceWidth: sw,
      sourceHeight: sh,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      mode: cropMode,
      focalX: spotlight.focalX,
      focalY: spotlight.focalY,
      zoom: dynamicZoom,
    });

    if (cropMode === 'smart-blur') {
      const framePad = 14;
      const boxX = Math.max(framePad, rect.dx);
      const boxW = Math.min(canvas.width - framePad * 2, rect.dw);
      const boxH = Math.min(canvas.height * 0.54, rect.dh);
      const boxY = Math.round((canvas.height - boxH) * 0.44);

      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 18);
      ctx.clip();
      ctx.drawImage(activeVideoEl!, sx, sy, sw, sh, boxX, boxY, boxW, boxH);
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 18);
      ctx.stroke();
      ctx.restore();
    } else if (cropMode === 'split-commentary') {
      ctx.beginPath();
      ctx.rect(0, Math.round(canvas.height * 0.08), canvas.width, Math.round(canvas.height * 0.52));
      ctx.clip();
      ctx.drawImage(activeVideoEl!, sx, sy, sw, sh, rect.dx, rect.dy, rect.dw, rect.dh);
      ctx.restore();

      const stageGrad = ctx.createLinearGradient(0, canvas.height * 0.56, 0, canvas.height);
      stageGrad.addColorStop(0, 'rgba(9,9,11,0.45)');
      stageGrad.addColorStop(0.2, '#09090b');
      stageGrad.addColorStop(1, '#120f1f');
      ctx.fillStyle = stageGrad;
      ctx.fillRect(0, canvas.height * 0.56, canvas.width, canvas.height * 0.44);
    } else {
      ctx.drawImage(activeVideoEl!, sx, sy, sw, sh, rect.dx, rect.dy, rect.dw, rect.dh);
      ctx.restore();
    }

    if (isFlashCut) {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const grad = ctx.createLinearGradient(0, canvas.height * 0.52, 0, canvas.height);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.84)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, canvas.height * 0.52, canvas.width, canvas.height * 0.48);

    const hookText = (clip.hookOverlay || clip.title || '').trim();
    if (hookText && (t <= 3.2 || cropMode === 'smart-blur')) {
      ctx.fillStyle = '#7c3aed';
      ctx.beginPath();
      ctx.roundRect(36, 72, canvas.width - 72, 66, 14);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 21px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(hookText.toUpperCase().slice(0, 34), canvas.width / 2, 105);
    }

    const isOutro = renderDurationSec - t <= 1.2 && Boolean(outroCta);
    if (isOutro) {
      ctx.fillStyle = 'rgba(16, 185, 129, 0.92)';
      ctx.beginPath();
      ctx.roundRect(48, Math.round(canvas.height * 0.68), canvas.width - 96, 62, 16);
      ctx.fill();
      ctx.fillStyle = '#052e16';
      ctx.font = '800 22px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(outroCta.slice(0, 34), canvas.width / 2, Math.round(canvas.height * 0.68) + 31);
    } else {
      const seg =
        getActiveCaption(clip.captions || [], activeCutInfo.sourceOffsetSec) ||
        getActiveCaption(clip.captions || [], t);
      if (seg && seg.text) {
        const yPos = Math.round(((clip.captionYPosition || 72) / 100) * canvas.height);
        const fontPx = Math.max(22, Math.round((clip.captionFontSize || 28) * 1.05));
        ctx.font = `800 ${fontPx}px "Plus Jakarta Sans", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lines = wrapTextLines(ctx, seg.text, canvas.width - 72, 2);
        lines.forEach((line, li) => {
          const lineY = yPos + (li - (lines.length - 1) / 2) * (fontPx + 10);
          ctx.lineWidth = 7;
          ctx.strokeStyle = 'rgba(0,0,0,0.95)';
          ctx.strokeText(line, canvas.width / 2, lineY);
          ctx.fillStyle =
            clip.captionStyle === 'neon-cyan'
              ? '#67e8f9'
              : clip.captionStyle === 'viral-karaoke'
                ? '#34d399'
                : clip.captionStyle === 'minimal-white'
                  ? '#ffffff'
                  : '#fde047';
          ctx.fillText(line, canvas.width / 2, lineY);
        });
      }
    }

    if (copyrightSafe) {
      ctx.fillStyle = 'rgba(9,9,11,0.72)';
      ctx.beginPath();
      ctx.roundRect(24, canvas.height - 62, 240, 34, 8);
      ctx.fill();
      ctx.fillStyle = 'rgba(228,228,231,0.9)';
      ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`@${creatorHandle} · Original Cut`, 36, canvas.height - 45);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, canvas.height - 6, canvas.width, 6);
    ctx.fillStyle = '#8b5cf6';
    ctx.fillRect(0, canvas.height - 6, canvas.width * progress, 6);

    ctx.restore();
    return activeCutInfo;
  };

  onProgress?.(`Step 1/3 · Rendering real 9:16 cropped video${capturedRealAudio ? ' + audio' : ''}...`);

  recorder.start(250);
  const renderStartedAt = Date.now();

  try {
    // Smooth real-time playback so real MP4 footage + real audio stay in crisp lip-sync
    const vidDur = Number.isFinite(activeVideoEl.duration) ? activeVideoEl.duration : 0;
    const baseOffset =
      videoStartsAtZero || (vidDur > 0 && vidDur <= (clip.startTime || 0) + 2)
        ? 0
        : clip.startTime || 0;
    const firstCut = getActiveCutAtTime(cuts, 0);
    const startTarget = baseOffset + firstCut.sourceOffsetSec;
    const maxDur =
      Number.isFinite(activeVideoEl.duration) && activeVideoEl.duration > 0
        ? Math.max(0, activeVideoEl.duration - 0.1)
        : startTarget;
    activeVideoEl.currentTime = Math.max(0, Math.min(maxDur, startTarget));
    activeVideoEl.playbackRate = clip.copyrightAudioMode === 'tempo-shift' ? 1.04 : 1.0;
    if (!capturedRealAudio) activeVideoEl.muted = true;
    await activeVideoEl.play().catch(() => {});

    const loopStart = Date.now();
    let lastReportedSec = -1;
    let lastCutId = firstCut.cut?.id || '';
    const maxWallMs = renderDurationSec * 1000 + 8000;

    while (true) {
      const elapsedMs = Date.now() - loopStart;
      const t = elapsedMs / 1000;
      if (t >= renderDurationSec || Date.now() - renderStartedAt > maxWallMs) break;

      const cutInfo = drawCompositeFrame(t);
      updateLiveDucking(t, cutInfo.sourceOffsetSec);
      if (cutInfo.cut && cutInfo.cut.id !== lastCutId) {
        lastCutId = cutInfo.cut.id;
        const expectedSrc = baseOffset + cutInfo.sourceOffsetSec;
        if (Math.abs(activeVideoEl.currentTime - expectedSrc) > 0.75) {
          const clamped = Math.max(0, Math.min(maxDur, expectedSrc));
          activeVideoEl.currentTime = clamped;
        }
      }

      const wholeSec = Math.floor(t);
      if (wholeSec !== lastReportedSec) {
        lastReportedSec = wholeSec;
        const pct = Math.min(99, Math.round((t / renderDurationSec) * 100));
        onProgress?.(
          `Step 1/3 · Rendering real 9:16 video${capturedRealAudio || hasMusicBed ? ' + ducked audio' : ''} (${pct}%)...`
        );
      }

      await new Promise((r) => window.setTimeout(r, Math.round(1000 / fps)));
    }
    activeVideoEl.pause();
  } finally {
    if (recorder.state === 'recording') {
      try {
        recorder.requestData();
      } catch {
        // ignore
      }
      try {
        recorder.stop();
      } catch {
        resolveDone(new Blob(chunks, { type: baseMime }));
      }
    } else {
      resolveDone(new Blob(chunks, { type: baseMime }));
    }

    window.setTimeout(() => {
      resolveDone(new Blob(chunks, { type: baseMime }));
    }, 3000);

    if (musicSourceNode) {
      try {
        musicSourceNode.stop();
      } catch {
        // ignore
      }
    }
    for (const track of combinedStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    for (const track of videoStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
    }
    if (ownedVideoEl) {
      ownedVideoEl.pause();
      ownedVideoEl.removeAttribute('src');
      ownedVideoEl.load();
    }
  }

  const rawBlob = await donePromise;
  if (!rawBlob || rawBlob.size < 100) {
    throw new Error('Browser video renderer produced an empty clip. Please retry or use Chrome/Edge.');
  }

  const finalVideo = params.skipMp4Transcode
    ? { blob: rawBlob, mimeType: baseMime }
    : await transcodeVideoToMp4(rawBlob, onProgress);

  const base64 = await blobToBase64(finalVideo.blob);
  return {
    blob: finalVideo.blob,
    base64,
    mimeType: finalVideo.mimeType,
    durationSec: renderDurationSec,
    sourceKind: 'real-mp4',
  };
}
