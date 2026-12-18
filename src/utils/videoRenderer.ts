import type { GeneratedClip, VideoProject } from '../types/studio';
import {
  buildDefaultCutList,
  SOURCE_REQUIRED,
  sourceRangeError,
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
import type { RenderProgressEvent } from './renderProgress';
import { tryRenderClipViaColabGpu } from './colabClient';

export interface RenderedShortVideo {
  blob: Blob;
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
 * real video footage (local or Google Drive video)
 * with Gemini AI Speaker Spotlight crop, multi-cut zooms, Color LUT, karaoke captions,
 * and auto-ducked background music. Never substitutes synthetic Studio Canvas cards.
 */
export async function renderVerticalShortVideo(params: {
  clip: GeneratedClip;
  project?: VideoProject | null;
  uploadedVideoEl?: HTMLVideoElement | null;
  sourceVideoUrl?: string | null;
  driveSourceFileId?: string;
  driveSourceFileName?: string;
  hasUploadedVideo?: boolean;
  videoStartsAtClipStart?: boolean;
  maxDurationSec?: number;
  skipMp4Transcode?: boolean;
  signal?: AbortSignal;
  onProgress?: (stage: string) => void;
  onProgressEvent?: (ev: RenderProgressEvent) => void;
  onWarning?: (warning: string) => void;
}): Promise<RenderedShortVideo> {
  const { clip, project, uploadedVideoEl, signal, onProgress, onProgressEvent } = params;
  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw new DOMException('Render cancelled.', 'AbortError');
    }
  };
  throwIfAborted();

  const resolvedSourceUrl =
    params.sourceVideoUrl ||
    (uploadedVideoEl && params.hasUploadedVideo !== false && uploadedVideoEl.currentSrc
      ? uploadedVideoEl.currentSrc
      : '');

  try {
    const colabResult = await tryRenderClipViaColabGpu({
      clip,
      project,
      sourceVideoUrl: resolvedSourceUrl || undefined,
      driveSourceFileId: params.driveSourceFileId,
      driveSourceFileName: params.driveSourceFileName,
      signal,
      onProgress,
      onProgressEvent,
    });
    if (colabResult) {
      return {
        blob: colabResult.blob,
        mimeType: colabResult.mimeType,
        durationSec: colabResult.durationSec,
        sourceKind: 'real-mp4',
      };
    }
  } catch (colabErr) {
    if (signal?.aborted || (colabErr instanceof DOMException && colabErr.name === 'AbortError')) {
      throw colabErr;
    }
    console.warn('Colab GPU bridge fallback to browser renderer:', colabErr);
    onProgress?.('Colab GPU unavailable mid-job; continuing in browser renderer…');
    onProgressEvent?.({
      phase: 'preparing',
      phasePercent: 10,
      stageLabel: 'Switching to browser renderer…',
      detailText: 'Colab GPU unavailable mid-job; continuing directly in browser.',
      resetMonotonic: true,
      engineLabel: 'Browser 9:16 Renderer',
    });
  }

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
  const videoStartsAtZero = Boolean(params.videoStartsAtClipStart);
  let ownedVideoEl: HTMLVideoElement | null = null;

  const sourceVideoSrc =
    params.sourceVideoUrl ||
    (uploadedVideoEl && params.hasUploadedVideo !== false && uploadedVideoEl.currentSrc
      ? uploadedVideoEl.currentSrc
      : '');

  if (sourceVideoSrc) {
    onProgressEvent?.({
      phase: 'preparing',
      phasePercent: 35,
      stageLabel: 'Decoding source video stream…',
      detailText: 'Checking video dimensions, duration, and audio tracks.',
      clipCurrentSec: 0,
      clipDurationSec: effectiveDur,
    });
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
    } catch (error) {
      throw new RealVideoRequiredError(
        error instanceof Error && error.message.includes('timed out')
          ? 'Source video loading timed out. Reattach the original file and retry.'
          : 'Cannot decode the attached video. Reattach the original as an H.264 MP4.'
      );
    }
  }

  if (!activeVideoEl || activeVideoEl.readyState < 2 || activeVideoEl.videoWidth <= 0) {
    throw new RealVideoRequiredError(sourceVideoSrc ? 'The file has no decodable video track.' : SOURCE_REQUIRED);
  }
  const baseOffset = videoStartsAtZero ? 0 : clip.startTime || 0;
  const rangeError = sourceRangeError(activeVideoEl.duration, baseOffset, cuts);
  if (rangeError) {
    activeVideoEl.removeAttribute('src');
    activeVideoEl.load();
    throw new RealVideoRequiredError(rangeError);
  }
  throwIfAborted();
  onProgressEvent?.({
    phase: 'preparing',
    phasePercent: 85,
    stageLabel: 'Initializing 9:16 compositor & audio ducking…',
    detailText: 'Preparing Gemini Speaker Spotlight framing and WebAudio track mixer.',
    clipCurrentSec: 0,
    clipDurationSec: effectiveDur,
  });

  const canvas = document.createElement('canvas');
  canvas.width = 540;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable in this browser.');
  }
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = 135;
  blurCanvas.height = 240;
  const blurCtx = blurCanvas.getContext('2d');

  const renderDurationSec = Math.min(params.maxDurationSec ?? effectiveDur, effectiveDur);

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
  let keepAliveOsc: OscillatorNode | null = null;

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

        if (ownedVideoEl && clip.copyrightAudioMode !== 'safe-muted') {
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
          keepAliveOsc = osc;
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

  const playbackRate = clip.copyrightAudioMode === 'tempo-shift' ? 1.04 : 1.0;
  const outputDurationSec = Number((renderDurationSec / playbackRate).toFixed(2));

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
    const scaledT = t * playbackRate;
    const activeCap = Boolean(
      getActiveCaption(clip.captions || [], sourceOffsetSec) ||
        getActiveCaption(clip.captions || [], scaledT)
    );
    const isOutro = outputDurationSec - t <= 1.2 && Boolean(outroCta);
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

  // Helper to draw a single 9:16 composite frame at wall-clock elapsed time `t`
  const drawCompositeFrame = (t: number) => {
    const progress = Math.min(1, Math.max(0, t / Math.max(0.1, outputDurationSec)));
    const timelineT = Math.min(renderDurationSec, t * playbackRate);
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
      if (blurCtx) {
        const scaleX = blurCanvas.width / canvas.width;
        const scaleY = blurCanvas.height / canvas.height;
        blurCtx.clearRect(0, 0, blurCanvas.width, blurCanvas.height);
        blurCtx.save();
        blurCtx.filter = 'blur(7px) brightness(0.42) saturate(1.18)';
        blurCtx.drawImage(
          activeVideoEl!,
          sx,
          sy,
          sw,
          sh,
          bgRect.dx * scaleX,
          bgRect.dy * scaleY,
          bgRect.dw * scaleX,
          bgRect.dh * scaleY
        );
        blurCtx.restore();
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(blurCanvas, 0, 0, canvas.width, canvas.height);
        ctx.restore();
      } else {
        ctx.save();
        ctx.filter = 'blur(26px) brightness(0.42) saturate(1.18)';
        ctx.drawImage(activeVideoEl!, sx, sy, sw, sh, bgRect.dx, bgRect.dy, bgRect.dw, bgRect.dh);
        ctx.restore();
      }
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
      const maxBoxW = Math.max(1, canvas.width - framePad * 2);
      const maxBoxH = Math.max(1, Math.round(canvas.height * 0.54));
      const boxScale = Math.min(1, maxBoxW / Math.max(1, rect.dw), maxBoxH / Math.max(1, rect.dh));
      const boxW = Math.max(1, Math.round(rect.dw * boxScale));
      const boxH = Math.max(1, Math.round(rect.dh * boxScale));
      const boxX = Math.round((canvas.width - boxW) / 2);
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

    const isOutro = outputDurationSec - t <= 1.2 && Boolean(outroCta);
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
        getActiveCaption(clip.captions || [], timelineT);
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

  drawCompositeFrame(0);
  onProgress?.(`Step 1/3 · Rendering real 9:16 cropped video${capturedRealAudio ? ' + audio' : ''}...`);
  onProgressEvent?.({
    phase: 'rendering',
    phasePercent: 1,
    stageLabel: `Rendering 9:16 frames${capturedRealAudio || hasMusicBed ? ' + ducked audio' : ''}`,
    detailText: `${outputDurationSec.toFixed(1)}s vertical export · Gemini Speaker Spotlight active`,
    clipCurrentSec: 0,
    clipDurationSec: outputDurationSec,
  });

  recorder.start(250);
  let rawBlob: Blob | null = null;

  try {
    throwIfAborted();
    // Smooth real-time playback so real MP4 footage + real audio stay in crisp lip-sync
    const firstCut = getActiveCutAtTime(cuts, 0);
    const startTarget = baseOffset + firstCut.sourceOffsetSec;
    const maxDur =
      Number.isFinite(activeVideoEl.duration) && activeVideoEl.duration > 0
        ? Math.max(0, activeVideoEl.duration - 0.1)
        : startTarget;
    activeVideoEl.currentTime = Math.max(0, Math.min(maxDur, startTarget));
    activeVideoEl.playbackRate = playbackRate;
    if (!capturedRealAudio || clip.copyrightAudioMode === 'safe-muted') {
      activeVideoEl.muted = true;
    }
    await activeVideoEl.play().catch(() => {
      throw new Error('Playback failed. Check the original file and allow video playback before retrying.');
    });
    // Allow MediaRecorder & captureStream one beat to lock onto the active surface
    await new Promise((r) => window.setTimeout(r, 80));
    drawCompositeFrame(0);

    const renderStartedAt = Date.now();
    const loopStart = Date.now();
    let lastReportedBucket = -1;
    let lastCutId = firstCut.cut?.id || '';
    const maxWallMs = outputDurationSec * 1000 + 8000;

    while (true) {
      throwIfAborted();
      const elapsedMs = Date.now() - loopStart;
      const t = elapsedMs / 1000;
      if (t >= outputDurationSec || Date.now() - renderStartedAt > maxWallMs) break;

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

      // Report smooth 250ms buckets so animated progress bar + ETA tick fluidly
      const bucket = Math.floor(t * 4);
      if (bucket !== lastReportedBucket) {
        lastReportedBucket = bucket;
        const pct = Math.min(99, Math.max(1, Math.round((t / Math.max(0.1, outputDurationSec)) * 100)));
        const activeLabel = cutInfo.cut?.label ? ` · ${cutInfo.cut.label}` : '';
        onProgress?.(
          `Step 1/3 · Rendering real 9:16 video${capturedRealAudio || hasMusicBed ? ' + ducked audio' : ''} (${pct}%)...`
        );
        onProgressEvent?.({
          phase: 'rendering',
          phasePercent: pct,
          stageLabel: `Rendering 9:16 video${capturedRealAudio || hasMusicBed ? ' + ducked audio' : ''}`,
          detailText: `Capturing frame ${Math.min(outputDurationSec, t).toFixed(1)}s / ${outputDurationSec.toFixed(1)}s${activeLabel}`,
          clipCurrentSec: Math.min(outputDurationSec, t),
          clipDurationSec: outputDurationSec,
        });
      }

      await new Promise((r) => window.setTimeout(r, Math.round(1000 / fps)));
    }
    activeVideoEl.pause();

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

    const stopTimer = window.setTimeout(() => {
      resolveDone(new Blob(chunks, { type: baseMime }));
    }, 3000);
    rawBlob = await donePromise;
    window.clearTimeout(stopTimer);
  } finally {
    if (recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    resolveDone(new Blob(chunks, { type: baseMime }));

    if (musicSourceNode) {
      try {
        musicSourceNode.stop();
      } catch {
        // ignore
      }
    }
    if (keepAliveOsc) {
      try {
        keepAliveOsc.stop();
        keepAliveOsc.disconnect();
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

  throwIfAborted();
  if (!rawBlob || rawBlob.size < 100) {
    throw new Error('Browser video renderer produced an empty clip. Please retry or use Chrome/Edge.');
  }
  throwIfAborted();

  onProgressEvent?.({
    phase: 'rendering',
    phasePercent: 100,
    stageLabel: 'Captured all 9:16 video frames',
    detailText: 'Handing off to H.264 MP4 encoder…',
    clipCurrentSec: outputDurationSec,
    clipDurationSec: outputDurationSec,
  });

  const finalVideo = params.skipMp4Transcode
    ? { blob: rawBlob, mimeType: baseMime }
    : await transcodeVideoToMp4(rawBlob, onProgress, onProgressEvent, signal, params.onWarning);

  throwIfAborted();

  return {
    blob: finalVideo.blob,
    mimeType: finalVideo.mimeType,
    durationSec: outputDurationSec,
    sourceKind: 'real-mp4',
  };
}
