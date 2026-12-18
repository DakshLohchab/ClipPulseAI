// src/utils/resumableUpload.ts
var CHUNK_BYTES = 1024 * 1024;
var DRIVE_CHUNK_BYTES = 2 * 1024 * 1024;
function validUploadRange(range, length, maxChunkBytes = CHUNK_BYTES) {
  const match = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(range);
  if (!match || !Number.isSafeInteger(+match[3]) || +match[3] < 1) return false;
  if (!match[1]) return length === 0;
  const start = +match[1], end = +match[2], total = +match[3];
  return start <= end && end < total && end - start + 1 === length && (length === maxChunkBytes || length <= maxChunkBytes && end + 1 === total);
}
function confirmedBytes(range) {
  if (!range) return 0;
  const match = /^bytes=0-(\d+)$/i.exec(range);
  if (!match || !Number.isSafeInteger(+match[1] + 1)) throw new Error("Invalid upload acknowledgement.");
  return +match[1] + 1;
}

// server.ts
import "dotenv/config";
import express from "express";
import http from "http";
import crypto from "crypto";
import dns from "dns/promises";
import path from "path";
import fs from "fs";
import os from "os";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";

// src/utils/n8nBridge.ts
function isAllowedDriveUploadUrl(candidate) {
  if (!candidate || !candidate.startsWith("https://www.googleapis.com/upload/drive/")) {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" && parsed.hostname === "www.googleapis.com" && !parsed.username && !parsed.password && !parsed.port && parsed.pathname.startsWith("/upload/drive/");
  } catch {
    return false;
  }
}
function isBlockedIpAddress(rawHost) {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host.includes(":")) {
    const compact = host.replace(/^0+:0+:0+:0+:0+:0+:0+:/, "::");
    if (host === "::" || host === "::1" || compact === "::1" || compact === "::0" || /^0(:0)*$/.test(host)) {
      return true;
    }
    if (host.startsWith("::ffff:") || host.startsWith("0:0:0:0:0:ffff:")) {
      const tail = host.split(":").slice(-2);
      const lastPart = host.slice(host.lastIndexOf(":") + 1);
      if (lastPart.includes(".") && isBlockedIpAddress(lastPart)) {
        return true;
      }
      if (tail.length === 2 && /^[0-9a-f]{1,4}$/i.test(tail[0]) && /^[0-9a-f]{1,4}$/i.test(tail[1])) {
        const hi = parseInt(tail[0], 16);
        const lo = parseInt(tail[1], 16);
        const v4 = `${hi >> 8 & 255}.${hi & 255}.${lo >> 8 & 255}.${lo & 255}`;
        return isBlockedIpAddress(v4);
      }
      return true;
    }
    if (/^f[cd][0-9a-f]{2}:/i.test(host) || /^f[cd][0-9a-f]{0,2}:/i.test(host)) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(host)) return true;
    if (/^ff[0-9a-f]{2}:/i.test(host)) return true;
    return false;
  }
  return false;
}
function validateN8nWebhookUrl(rawUrl, options = {}) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { valid: false, error: "n8n Webhook URL is required." };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "Enter a valid https:// n8n webhook URL." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: "Webhook URL must not contain embedded credentials." };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isProd = Boolean(options.isProd);
  const isExplicitLocalhost = host === "localhost";
  if (isExplicitLocalhost) {
    if (isProd) {
      return { valid: false, error: "Localhost webhook URLs are not allowed in production." };
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { valid: false, error: "Webhook URL must use https:// (or http://localhost in development)." };
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: "Webhook URL must start with https://." };
  }
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal" || isBlockedIpAddress(host)) {
    return { valid: false, error: "Private, loopback, and internal webhook addresses are blocked." };
  }
  return { valid: true, normalizedUrl: parsed.toString() };
}
function buildN8nWebhookPayload(params) {
  const privacy = params.privacyStatus === "private" || params.privacyStatus === "unlisted" || params.privacyStatus === "public" ? params.privacyStatus : "public";
  const mappedClips = (Array.isArray(params.clips) ? params.clips : []).map(
    (clip) => ({
      title: String(clip.title || "Untitled Short #Shorts").trim(),
      description: String(clip.description || ""),
      hashtags: Array.isArray(clip.hashtags) ? clip.hashtags.map((t) => String(t || "").trim()).filter(Boolean) : ["#Shorts"],
      startTime: Number(clip.startTime) || 0,
      endTime: Number(clip.endTime) || 30,
      hookOverlay: String(clip.hookOverlay || ""),
      captions: Array.isArray(clip.captions) ? clip.captions.map((c) => ({
        start: Number(c.start) || 0,
        end: Number(c.end) || 0,
        text: String(c.text || ""),
        ...c.highlightWord ? { highlightWord: String(c.highlightWord) } : {}
      })) : []
    })
  );
  return {
    youtubeUrl: String(params.project?.youtubeUrl || ""),
    videoId: String(params.project?.youtubeVideoId || ""),
    title: String(params.project?.title || mappedClips[0]?.title || "ClipPulse AI Project"),
    privacyStatus: privacy,
    clips: mappedClips
  };
}

// src/utils/colabMcpBridge.ts
var MCP_PROTOCOL_VERSION = "2025-03-26";
var COLAB_WORKER_TTL_MS = 35e3;
var MAX_COLAB_RELAY_BYTES = 140 * 1024 * 1024;
var MCP_TOOL_DEFINITIONS = [
  {
    name: "colab_get_gpu_status",
    description: "Returns live hardware telemetry, NVENC availability, Google Drive mount state, and queue metrics for the paired Google Colab GPU worker.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Optional bridge pairing session ID." }
      }
    }
  },
  {
    name: "colab_list_jobs",
    description: "Lists active, queued, and recently completed 9:16 video rendering jobs for the paired Colab GPU session.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Maximum jobs to return (1-25)." }
      }
    }
  },
  {
    name: "colab_enqueue_render",
    description: "Queues a 1080x1920 9:16 Short rendering job with speaker-spotlight crop keyframes, LUT color grading, captions, and background music ducking for the Colab GPU worker.",
    inputSchema: {
      type: "object",
      properties: {
        clipId: { type: "string", description: "Clip ID from ClipPulse Studio." },
        clipTitle: { type: "string", description: "Output title for the 9:16 Short." },
        startTime: { type: "number", description: "Clip start timestamp in seconds." },
        endTime: { type: "number", description: "Clip end timestamp in seconds." },
        cropMode: {
          type: "string",
          description: "9:16 framing layout: center-fill, smart-blur, or split-commentary."
        },
        driveSourceFileId: {
          type: "string",
          description: "Optional Google Drive file ID to read directly inside Colab."
        }
      },
      required: ["clipId", "clipTitle"]
    }
  },
  {
    name: "colab_claim_next_job",
    description: "Claims the next queued 9:16 video rendering job for the connected Google Colab GPU worker and returns full render specs and source URI.",
    inputSchema: {
      type: "object",
      properties: {
        gpuName: { type: "string", description: "Detected NVIDIA GPU name in Colab." },
        nvencAvailable: { type: "boolean", description: "Whether h264_nvenc is ready." }
      }
    }
  },
  {
    name: "colab_report_progress",
    description: "Updates progress percentage, current pipeline phase, and GPU encoder label for a claimed Colab render job.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Active Colab render job ID." },
        status: {
          type: "string",
          description: "Job state: claimed, rendering, encoding, completed, or failed."
        },
        progressPercent: { type: "number", description: "0-100 progress within job." },
        stageLabel: { type: "string", description: "Human-readable stage summary." },
        detailText: { type: "string", description: "Optional encoder telemetry details." },
        encoderUsed: { type: "string", description: "Video encoder used (e.g. h264_nvenc)." },
        error: { type: "string", description: "Error message when status is failed." }
      },
      required: ["jobId", "status"]
    }
  },
  {
    name: "colab_get_job_result",
    description: "Inspects completion status, encoded MP4 size, encoder telemetry, and artifact URL for a Colab render job.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Target Colab render job ID." }
      },
      required: ["jobId"]
    }
  }
];
function isColabWorkerOnline(lastHeartbeatAt, nowMs = Date.now(), ttlMs = COLAB_WORKER_TTL_MS) {
  if (!lastHeartbeatAt) return false;
  const parsed = Date.parse(lastHeartbeatAt);
  if (!Number.isFinite(parsed)) return false;
  const age = nowMs - parsed;
  return age >= -5e3 && age <= ttlMs;
}
function isValidColabIdentifier(value, minLen = 8, maxLen = 64) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return false;
  return /^[a-zA-Z0-9_-]+$/.test(trimmed);
}
function clampNum(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}
function safeCleanText(value, maxLen, fallback = "") {
  if (typeof value !== "string") return fallback;
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}
function sanitizeColabJobSpec(raw) {
  const clip = raw.clip || {};
  const rawStart = clampNum(raw.startTime ?? clip.startTime, 0, 14400, 0);
  const rawEndInput = raw.endTime ?? clip.endTime;
  const rawEnd = clampNum(rawEndInput, rawStart + 2, rawStart + 180, rawStart + 28);
  const durationSec = Math.max(2, Math.min(180, Number((rawEnd - rawStart).toFixed(2))));
  const rawCropMode = String(raw.cropMode || clip.cropMode || "center-fill").toLowerCase();
  const cropMode = rawCropMode === "smart-blur" || rawCropMode === "split-commentary" || rawCropMode === "center-fill" ? rawCropMode : "center-fill";
  const rawKeyframes = Array.isArray(raw.cropKeyframes) ? raw.cropKeyframes : Array.isArray(clip.cropKeyframes) ? clip.cropKeyframes : [];
  const cropKeyframes = rawKeyframes.slice(0, 16).map((kf) => ({
    time: Number(clampNum(kf?.time, 0, durationSec, 0).toFixed(2)),
    focalX: Math.round(clampNum(kf?.focalX, 5, 95, 50)),
    focalY: Math.round(clampNum(kf?.focalY, 10, 80, 40)),
    zoom: Number(clampNum(kf?.zoom, 1, 1.5, 1.04).toFixed(2)),
    speakerLabel: safeCleanText(kf?.speakerLabel, 32) || void 0
  })).sort((a, b) => a.time - b.time);
  const rawCaptions = Array.isArray(raw.captions) ? raw.captions : Array.isArray(clip.captions) ? clip.captions : [];
  const captions = rawCaptions.slice(0, 60).map((c, idx) => {
    const cStart = clampNum(c?.start, 0, durationSec, idx * 2);
    const cEnd = clampNum(c?.end, cStart + 0.3, durationSec + 0.5, cStart + 2);
    return {
      start: Number(cStart.toFixed(2)),
      end: Number(cEnd.toFixed(2)),
      text: safeCleanText(c?.text, 120),
      highlightWord: safeCleanText(c?.highlightWord, 32) || void 0
    };
  }).filter((c) => c.text.length > 0);
  const clipTitle = safeCleanText(raw.clipTitle ?? clip.title, 100, "ClipPulse 9x16 Short");
  const slug = clipTitle.replace(/#shorts/gi, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 36);
  const clipId = safeCleanText(raw.clipId ?? clip.id, 64, `clip_${Date.now().toString(36)}`);
  const driveSourceFileIdRaw = safeCleanText(raw.driveSourceFileId, 96);
  const driveSourceFileId = driveSourceFileIdRaw && /^[a-zA-Z0-9_-]{8,96}$/.test(driveSourceFileIdRaw) ? driveSourceFileIdRaw : void 0;
  return {
    clipId,
    clipTitle,
    projectId: safeCleanText(raw.projectId ?? clip.projectId, 64, "proj_default"),
    startTime: Number(rawStart.toFixed(2)),
    endTime: Number((rawStart + durationSec).toFixed(2)),
    durationSec,
    width: 1080,
    height: 1920,
    fps: Math.round(clampNum(raw.fps, 24, 60, 30)),
    cropMode,
    cropFocalX: Math.round(clampNum(raw.cropFocalX ?? clip.cropFocalX, 5, 95, 50)),
    cropFocalY: Math.round(clampNum(raw.cropFocalY ?? clip.cropFocalY, 10, 80, 42)),
    cropZoom: Number(clampNum(raw.cropZoom ?? clip.cropZoom, 1, 1.5, 1).toFixed(2)),
    aiSpotlightTracking: raw.aiSpotlightTracking ?? clip.aiSpotlightTracking !== false,
    cropKeyframes,
    topEdgeTrimPercent: Math.round(
      clampNum(raw.topEdgeTrimPercent ?? clip.topEdgeTrimPercent, 0, 25, 14)
    ),
    stripSourceTitles: raw.stripSourceTitles ?? clip.stripSourceTitles !== false,
    colorGrade: safeCleanText(raw.colorGrade ?? clip.colorGrade, 32, "natural-clean"),
    copyrightSafe: raw.copyrightSafe ?? clip.copyrightSafe !== false,
    hookOverlay: safeCleanText(raw.hookOverlay ?? clip.hookOverlay, 80),
    outroCta: safeCleanText(raw.outroCta ?? clip.outroCta, 80),
    creatorHandle: safeCleanText(raw.creatorHandle ?? clip.creatorHandle, 40, "clippulse"),
    captionStyle: safeCleanText(raw.captionStyle ?? clip.captionStyle, 32, "bold-yellow"),
    captionFontSize: Math.round(
      clampNum(raw.captionFontSize ?? clip.captionFontSize, 18, 48, 28)
    ),
    captionYPosition: Math.round(
      clampNum(raw.captionYPosition ?? clip.captionYPosition, 20, 88, 72)
    ),
    captions,
    backgroundMusicTrackId: safeCleanText(
      raw.backgroundMusicTrackId ?? clip.backgroundMusicTrackId,
      40,
      "none"
    ),
    backgroundMusicVolume: Math.round(
      clampNum(raw.backgroundMusicVolume ?? clip.backgroundMusicVolume, 0, 100, 28)
    ),
    autoDuckingEnabled: raw.autoDuckingEnabled ?? clip.autoDuckingEnabled !== false,
    duckingDepthPercent: Math.round(
      clampNum(raw.duckingDepthPercent ?? clip.duckingDepthPercent, 0, 95, 68)
    ),
    driveSourceFileId,
    driveSourceFileName: safeCleanText(raw.driveSourceFileName, 120) || void 0,
    outputFileName: `ClipPulse_${slug || clipId}_9x16_GPU.mp4`
  };
}
function validateJsonRpcRequest(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      ok: false,
      id: null,
      code: -32600,
      message: "Invalid JSON-RPC 2.0 request object."
    };
  }
  const obj = payload;
  const id = typeof obj.id === "string" || typeof obj.id === "number" || obj.id === null ? obj.id : null;
  if (obj.jsonrpc !== "2.0" || typeof obj.method !== "string" || !obj.method.trim()) {
    return {
      ok: false,
      id,
      code: -32600,
      message: 'Request must specify jsonrpc: "2.0" and a non-empty method.'
    };
  }
  const params = obj.params && typeof obj.params === "object" && !Array.isArray(obj.params) ? obj.params : {};
  return {
    ok: true,
    req: {
      jsonrpc: "2.0",
      id,
      method: obj.method.trim(),
      params
    }
  };
}

// server.ts
import {
  GoogleGenAI,
  MediaProcessing,
  Modality,
  ThinkingLevel,
  Type
} from "@google/genai";

// src/utils/studioLogic.ts
var YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
function parseYouTubeUrl(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: "Please paste a YouTube video URL to continue."
    };
  }
  let parsed;
  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    parsed = new URL(withProtocol);
  } catch {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: "That does not look like a valid URL. Use a youtube.com/watch?v=, youtu.be/, or youtube.com/live/ link."
    };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: "Only http:// and https:// YouTube links are supported."
    };
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let videoId = null;
  if (host === "youtu.be") {
    const segments = parsed.pathname.split("/").filter(Boolean);
    videoId = segments[0] ?? null;
  } else if (host === "youtube.com" || host === "m.youtube.com") {
    if (parsed.pathname === "/watch") {
      videoId = parsed.searchParams.get("v");
    } else if (parsed.pathname.startsWith("/live/") || parsed.pathname.startsWith("/shorts/") || parsed.pathname.startsWith("/embed/")) {
      const segments = parsed.pathname.split("/").filter(Boolean);
      videoId = segments[1] ?? null;
    }
  } else {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: "Unsupported host. Please enter a YouTube URL (youtube.com/watch?v=, youtu.be/, or youtube.com/live/)."
    };
  }
  if (!videoId || !YOUTUBE_ID_REGEX.test(videoId)) {
    return {
      valid: false,
      videoId: null,
      canonicalUrl: null,
      error: "Could not extract an 11-character YouTube video ID from that link."
    };
  }
  return {
    valid: true,
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`
  };
}
function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor(safe % 3600 / 60);
  const seconds = safe % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}
function computeViralityScore(breakdown) {
  const clamp = (v) => Math.max(0, Math.min(100, Math.round(v)));
  const weighted = clamp(breakdown.hookStrength) * 0.35 + clamp(breakdown.pacingEnergy) * 0.25 + clamp(breakdown.emotionalPeak) * 0.25 + clamp(breakdown.replayValue) * 0.15;
  return Math.round(weighted);
}
function buildYouTubePublishPayload(clip, options) {
  const hashtags = Array.isArray(clip?.hashtags) ? clip.hashtags : [];
  const cleanTags = hashtags.map((t) => String(t || "").replace(/^#/, "").trim()).filter(Boolean).slice(0, 15);
  const normalizedTitle = String(clip?.title || "Untitled Short").trim().slice(0, 100);
  const titleWithShorts = normalizedTitle.toLowerCase().includes("#shorts") ? normalizedTitle : `${normalizedTitle.slice(0, 92)} #Shorts`.trim();
  const isScheduled = Boolean(options.scheduledFor && options.scheduledFor.trim());
  const effectivePrivacy = isScheduled ? "private" : options.privacyStatus;
  const statusObj = {
    privacyStatus: effectivePrivacy,
    selfDeclaredMadeForKids: false
  };
  if (isScheduled && options.scheduledFor) {
    const parsedDate = new Date(options.scheduledFor);
    if (!Number.isNaN(parsedDate.getTime())) {
      statusObj.publishAt = parsedDate.toISOString();
    }
  }
  return {
    endpoint: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    method: "POST",
    part: "snippet,status",
    body: {
      snippet: {
        title: titleWithShorts,
        description: `${String(clip?.description || "").trim()}

${hashtags.join(" ")}`.trim().slice(0, 4900),
        tags: cleanTags.length ? cleanTags : ["Shorts", "ClipPulseAI"],
        categoryId: "22"
      },
      status: statusObj
    }
  };
}
function extractClipObjectsFromModelText(rawText) {
  const cleaned = (rawText ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!cleaned) return [];
  const unwrapArray = (parsed) => {
    if (Array.isArray(parsed)) {
      return parsed.filter((item) => Boolean(item && typeof item === "object"));
    }
    if (parsed && typeof parsed === "object") {
      const obj = parsed;
      for (const key of ["clips", "shorts", "segments", "highlights", "items", "videos"]) {
        if (Array.isArray(obj[key])) {
          return obj[key].filter(
            (item) => Boolean(item && typeof item === "object")
          );
        }
      }
      for (const value of Object.values(obj)) {
        if (Array.isArray(value) && value.some((v) => v && typeof v === "object")) {
          return value.filter(
            (item) => Boolean(item && typeof item === "object")
          );
        }
      }
    }
    return [];
  };
  const tryParseJson = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      const repaired = text.replace(/,\s*([}\]])/g, "$1");
      try {
        return JSON.parse(repaired);
      } catch {
        return null;
      }
    }
  };
  const direct = tryParseJson(cleaned);
  if (direct !== null) {
    const arr = unwrapArray(direct);
    if (arr.length > 0) return arr;
  }
  const firstBracket = cleaned.indexOf("[");
  const firstBrace = cleaned.indexOf("{");
  const startIdx = firstBrace === -1 ? firstBracket : firstBracket === -1 ? firstBrace : Math.min(firstBrace, firstBracket);
  const lastBrace = cleaned.lastIndexOf("}");
  const lastBracket = cleaned.lastIndexOf("]");
  const endIdx = Math.max(lastBrace, lastBracket);
  if (startIdx !== -1 && endIdx > startIdx) {
    const sliced = tryParseJson(cleaned.slice(startIdx, endIdx + 1));
    if (sliced !== null) {
      const arr = unwrapArray(sliced);
      if (arr.length > 0) return arr;
    }
  }
  const salvaged = [];
  const clipsArrayStart = cleaned.search(/"(?:clips|shorts|segments|highlights)"\s*:\s*\[/i);
  const scanFrom = clipsArrayStart !== -1 ? cleaned.indexOf("[", clipsArrayStart) + 1 : 0;
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let objStart = -1;
  for (let i = scanFrom; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === "\\") {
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
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart !== -1) {
          const candidateStr = cleaned.slice(objStart, i + 1);
          const parsedObj = tryParseJson(candidateStr);
          if (parsedObj && typeof parsedObj === "object" && !Array.isArray(parsedObj) && ("title" in parsedObj || "startTime" in parsedObj || "hookOverlay" in parsedObj)) {
            salvaged.push(parsedObj);
          }
          objStart = -1;
        }
      }
    }
  }
  return salvaged;
}
function normalizeUploadVideoMimeType(rawMime) {
  const base = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (base === "video/mp4" || base === "video/quicktime") {
    return "video/mp4";
  }
  return "video/webm";
}
function hasYouTubeUploadScope(scopeString) {
  const scopes = String(scopeString || "").split(/\s+/).map((s) => s.trim()).filter(Boolean);
  return scopes.includes("https://www.googleapis.com/auth/youtube.upload") || scopes.includes("https://www.googleapis.com/auth/youtube") || scopes.includes("https://www.googleapis.com/auth/youtube.force-ssl");
}
var DISCOVER_SERVER_BUDGET_MS = 85e3;
var DISCOVER_MIN_ATTEMPT_BUDGET_MS = 5e3;
function computeBudgetedTimeoutMs(deadlineMs, preferredTimeoutMs, nowMs = Date.now(), minBudgetMs = DISCOVER_MIN_ATTEMPT_BUDGET_MS) {
  const remainingMs = deadlineMs - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs < minBudgetMs) {
    return null;
  }
  return Math.min(preferredTimeoutMs, remainingMs);
}
function buildDeterministicFallbackClips(params) {
  const count = Math.max(1, Math.min(10, Math.round(params.clipCount) || 3));
  const totalDur = Math.max(count * (params.minDur + 4), Math.round(params.safeTotalDur) || 300);
  const sliceLen = Math.floor(totalDur / count);
  const defaultDur = Math.max(params.minDur, Math.min(params.maxDur, Math.round((params.minDur + params.maxDur) / 2)));
  const cleanTitle = String(params.title || "YouTube Highlight").replace(/#shorts/gi, "").trim();
  const baseTopic = cleanTitle.slice(0, 44).trim() || "Key Moment";
  const channel = String(params.channelName || "Creator").trim();
  const nicheTag = "#" + String(params.nicheTone || "Shorts").replace(/[^a-zA-Z0-9]+/g, "").slice(0, 24);
  const hashtags = Array.from(/* @__PURE__ */ new Set(["#Shorts", nicheTag || "#Creator", "#Highlights", "#ClipPulseAI"]));
  const starterHooks = [
    "WAIT FOR THIS MOMENT",
    "DON\u2019T SKIP THIS PART",
    "THE BIGGEST TAKEAWAY",
    "THIS CHANGED EVERYTHING",
    "KEY INSIGHT IN 30 SEC"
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
      `Follow for more ${params.nicheTone.toLowerCase()} clips`
    ].map((text, ci) => ({
      start: Number((ci * capStep).toFixed(2)),
      end: Number(Math.min(dur, (ci + 1) * capStep).toFixed(2)),
      text: text.slice(0, 120),
      highlightWord: ci === 0 ? "hook" : ci === 1 ? "takeaway" : void 0
    }));
    return {
      title: `${baseTopic} \xB7 Pt ${idx + 1} #Shorts`.slice(0, 100),
      description: `Starter Short from "${cleanTitle}" by ${channel}. Customize captions, framing, or click AI Regenerate Hook in Studio before publishing.`,
      hashtags,
      startTime,
      endTime,
      hookStrength: 86,
      pacingEnergy: 84,
      emotionalPeak: 85,
      replayValue: 87,
      aiReasoning: `Evenly spaced starter segment (${formatSeconds(startTime)}\u2013${formatSeconds(endTime)}) created automatically while AI quota was busy.`,
      hookOverlay: starterHooks[idx % starterHooks.length],
      captions,
      editingCues: [
        {
          time: 1,
          type: "zoom",
          label: "Hook Punch-In",
          detail: "Subtle 108% zoom on the opening beat"
        },
        {
          time: Math.max(2, Math.round(dur * 0.55)),
          type: "transition",
          label: "Mid-Clip Beat Cut",
          detail: "Keep pacing tight into the takeaway"
        }
      ],
      cropMode: "center-fill",
      cropFocalX: 50
    };
  });
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT || 3e3);
var IS_PROD = process.env.NODE_ENV === "production";
function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Add your key in AI Studio Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function getLiveAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured on the server. Add your key in AI Studio Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
function extractCleanErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
  }
  return raw;
}
function parseModelJson(rawText, fallback) {
  const cleaned = (rawText ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}
function classifyGeminiError(err) {
  const clean = extractCleanErrorMessage(err);
  const lower = clean.toLowerCase();
  if (lower.includes("api_key_invalid") || lower.includes("permission_denied") || lower.includes("403")) {
    return {
      status: 403,
      code: "GEMINI_KEY_ERROR",
      message: "Gemini API access was denied. Please check or select a valid API key in Settings > Secrets."
    };
  }
  if (lower.includes("resource_exhausted") || lower.includes("429") || lower.includes("quota")) {
    return {
      status: 429,
      code: "GEMINI_QUOTA_EXCEEDED",
      message: "Gemini API quota or paid-tier limit reached for this model. Select a billing-enabled API key in Settings > Secrets or retry shortly."
    };
  }
  if (lower.includes("503") || lower.includes("unavailable") || lower.includes("high demand") || lower.includes("overloaded")) {
    return {
      status: 503,
      code: "GEMINI_TEMPORARILY_UNAVAILABLE",
      message: "Gemini is experiencing temporary high demand. Please click Generate Shorts again in a few seconds."
    };
  }
  if (lower.includes("not_found") || lower.includes("404")) {
    return {
      status: 404,
      code: "GEMINI_MODEL_NOT_FOUND",
      message: `Requested Gemini model was unavailable: ${clean}`
    };
  }
  return {
    status: 500,
    code: "GEMINI_ERROR",
    message: clean || "Unexpected Gemini API error occurred."
  };
}
async function withTimeout(fn, ms, label, externalSignal) {
  if (externalSignal?.aborted) {
    throw externalSignal.reason instanceof Error ? externalSignal.reason : new DOMException(`${label} aborted.`, "AbortError");
  }
  const controller = new AbortController();
  let timer;
  let onExternalAbort;
  try {
    const work = typeof fn === "function" ? fn(controller.signal) : fn;
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        onExternalAbort = () => {
          const abortErr = externalSignal?.reason instanceof Error ? externalSignal.reason : new DOMException(`${label} aborted.`, "AbortError");
          controller.abort(abortErr);
          reject(abortErr);
        };
        externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
        timer = setTimeout(() => {
          const timeoutErr = new Error(`${label} timed out after ${Math.round(ms / 1e3)}s.`);
          controller.abort(timeoutErr);
          reject(timeoutErr);
        }, ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}
function isRetryableGeminiError(err) {
  const lower = extractCleanErrorMessage(err).toLowerCase();
  return /\b(429|500|503|504)\b/.test(lower) || lower.includes("resource_exhausted") || lower.includes("unavailable") || lower.includes("deadline_exceeded") || lower.includes("high demand") || lower.includes("overloaded") || lower.includes("timed out") || lower.includes("timeout") || lower.includes("econnreset") || lower.includes("etimedout") || lower.includes("econnrefused") || lower.includes("enotfound") || lower.includes("fetch failed") || lower.includes("network");
}
async function fetchYouTubeMetadata(canonicalUrl, videoId) {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
  let title = `YouTube Video (${videoId})`;
  let channelName = "YouTube Creator";
  let thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let durationSeconds = 900;
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6e3);
    try {
      const res = await fetch(oembedUrl, { signal: controller.signal });
      if (res.ok) {
        const data = await res.json();
        if (data.title) title = data.title;
        if (data.author_name) channelName = data.author_name;
        if (data.thumbnail_url) thumbnailUrl = data.thumbnail_url;
      }
    } catch {
    } finally {
      clearTimeout(timer);
    }
  }
  if (process.env.YOUTUBE_API_KEY) {
    try {
      const ytUrl = `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${encodeURIComponent(
        videoId
      )}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`;
      const ytRes = await fetch(ytUrl, { signal: AbortSignal.timeout(6e3) });
      if (ytRes.ok) {
        const ytData = await ytRes.json();
        const item = ytData.items?.[0];
        if (item?.snippet?.title) title = item.snippet.title;
        if (item?.snippet?.channelTitle) channelName = item.snippet.channelTitle;
        const iso = item?.contentDetails?.duration;
        if (iso) {
          const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
          if (match) {
            durationSeconds = Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
          }
        }
      }
    } catch {
    }
  }
  if (!process.env.YOUTUBE_API_KEY) {
    const watchController = new AbortController();
    const watchTimer = setTimeout(() => watchController.abort(), 5e3);
    try {
      const watchRes = await fetch(canonicalUrl, {
        signal: watchController.signal,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; ClipPulseAI/1.0)" }
      });
      if (watchRes.ok) {
        const html = await watchRes.text();
        const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
        if (lenMatch && Number(lenMatch[1]) > 0) {
          durationSeconds = Number(lenMatch[1]);
        }
      }
    } catch {
    } finally {
      clearTimeout(watchTimer);
    }
  }
  return {
    videoId,
    canonicalUrl,
    title,
    channelName,
    thumbnailUrl,
    durationSeconds: Math.max(60, durationSeconds)
  };
}
var TRANSCODE_DIR = path.join(os.tmpdir(), "clippulse-transcode");
var COLAB_TMP_DIR = path.resolve(os.tmpdir(), "clippulse-colab");
try {
  fs.mkdirSync(TRANSCODE_DIR, { recursive: true });
  fs.mkdirSync(COLAB_TMP_DIR, { recursive: true });
} catch {
}
var MAX_COLAB_SESSIONS = 60;
var MAX_COLAB_JOBS = 36;
var colabSessions = /* @__PURE__ */ new Map();
var colabJobs = /* @__PURE__ */ new Map();
function createEmptyWorkerTelemetry() {
  return {
    connected: false,
    online: false,
    gpuName: "Not connected",
    vramTotalGb: 0,
    nvencAvailable: false,
    cudaVersion: "",
    googleAccountEmail: "",
    driveMounted: false,
    lastHeartbeatAt: null,
    heartbeatAgeSec: null,
    workerVersion: "",
    activeJobId: null,
    completedJobs: 0
  };
}
function timingSafeTokenMatch(expected, candidate) {
  if (!expected || !candidate) return false;
  const h1 = crypto.createHash("sha256").update(expected).digest();
  const h2 = crypto.createHash("sha256").update(candidate).digest();
  return crypto.timingSafeEqual(h1, h2);
}
function resolveColabArtifactPath(jobId, kind) {
  if (!isValidColabIdentifier(jobId, 8, 48)) return null;
  const fileName = `${jobId}_${kind}.mp4`;
  const resolved = path.resolve(COLAB_TMP_DIR, fileName);
  if (!resolved.startsWith(COLAB_TMP_DIR + path.sep)) return null;
  return resolved;
}
function cleanupColabJobFiles(jobId) {
  for (const kind of ["source", "output"]) {
    const p = resolveColabArtifactPath(jobId, kind);
    if (p) {
      fs.unlink(p, () => {
      });
    }
  }
}
function evictOverflowColabState() {
  while (colabJobs.size > MAX_COLAB_JOBS) {
    const oldestKey = colabJobs.keys().next().value;
    if (!oldestKey) break;
    colabJobs.delete(oldestKey);
    cleanupColabJobFiles(oldestKey);
  }
  while (colabSessions.size > MAX_COLAB_SESSIONS) {
    const oldestSession = colabSessions.keys().next().value;
    if (!oldestSession) break;
    colabSessions.delete(oldestSession);
  }
}
function runFfmpegAsync(args, timeoutMs = 28e3) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderrTail = "";
    child.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-800);
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Video conversion timed out."));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg failed (${code}): ${stderrTail.trim().slice(-240)}`));
      }
    });
  });
}
function buildClipSchema(targetClipCount = 3) {
  return {
    type: Type.OBJECT,
    properties: {
      clips: {
        type: Type.ARRAY,
        description: `Array containing EXACTLY ${targetClipCount} distinct, non-overlapping vertical short clips spread across the entire video duration.`,
        items: {
          type: Type.OBJECT,
          properties: {
            title: {
              type: Type.STRING,
              description: "Click-worthy YouTube Shorts title under 60 chars including #Shorts"
            },
            description: {
              type: Type.STRING,
              description: "SEO-optimized description for YouTube Shorts"
            },
            hashtags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: "5 to 8 niche hashtags starting with #"
            },
            startTime: { type: Type.NUMBER, description: "Start timestamp in seconds" },
            endTime: { type: Type.NUMBER, description: "End timestamp in seconds" },
            hookStrength: { type: Type.NUMBER, description: "0-100 score" },
            pacingEnergy: { type: Type.NUMBER, description: "0-100 score" },
            emotionalPeak: { type: Type.NUMBER, description: "0-100 score" },
            replayValue: { type: Type.NUMBER, description: "0-100 score" },
            aiReasoning: {
              type: Type.STRING,
              description: "2-sentence explanation of why this clip will perform well"
            },
            hookOverlay: {
              type: Type.STRING,
              description: "Bold 3-6 word on-screen hook banner for the first 3 seconds"
            },
            cropMode: {
              type: Type.STRING,
              description: "Best 9:16 ratio framing for this clip: center-fill (best for speakers, podcasts, comedy, vlogs), smart-blur (best for wide gaming, sports, landscape demos), or split-commentary"
            },
            cropFocalX: {
              type: Type.NUMBER,
              description: "Horizontal focal point percentage 20..80 tracking the main speaker/subject (50 = center)"
            },
            captions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  start: { type: Type.NUMBER, description: "Seconds from clip start (0..duration)" },
                  end: { type: Type.NUMBER, description: "Seconds from clip start" },
                  text: { type: Type.STRING, description: "Short punchy phrase (4-8 words)" },
                  highlightWord: { type: Type.STRING, description: "Key word to highlight" }
                },
                required: ["start", "end", "text"]
              }
            },
            editingCues: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  time: { type: Type.NUMBER, description: "Seconds from clip start" },
                  type: { type: Type.STRING, description: "zoom | sfx | broll | transition" },
                  label: { type: Type.STRING },
                  detail: { type: Type.STRING }
                },
                required: ["time", "type", "label", "detail"]
              }
            }
          },
          required: [
            "title",
            "description",
            "hashtags",
            "startTime",
            "endTime",
            "hookStrength",
            "pacingEnergy",
            "emotionalPeak",
            "replayValue",
            "aiReasoning",
            "hookOverlay",
            "captions",
            "editingCues"
          ]
        }
      }
    },
    required: ["clips"]
  };
}
async function startServer() {
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.get("/api/health", (_req, res) => {
    let onlineWorkers = 0;
    for (const s of colabSessions.values()) {
      if (isColabWorkerOnline(s.worker.lastHeartbeatAt)) onlineWorkers += 1;
    }
    res.json({
      status: "ok",
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      youtubeOAuthConfigured: Boolean(
        process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET
      ),
      youtubeDirectOAuthReady: true,
      colabMcpReady: true,
      colabWorkersOnline: onlineWorkers,
      models: {
        clipDiscovery: "gemini-4-hydrogen (Free Tier)",
        videoAndImageAnalysis: "gemini-4-hydrogen (Free Tier)",
        audioTranscription: "gemini-3.5-transcribe (Free Tier)",
        liveTranscription: "gemini-3.5-transcribe-live (Free Tier)",
        fastRewrite: "gemini-3.5-flash-lite (Free Tier)",
        imageGeneration: "gemini-nano-banana-3 (Paid Media)",
        videoGeneration: "gemini-omni-1.2-flash (Paid Media)",
        deepThinking: "gemini-4-hydrogen \xB7 HIGH (Free Tier)"
      },
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  const extractGoogleBearerAuth = (req) => {
    const bodyToken = req.body && typeof req.body === "object" && typeof req.body.accessToken === "string" ? String(req.body.accessToken || "").trim() : "";
    if (bodyToken) {
      return bodyToken.startsWith("Bearer ") ? bodyToken : `Bearer ${bodyToken}`;
    }
    const customHeader = String(req.headers["x-google-access-token"] || "").trim();
    if (customHeader) {
      return customHeader.startsWith("Bearer ") ? customHeader : `Bearer ${customHeader}`;
    }
    const authHeader = String(req.headers.authorization || "").trim();
    if (authHeader.startsWith("Bearer ")) {
      return authHeader;
    }
    return null;
  };
  const extractDriveBearerAuth = (req) => {
    const driveHeader = String(req.headers["x-drive-access-token"] || "").trim();
    if (driveHeader) {
      return driveHeader.startsWith("Bearer ") ? driveHeader : `Bearer ${driveHeader}`;
    }
    return extractGoogleBearerAuth(req);
  };
  app.get("/api/youtube/channel", async (req, res) => {
    const token = extractGoogleBearerAuth(req);
    if (!token) {
      return res.status(401).json({ error: "YouTube OAuth access token required." });
    }
    const rawAccessToken = token.slice("Bearer ".length).trim();
    try {
      let hasUploadScope = null;
      try {
        const tiRes = await fetch("https://oauth2.googleapis.com/tokeninfo", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ access_token: rawAccessToken }).toString(),
          signal: AbortSignal.timeout(5e3)
        });
        if (tiRes.ok) {
          const tiJson = await tiRes.json().catch(() => ({}));
          hasUploadScope = hasYouTubeUploadScope(tiJson.scope);
        }
      } catch {
      }
      if (hasUploadScope === false) {
        return res.status(403).json({
          error: 'YouTube upload permission (youtube.upload) was not checked on the Google consent screen. Click "Connect YouTube" again and check ALL YouTube permission boxes.',
          hasUploadScope: false
        });
      }
      const ytRes = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        {
          headers: { Authorization: token },
          signal: AbortSignal.timeout(12e3)
        }
      );
      const rawText = await ytRes.text();
      let data = {};
      try {
        data = JSON.parse(rawText);
      } catch {
      }
      if (!ytRes.ok) {
        const reason = data?.error?.errors?.[0]?.reason || "";
        const msg = data?.error?.message || rawText.slice(0, 220);
        if (reason === "accessNotConfigured" || /has not been used in project|not enabled/i.test(msg)) {
          return res.status(403).json({
            error: 'YouTube Data API v3 is not enabled on the Google Cloud project yet. Enable "YouTube Data API v3" in Google Cloud Console (APIs & Services -> Library -> YouTube Data API v3), then click Connect YouTube again.',
            hasUploadScope: hasUploadScope ?? true
          });
        }
        if (hasUploadScope === true && (reason === "insufficientPermissions" || ytRes.status === 403)) {
          return res.json({
            channelId: "",
            channelTitle: "Connected YouTube Channel",
            customUrl: "",
            thumbnailUrl: "",
            hasUploadScope: true
          });
        }
        return res.status(ytRes.status).json({
          error: msg || `Unable to read connected YouTube channel (HTTP ${ytRes.status}).`,
          hasUploadScope: hasUploadScope ?? true
        });
      }
      const ch = data.items?.[0];
      if (!ch?.id) {
        return res.status(404).json({
          error: "No YouTube channel was found on the selected Google account. Pick the Google account/Brand Account that owns your YouTube channel when connecting.",
          hasUploadScope: hasUploadScope ?? true
        });
      }
      return res.json({
        channelId: ch.id,
        channelTitle: ch.snippet?.title || "Connected YouTube Channel",
        customUrl: ch.snippet?.customUrl || "",
        thumbnailUrl: ch.snippet?.thumbnails?.default?.url || "",
        hasUploadScope: hasUploadScope ?? true
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "YouTube channel lookup failed."
      });
    }
  });
  app.post("/api/youtube/metadata", async (req, res) => {
    const { url } = req.body;
    const parsed = parseYouTubeUrl(url || "");
    if (!parsed.valid || !parsed.videoId || !parsed.canonicalUrl) {
      return res.status(400).json({ error: parsed.error || "Invalid YouTube URL" });
    }
    const metadata = await fetchYouTubeMetadata(parsed.canonicalUrl, parsed.videoId);
    return res.json(metadata);
  });
  app.get(["/api/youtube/clip-status", "/api/youtube/clip-video"], (_req, res) => {
    res.status(410).json({ available: false, reason: "Attach the original video in Studio." });
  });
  app.post("/api/clips/discover", async (req, res) => {
    const clientAbort = new AbortController();
    const onDisconnect = () => {
      if (!res.writableEnded) {
        clientAbort.abort(new DOMException("Client disconnected during clip discovery.", "AbortError"));
      }
    };
    res.on("close", onDisconnect);
    try {
      const deadline = Date.now() + DISCOVER_SERVER_BUDGET_MS;
      const {
        url,
        targetClipCount = 3,
        targetDurationRange = "30-45s",
        nicheTone = "High-Energy",
        brandVoicePrompt = "",
        defaultCaptionPreset = "bold-yellow"
      } = req.body;
      const parsed = parseYouTubeUrl(url || "");
      if (!parsed.valid || !parsed.videoId || !parsed.canonicalUrl) {
        return res.status(400).json({ error: parsed.error || "Invalid YouTube URL" });
      }
      const clipCount = Math.max(1, Math.min(10, Number(targetClipCount) || 3));
      const metadata = await fetchYouTubeMetadata(parsed.canonicalUrl, parsed.videoId);
      if (res.writableEnded || res.destroyed) {
        return;
      }
      const ai = getAiClient();
      const [minDur, maxDur] = targetDurationRange === "15-30s" ? [15, 30] : targetDurationRange === "45-60s" ? [45, 58] : [30, 45];
      const defaultDur = Math.round((minDur + maxDur) / 2);
      const safeTotalDur = Math.max(clipCount * (minDur + 8), metadata.durationSeconds);
      const sliceLen = Math.floor(safeTotalDur / clipCount);
      const windowGuide = Array.from({ length: clipCount }, (_, i) => {
        const wStart = i * sliceLen;
        const wEnd = i === clipCount - 1 ? safeTotalDur : (i + 1) * sliceLen;
        return `Clip ${i + 1}: pick a highlight inside ${formatSeconds(wStart)}\u2013${formatSeconds(wEnd)} (${wStart}s\u2013${wEnd}s)`;
      }).join("\n");
      const promptText = [
        `Act as an elite viral short-form video editor specializing in YouTube Shorts and Instagram Reels.`,
        `Analyze this YouTube video and extract EXACTLY ${clipCount} distinct, non-overlapping high-retention vertical clips.`,
        `CRITICAL: The "clips" JSON array MUST contain EXACTLY ${clipCount} items (not 1, not fewer than ${clipCount}).`,
        `Video Title: "${metadata.title}"`,
        `Channel: "${metadata.channelName}"`,
        `Total Video Duration: ~${metadata.durationSeconds} seconds (${formatSeconds(metadata.durationSeconds)})`,
        `Target Duration per Clip: ${targetDurationRange} (${minDur}s to ${maxDur}s each)`,
        `Niche / Tone: ${nicheTone}`,
        brandVoicePrompt ? `Brand Voice Guidelines: ${brandVoicePrompt}` : "",
        `Timeline Distribution Plan (extract 1 distinct clip from each window):`,
        windowGuide,
        `Requirements for EACH of the ${clipCount} clips:`,
        `- Click-worthy transformative commentary title (< 60 chars) ending with #Shorts.`,
        `- Distinct non-overlapping startTime and endTime in seconds within its assigned timeline window.`,
        `- Realistic 0\u2013100 scores for hookStrength, pacingEnergy, emotionalPeak, and replayValue (72 to 98).`,
        `- 5 to 7 synchronized phrase-by-phrase captions (timestamps relative to 0 at clip start) with a highlightWord per segment.`,
        `- 2 to 3 actionable editingCues (zoom, sfx, broll, transition) with timestamps relative to 0.`,
        `Output strictly valid JSON matching this exact shape: {"clips":[{"title":"... #Shorts","description":"...","hashtags":["#Shorts","#tag2"],"startTime":15,"endTime":50,"hookStrength":90,"pacingEnergy":88,"emotionalPeak":87,"replayValue":89,"aiReasoning":"...","hookOverlay":"3-6 WORD HOOK","captions":[{"start":0,"end":4,"text":"...","highlightWord":"..."}],"editingCues":[{"time":2,"type":"zoom","label":"Punch-In","detail":"..."}]}]}`
      ].filter(Boolean).join("\n");
      const hydrogenSchemaConfig = {
        systemInstruction: `You are ClipPulse AI, a precision short-form viral video editor. Return strictly valid JSON matching the schema with EXACTLY ${clipCount} distinct clips in the clips array. Keep captions crisp (4-6 per clip) and editing cues concise (2 per clip).`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: buildClipSchema(clipCount)
      };
      const liteSchemaConfig = {
        systemInstruction: `You are ClipPulse AI, a precision short-form viral video editor. Return strictly valid JSON matching the schema with EXACTLY ${clipCount} distinct clips in the clips array. Keep captions crisp (4-6 per clip) and editing cues concise (2 per clip).`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: "application/json",
        responseSchema: buildClipSchema(clipCount)
      };
      const lightweightJsonConfig = {
        systemInstruction: `You are ClipPulse AI, a precision short-form viral video editor. Return strictly valid JSON with a "clips" array containing EXACTLY ${clipCount} distinct, non-overlapping clips. Keep each clip compact with 4 captions and 2 editing cues.`,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        responseMimeType: "application/json"
      };
      const compactPromptText = [
        `Extract EXACTLY ${clipCount} distinct, non-overlapping YouTube Shorts clips (${targetDurationRange}) for "${metadata.title}" by "${metadata.channelName}" (duration ${metadata.durationSeconds}s, tone: ${nicheTone}).`,
        windowGuide,
        `Keep each clip compact: 4 short captions and 2 editing cues. Output strictly valid JSON with a "clips" array.`
      ].join("\n");
      const multimodalContents = [
        {
          role: "user",
          parts: [
            {
              fileData: {
                fileUri: parsed.canonicalUrl,
                mimeType: "video/mp4"
              },
              mediaProcessing: MediaProcessing.AGENTIC
            },
            { text: promptText }
          ]
        }
      ];
      const attempts = [
        { model: "gemini-4-hydrogen", contents: multimodalContents, config: hydrogenSchemaConfig, timeoutMs: 35e3, isVideoGrounded: true },
        { model: "gemini-4-hydrogen", contents: promptText, config: hydrogenSchemaConfig, timeoutMs: 2e4, isVideoGrounded: false },
        { model: "gemini-3.5-flash-lite", contents: promptText, config: liteSchemaConfig, timeoutMs: 15e3, isVideoGrounded: false },
        { model: "gemini-3.5-flash-lite", contents: compactPromptText, config: lightweightJsonConfig, timeoutMs: 15e3, delayBeforeMs: 500, isVideoGrounded: false }
      ];
      const waitWithAbort = (ms) => new Promise((resolve) => {
        if (clientAbort.signal.aborted || ms <= 0) {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          clientAbort.signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        clientAbort.signal.addEventListener("abort", onAbort, { once: true });
      });
      let modelUsed = "gemini-4-hydrogen";
      let groundedInVideo = false;
      let fallbackGenerated = false;
      let fallbackReason;
      let lastError = null;
      const unavailableModels = /* @__PURE__ */ new Set();
      const rawClips = [];
      for (const attempt of attempts) {
        if (clientAbort.signal.aborted) break;
        if (unavailableModels.has(attempt.model)) continue;
        const budgetBeforeDelay = computeBudgetedTimeoutMs(deadline, attempt.timeoutMs);
        if (budgetBeforeDelay === null) break;
        if (attempt.delayBeforeMs) {
          const safeDelay = Math.min(attempt.delayBeforeMs, Math.max(0, deadline - Date.now() - 5e3));
          if (safeDelay > 0) {
            await waitWithAbort(safeDelay);
          }
          if (clientAbort.signal.aborted) break;
        }
        const attemptTimeoutMs = computeBudgetedTimeoutMs(deadline, attempt.timeoutMs);
        if (attemptTimeoutMs === null) break;
        try {
          const candidateRes = await withTimeout(
            (abortSignal) => ai.models.generateContent({
              model: attempt.model,
              contents: attempt.contents,
              config: { ...attempt.config, abortSignal }
            }),
            attemptTimeoutMs,
            `Clip discovery (${attempt.model})`,
            clientAbort.signal
          );
          const extracted = extractClipObjectsFromModelText(candidateRes.text);
          if (extracted.length > 0) {
            rawClips.push(...extracted);
            modelUsed = attempt.model;
            groundedInVideo = attempt.isVideoGrounded;
            break;
          }
          lastError = new Error(
            `Clip discovery (${attempt.model}) returned empty or unparseable clip JSON.`
          );
        } catch (err) {
          if (clientAbort.signal.aborted) break;
          lastError = err;
          const classifiedErr = classifyGeminiError(err);
          if (classifiedErr.code === "API_KEY_INVALID" || classifiedErr.status === 403 && /api_key|api key|permission_denied/i.test(classifiedErr.message)) {
            throw err;
          }
          const lower = extractCleanErrorMessage(err).toLowerCase();
          const isModelNotFound = /\b404\b/.test(lower) || lower.includes("not_found");
          if (isModelNotFound) {
            unavailableModels.add(attempt.model);
            continue;
          }
          if (!attempt.isVideoGrounded && !isRetryableGeminiError(err)) {
            break;
          }
        }
      }
      if (clientAbort.signal.aborted) {
        if (!res.headersSent && !res.writableEnded) {
          return res.status(499).end();
        }
        return;
      }
      const topUpTimeoutMs = computeBudgetedTimeoutMs(deadline, 2e4);
      if (rawClips.length > 0 && rawClips.length < clipCount && topUpTimeoutMs !== null && !clientAbort.signal.aborted) {
        const missing = clipCount - rawClips.length;
        const usedTitles = rawClips.map((c) => String(c.title || "")).filter(Boolean);
        const remainingWindows = Array.from({ length: missing }, (_, idx) => {
          const slot = rawClips.length + idx;
          const wStart = slot * sliceLen;
          const wEnd = slot === clipCount - 1 ? safeTotalDur : (slot + 1) * sliceLen;
          return `Clip ${slot + 1}: inside ${wStart}s\u2013${wEnd}s`;
        }).join("\n");
        const topUpPrompt = [
          `Generate EXACTLY ${missing} MORE distinct YouTube Shorts clips for "${metadata.title}" by "${metadata.channelName}".`,
          `Do NOT repeat these existing clip topics: ${usedTitles.join(" | ")}`,
          `Target Duration: ${targetDurationRange} (${minDur}s\u2013${maxDur}s). Niche/Tone: ${nicheTone}.`,
          `Assign timestamps inside these remaining windows:
${remainingWindows}`,
          `Keep each clip concise with 4 captions and 2 editing cues.`
        ].join("\n");
        const topUpContents = [
          {
            role: "user",
            parts: [
              {
                fileData: {
                  fileUri: parsed.canonicalUrl,
                  mimeType: "video/mp4"
                },
                mediaProcessing: MediaProcessing.AGENTIC
              },
              { text: topUpPrompt }
            ]
          }
        ];
        try {
          const topUpModel = groundedInVideo ? modelUsed : "gemini-3.5-flash-lite";
          const topUpRes = await withTimeout(
            (abortSignal) => ai.models.generateContent({
              model: topUpModel,
              contents: topUpContents,
              config: {
                systemInstruction: `Return strictly valid JSON matching the schema with "clips" containing EXACTLY ${missing} distinct clips.`,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
                responseMimeType: "application/json",
                responseSchema: buildClipSchema(missing),
                abortSignal
              }
            }),
            topUpTimeoutMs,
            `Clip discovery top-up (${topUpModel})`,
            clientAbort.signal
          );
          const extraClips = extractClipObjectsFromModelText(topUpRes.text);
          rawClips.push(...extraClips);
        } catch {
        }
      }
      if (res.writableEnded || res.destroyed) {
        return;
      }
      if (rawClips.length === 0) {
        const classified = lastError ? classifyGeminiError(lastError) : {
          status: 503,
          code: "EMPTY_CLIPS_RESPONSE",
          message: "AI clip discovery hit a temporary limit."
        };
        if (classified.status === 403 || classified.code === "API_KEY_INVALID" || /api_key_invalid|permission_denied|api key/i.test(classified.message)) {
          return res.status(classified.status === 403 ? 403 : 400).json({
            error: classified.message,
            code: classified.code
          });
        }
        rawClips.push(
          ...buildDeterministicFallbackClips({
            clipCount,
            title: metadata.title,
            channelName: metadata.channelName,
            safeTotalDur,
            minDur,
            maxDur,
            nicheTone
          })
        );
        modelUsed = "deterministic-fallback";
        groundedInVideo = false;
        fallbackGenerated = true;
        fallbackReason = classified.message;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const usedStarts = [];
      const clips = rawClips.slice(0, clipCount).map((raw, idx) => {
        const slotStart = idx * sliceLen + Math.min(12, Math.floor(sliceLen * 0.15));
        let startTime = Math.max(0, Math.round(Number(raw.startTime) || slotStart));
        if (usedStarts.some((s) => Math.abs(s - startTime) < Math.min(minDur, 15))) {
          startTime = Math.min(Math.max(0, safeTotalDur - defaultDur), slotStart);
        }
        usedStarts.push(startTime);
        const rawEnd = Math.round(Number(raw.endTime) || startTime + defaultDur);
        const clampedDur = Math.max(minDur, Math.min(maxDur, rawEnd - startTime));
        const endTime = Math.min(safeTotalDur, startTime + clampedDur);
        const hookStrength = Math.max(1, Math.min(100, Math.round(Number(raw.hookStrength) || 90)));
        const pacingEnergy = Math.max(1, Math.min(100, Math.round(Number(raw.pacingEnergy) || 88)));
        const emotionalPeak = Math.max(1, Math.min(100, Math.round(Number(raw.emotionalPeak) || 87)));
        const replayValue = Math.max(1, Math.min(100, Math.round(Number(raw.replayValue) || 89)));
        const viralityScore = computeViralityScore({
          hookStrength,
          pacingEnergy,
          emotionalPeak,
          replayValue
        });
        const rawCaptions = Array.isArray(raw.captions) ? raw.captions : [];
        const captions = rawCaptions.slice(0, 60).map((c, ci) => ({
          id: `cap_${Date.now()}_${idx}_${ci}`,
          start: Math.max(0, Number(c.start) || ci * 3),
          end: Math.max(0.5, Number(c.end) || ci * 3 + 2.8),
          text: String(c.text || "").trim().slice(0, 140),
          highlightWord: c.highlightWord ? String(c.highlightWord).trim().slice(0, 40) : void 0
        }));
        const rawCues = Array.isArray(raw.editingCues) ? raw.editingCues : [];
        const allowedCueTypes = /* @__PURE__ */ new Set(["zoom", "sfx", "broll", "transition"]);
        const editingCues = rawCues.slice(0, 12).map((cue) => {
          const rawType = String(cue.type || "zoom").toLowerCase();
          return {
            time: Math.max(0, Number(cue.time) || 0),
            type: allowedCueTypes.has(rawType) ? rawType : "zoom",
            label: String(cue.label || "Dynamic Cut").slice(0, 80),
            detail: String(cue.detail || "").slice(0, 200)
          };
        });
        const hashtags = (Array.isArray(raw.hashtags) ? raw.hashtags : ["#Shorts", "#Viral"]).map((t) => {
          const s = String(t).trim();
          return s.startsWith("#") ? s : `#${s}`;
        }).slice(0, 10);
        const rawCropMode = String(raw.cropMode || "").toLowerCase();
        const intelligentCropMode = rawCropMode === "smart-blur" || rawCropMode === "split-commentary" || rawCropMode === "center-fill" ? rawCropMode : "center-fill";
        const intelligentFocalX = Number.isFinite(Number(raw.cropFocalX)) ? Math.max(15, Math.min(85, Math.round(Number(raw.cropFocalX)))) : 50;
        return {
          id: `clip_${Date.now()}_${idx}`,
          title: String(raw.title || `Viral Clip ${idx + 1} #Shorts`).slice(0, 100),
          description: String(raw.description || "").slice(0, 1500),
          hashtags,
          startTime,
          endTime,
          startFormatted: formatSeconds(startTime),
          endFormatted: formatSeconds(endTime),
          viralityScore,
          hookStrength,
          pacingEnergy,
          emotionalPeak,
          replayValue,
          aiReasoning: String(raw.aiReasoning || "").slice(0, 800),
          hookOverlay: String(raw.hookOverlay || "WATCH UNTIL THE END").slice(0, 80),
          captionStyle: defaultCaptionPreset,
          captionFontSize: 28,
          captionYPosition: 72,
          captions,
          editingCues,
          cropMode: intelligentCropMode,
          cropFocalX: intelligentFocalX,
          cropZoom: 1,
          copyrightSafe: true,
          copyrightAudioMode: "safe-muted",
          copyrightAttribution: true,
          status: "ready",
          privacyStatus: "public",
          sandboxMode: false,
          createdAt: now,
          updatedAt: now
        };
      });
      if (res.writableEnded || res.destroyed) {
        return;
      }
      return res.json({
        metadata,
        modelUsed,
        groundedInVideo,
        fallbackGenerated,
        ...fallbackReason ? { fallbackReason } : {},
        clips
      });
    } catch (err) {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    } finally {
      res.off("close", onDisconnect);
    }
  });
  app.post("/api/clips/regenerate-hook", async (req, res) => {
    try {
      const { title, description, hookOverlay, nicheTone, brandVoicePrompt } = req.body;
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: [
          `Rewrite this YouTube Short's metadata for higher 3-second click-through and retention.`,
          `Current Title: ${title || ""}`,
          `Current Description: ${description || ""}`,
          `Current Hook Overlay: ${hookOverlay || ""}`,
          `Target Tone: ${nicheTone || "High-Energy"}`,
          brandVoicePrompt ? `Brand Voice: ${brandVoicePrompt}` : "",
          `Return a fresh punchier title (< 60 chars, must include #Shorts), SEO description, 6 hashtags, and a 3-6 word uppercase hookOverlay.`
        ].filter(Boolean).join("\n"),
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              description: { type: Type.STRING },
              hookOverlay: { type: Type.STRING },
              hashtags: { type: Type.ARRAY, items: { type: Type.STRING } }
            },
            required: ["title", "description", "hookOverlay", "hashtags"]
          }
        }
      });
      const data = parseModelJson(response.text, {});
      return res.json({ ...data, modelUsed: "gemini-3.5-flash-lite" });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  app.post("/api/ai/analyze-media", async (req, res) => {
    try {
      const { mediaBase64, mimeType, youtubeUrl, prompt } = req.body;
      const ai = getAiClient();
      const parts = [];
      if (mediaBase64 && mimeType) {
        const cleanedBase64 = mediaBase64.replace(/^data:[^;]+;base64,/i, "").trim();
        parts.push({
          inlineData: {
            mimeType,
            data: cleanedBase64
          }
        });
      } else if (youtubeUrl) {
        const parsed = parseYouTubeUrl(youtubeUrl);
        if (!parsed.valid || !parsed.canonicalUrl) {
          return res.status(400).json({ error: parsed.error || "Invalid YouTube URL" });
        }
        parts.push({
          fileData: {
            fileUri: parsed.canonicalUrl,
            mimeType: "video/mp4"
          }
        });
      } else {
        return res.status(400).json({ error: "Provide either an uploaded image/video file or a YouTube URL." });
      }
      parts.push({
        text: prompt?.trim() || "Analyze this media for short-form video creators: evaluate visual hook, framing composition, subject clarity, lighting, and give 4 specific improvements to increase watch time and click-through rate."
      });
      let response = null;
      let modelUsed = "gemini-4-hydrogen";
      let groundedInVideo = Boolean(mediaBase64);
      let lastErr = null;
      const attemptTimeoutMs = youtubeUrl ? 45e3 : 2e4;
      for (const candidateModel of ["gemini-4-hydrogen", "gemini-3.5-flash-lite"]) {
        try {
          response = await withTimeout(
            (abortSignal) => ai.models.generateContent({
              model: candidateModel,
              contents: [{ role: "user", parts }],
              config: { abortSignal }
            }),
            attemptTimeoutMs,
            `Media analysis (${candidateModel})`
          );
          modelUsed = candidateModel;
          groundedInVideo = true;
          break;
        } catch (err) {
          lastErr = err;
          if (!isRetryableGeminiError(err)) throw err;
        }
      }
      if (!response && youtubeUrl) {
        const parsed = parseYouTubeUrl(youtubeUrl);
        if (parsed.valid && parsed.videoId && parsed.canonicalUrl) {
          const meta = await fetchYouTubeMetadata(parsed.canonicalUrl, parsed.videoId);
          const fallbackParts = [];
          try {
            const thumbRes = await fetch(meta.thumbnailUrl);
            if (thumbRes.ok) {
              const buf = Buffer.from(await thumbRes.arrayBuffer());
              fallbackParts.push({
                inlineData: {
                  mimeType: thumbRes.headers.get("content-type") || "image/jpeg",
                  data: buf.toString("base64")
                }
              });
            }
          } catch {
          }
          fallbackParts.push({
            text: `Video Title: "${meta.title}" by "${meta.channelName}".
${prompt?.trim() || "Analyze this YouTube video frame and packaging for short-form retention, visual hook strength, framing, and 4 concrete improvements."}`
          });
          response = await withTimeout(
            (abortSignal) => ai.models.generateContent({
              model: "gemini-3.5-flash-lite",
              contents: [{ role: "user", parts: fallbackParts }],
              config: { abortSignal }
            }),
            2e4,
            "Media analysis thumbnail fallback (gemini-3.5-flash-lite)"
          );
          modelUsed = "gemini-3.5-flash-lite";
          groundedInVideo = false;
        }
      }
      if (!response) {
        throw lastErr || new Error("Media analysis failed.");
      }
      return res.json({
        analysis: response.text ?? "",
        modelUsed,
        groundedInVideo
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  app.post("/api/ai/transcribe", async (req, res) => {
    try {
      const { audioBase64, mimeType } = req.body;
      if (!audioBase64 || !mimeType) {
        return res.status(400).json({ error: "Audio data and MIME type are required." });
      }
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: "gemini-3.5-transcribe",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64
              }
            },
            {
              text: "Transcribe this audio accurately with clean punctuation and speaker breaks suitable for Shorts captions."
            }
          ]
        }
      });
      return res.json({
        transcript: response.text ?? "",
        modelUsed: "gemini-3.5-transcribe"
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  app.post("/api/ai/generate-image", async (req, res) => {
    try {
      const {
        prompt,
        aspectRatio = "9:16",
        imageSize = "1K"
      } = req.body;
      if (!prompt?.trim()) {
        return res.status(400).json({ error: "Enter a visual prompt to generate artwork." });
      }
      const allowedRatios = /* @__PURE__ */ new Set(["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9", "21:9"]);
      const allowedSizes = /* @__PURE__ */ new Set(["1K", "2K", "4K"]);
      const safeRatio = allowedRatios.has(aspectRatio) ? aspectRatio : "9:16";
      const safeSize = allowedSizes.has(imageSize) ? imageSize : "1K";
      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: "gemini-nano-banana-3",
        contents: {
          parts: [{ text: prompt.trim() }]
        },
        config: {
          imageConfig: {
            aspectRatio: safeRatio,
            imageSize: safeSize
          }
        }
      });
      let imageDataUrl = null;
      let notes = "";
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.thought) continue;
        if (part.inlineData?.data) {
          const mime = part.inlineData.mimeType ?? "image/png";
          imageDataUrl = `data:${mime};base64,${part.inlineData.data}`;
        } else if (part.text) {
          notes += part.text;
        }
      }
      if (!imageDataUrl) {
        return res.status(502).json({
          error: "Model completed without returning an image part. Try refining your prompt."
        });
      }
      return res.json({
        imageDataUrl,
        notes,
        aspectRatio: safeRatio,
        imageSize: safeSize,
        modelUsed: "gemini-nano-banana-3"
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  app.post("/api/ai/generate-video", async (req, res) => {
    try {
      const {
        prompt,
        aspectRatio = "9:16",
        duration = "5s",
        resolution = "720p"
      } = req.body;
      if (!prompt?.trim()) {
        return res.status(400).json({ error: "Enter a B-roll scene prompt to generate video." });
      }
      const safeRatio = aspectRatio === "16:9" ? "16:9" : "9:16";
      const safeDuration = /^([3-9]|1[0-5])s$/.test(duration) ? duration : "5s";
      const allowedResolutions = /* @__PURE__ */ new Set(["360p", "720p", "1080p"]);
      const safeResolution = allowedResolutions.has(String(resolution)) ? resolution : "720p";
      const ai = getAiClient();
      const interaction = await ai.interactions.create(
        {
          model: "gemini-omni-1.2-flash",
          input: prompt.trim(),
          background: false,
          store: false,
          stream: false,
          response_format: {
            type: "video",
            aspect_ratio: safeRatio,
            duration: safeDuration,
            resolution: safeResolution
          }
        },
        { timeout: 3e5 }
      );
      const videoPart = interaction.output_video;
      if (!videoPart?.data && !videoPart?.uri) {
        return res.status(502).json({
          error: "Video generation completed without returning video data."
        });
      }
      const mimeType = videoPart.mime_type || "video/mp4";
      const videoDataUrl = videoPart.data ? `data:${mimeType};base64,${videoPart.data}` : videoPart.uri;
      return res.json({
        videoDataUrl,
        aspectRatio: safeRatio,
        duration: safeDuration,
        resolution: safeResolution,
        modelUsed: "gemini-omni-1.2-flash"
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  app.post("/api/ai/deep-strategy", async (req, res) => {
    try {
      const { query, channelContext } = req.body;
      if (!query?.trim()) {
        return res.status(400).json({ error: "Enter a channel or clip strategy question." });
      }
      const ai = getAiClient();
      const strategyPrompt = [
        channelContext ? `Channel / Project Context:
${channelContext}
` : "",
        `Creator Question:
${query.trim()}`
      ].filter(Boolean).join("\n");
      const systemInstruction = "You are a senior YouTube Shorts growth strategist and retention analyst. Deliver concrete, structured, evidence-backed recommendations on hook mechanics, pacing, posting cadence, and A/B testing.";
      let response = null;
      let modelUsed = "gemini-4-hydrogen";
      let lastErr = null;
      const strategyAttempts = [
        { model: "gemini-4-hydrogen", thinkingLevel: ThinkingLevel.HIGH, timeoutMs: 22e3 },
        { model: "gemini-3.5-flash-lite", timeoutMs: 15e3 }
      ];
      for (const attempt of strategyAttempts) {
        try {
          response = await withTimeout(
            (abortSignal) => ai.models.generateContent({
              model: attempt.model,
              contents: strategyPrompt,
              config: {
                systemInstruction,
                abortSignal,
                ...attempt.thinkingLevel ? { thinkingConfig: { thinkingLevel: attempt.thinkingLevel } } : {}
              }
            }),
            attempt.timeoutMs,
            `Deep strategy (${attempt.model})`
          );
          modelUsed = attempt.model;
          break;
        } catch (err) {
          lastErr = err;
          if (!isRetryableGeminiError(err)) throw err;
        }
      }
      if (!response) {
        throw lastErr || new Error("Deep strategy analysis failed.");
      }
      return res.json({
        strategy: response.text ?? "",
        modelUsed
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  const formatYouTubeApiError = (status, rawBody, stepLabel) => {
    let parsedMsg = "";
    let reason = "";
    try {
      const parsed = JSON.parse(rawBody);
      parsedMsg = parsed?.error?.message || parsed?.error?.errors?.[0]?.message || "";
      reason = parsed?.error?.errors?.[0]?.reason || "";
    } catch {
      parsedMsg = rawBody.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }
    const lower = `${parsedMsg} ${reason}`.toLowerCase();
    if (status === 401 || lower.includes("invalid credentials") || lower.includes("unauthorized")) {
      return 'Your YouTube OAuth session expired. Click "Connect YouTube Channel" to authorize again and retry.';
    }
    if (reason === "youtubeSignupRequired" || lower.includes("signuprequired")) {
      return "This Google account does not have an active YouTube channel yet. Create a channel on youtube.com first, then retry.";
    }
    if (reason === "accessNotConfigured" || lower.includes("has not been used in project") || lower.includes("it is disabled")) {
      return `YouTube Data API v3 is not enabled for this Google Cloud project yet. Enable "YouTube Data API v3" in Google Cloud Console > APIs & Services, wait 1 minute, and retry. (${parsedMsg.slice(0, 180)})`;
    }
    if (reason === "quotaExceeded" || lower.includes("quota")) {
      return "YouTube Data API v3 daily upload quota has been reached for this project. Retry after quota resets.";
    }
    if (reason === "uploadLimitExceeded") {
      return "Your YouTube channel has reached its daily upload limit. Try again later or verify your channel phone number in YouTube Studio.";
    }
    return parsedMsg ? `YouTube ${stepLabel} failed (HTTP ${status}): ${parsedMsg.slice(0, 260)}` : `YouTube ${stepLabel} failed (HTTP ${status}).`;
  };
  const isAllowedYouTubeUploadUrl = (candidate) => {
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === "https:" && (parsed.hostname === "www.googleapis.com" || parsed.hostname === "upload.googleapis.com") && !parsed.username && !parsed.password && !parsed.port && parsed.pathname === "/upload/youtube/v3/videos";
    } catch {
      return false;
    }
  };
  app.post("/api/youtube/publish/init", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const {
        title,
        description,
        hashtags = [],
        privacyStatus = "public",
        scheduledFor,
        videoSize,
        videoMimeType = "video/webm"
      } = req.body;
      if (!title?.trim()) {
        return res.status(400).json({ error: "A Short title is required before publishing." });
      }
      const payload = buildYouTubePublishPayload(
        { title, description: description || "", hashtags },
        { privacyStatus, scheduledFor }
      );
      const authHeader = extractGoogleBearerAuth(req);
      if (authHeader) {
        const safeMime = normalizeUploadVideoMimeType(videoMimeType);
        const byteLength = Number(videoSize) || 0;
        if (byteLength < 100) {
          return res.status(400).json({
            error: "Rendered 9:16 video was empty. Please retry rendering before uploading."
          });
        }
        const initHeaders = {
          Authorization: authHeader,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": safeMime,
          "X-Upload-Content-Length": String(byteLength)
        };
        const initRes = await fetch(payload.endpoint, {
          method: "POST",
          headers: initHeaders,
          body: JSON.stringify(payload.body),
          signal: AbortSignal.timeout(25e3)
        });
        if (!initRes.ok) {
          const errBody = await initRes.text();
          return res.status(initRes.status).json({
            error: formatYouTubeApiError(initRes.status, errBody, "upload init"),
            requestLog: JSON.stringify(
              { step: "resumable_init", endpoint: payload.endpoint, payload: payload.body },
              null,
              2
            )
          });
        }
        const uploadSessionUrl = initRes.headers.get("location");
        if (!uploadSessionUrl || !isAllowedYouTubeUploadUrl(uploadSessionUrl)) {
          return res.status(502).json({
            error: "YouTube did not return a valid resumable upload Location URL."
          });
        }
        return res.json({
          mode: "youtube",
          uploadSessionUrl,
          mimeType: safeMime,
          payload: payload.body
        });
      }
      const sandboxId = `sbx_${Date.now().toString(36)}`;
      const requestLog = JSON.stringify(
        {
          mode: "sandbox_preview_not_uploaded",
          uploadedToYouTube: false,
          reason: 'YouTube Channel OAuth is not connected yet. Click "Connect YouTube Channel" in Schedule & Auto-Post or Settings to upload real videos to your channel.',
          validatedEndpoint: payload.endpoint,
          method: payload.method,
          body: payload.body
        },
        null,
        2
      );
      return res.json({
        mode: "sandbox",
        uploadedToYouTube: false,
        status: scheduledFor ? "scheduled" : "published",
        youtubeVideoId: sandboxId,
        requestLog
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to initialize YouTube upload."
      });
    }
  });
  app.post(
    "/api/youtube/publish/upload",
    express.raw({
      type: ["application/octet-stream", "video/webm", "video/mp4", "video/*"],
      limit: "50mb"
    }),
    async (req, res) => {
      try {
        const authHeader = extractGoogleBearerAuth(req);
        const uploadSessionUrl = String(req.headers["x-upload-session-url"] || "");
        const safeMime = normalizeUploadVideoMimeType(
          String(req.headers["x-video-mime-type"] || req.headers["content-type"] || "video/webm")
        );
        if (!authHeader) {
          return res.status(401).json({ error: "YouTube OAuth authorization token required." });
        }
        if (!isAllowedYouTubeUploadUrl(uploadSessionUrl)) {
          return res.status(400).json({ error: "Invalid YouTube resumable upload session URL." });
        }
        const videoBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const range = String(req.headers["x-upload-range"] || "");
        if (range ? !validUploadRange(range, videoBuffer.length) : videoBuffer.length < 100) {
          return res.status(400).json({ error: "Invalid video payload or byte range." });
        }
        const uploadRes = await fetch(uploadSessionUrl, {
          method: "PUT",
          redirect: "manual",
          headers: {
            Authorization: authHeader,
            "Content-Type": safeMime,
            "Content-Length": String(videoBuffer.length),
            ...range ? { "Content-Range": range } : {}
          },
          body: new Uint8Array(videoBuffer),
          signal: AbortSignal.timeout(9e4)
        });
        const retryAfter = uploadRes.headers.get("retry-after");
        if (retryAfter) res.set("Retry-After", retryAfter);
        if (uploadRes.status === 308) {
          return res.json({ nextOffset: confirmedBytes(uploadRes.headers.get("range")) });
        }
        const uploadText = await uploadRes.text();
        let ytJson = {};
        try {
          ytJson = JSON.parse(uploadText);
        } catch {
        }
        if (!uploadRes.ok || !ytJson.id) {
          return res.status(uploadRes.status || 502).json({
            error: formatYouTubeApiError(uploadRes.status || 502, uploadText, "binary upload")
          });
        }
        const realVideoId = ytJson.id;
        return res.json({
          mode: "youtube",
          uploadedToYouTube: true,
          youtubeVideoId: realVideoId,
          youtubeUrl: `https://www.youtube.com/shorts/${realVideoId}`,
          studioUrl: `https://studio.youtube.com/video/${realVideoId}/edit`,
          bytesUploaded: videoBuffer.length
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : "Binary video upload to YouTube failed."
        });
      }
    }
  );
  app.post("/api/youtube/publish", async (req, res) => {
    try {
      const {
        title,
        description,
        hashtags = [],
        privacyStatus = "public",
        scheduledFor,
        videoBase64,
        videoMimeType = "video/webm"
      } = req.body;
      if (!title?.trim()) {
        return res.status(400).json({ error: "A Short title is required before publishing." });
      }
      const payload = buildYouTubePublishPayload(
        {
          title,
          description: description || "",
          hashtags
        },
        { privacyStatus, scheduledFor }
      );
      const authHeader = extractGoogleBearerAuth(req);
      if (authHeader) {
        if (!videoBase64 || typeof videoBase64 !== "string" || videoBase64.length < 100) {
          return res.status(400).json({
            error: "Rendered 9:16 video data is required to upload directly to YouTube. Please wait for video rendering to complete and retry."
          });
        }
        const videoBuffer = Buffer.from(videoBase64, "base64");
        const safeMime = videoMimeType === "video/mp4" || videoMimeType === "video/webm" ? videoMimeType : "video/webm";
        const initRes = await fetch(payload.endpoint, {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": safeMime,
            "X-Upload-Content-Length": String(videoBuffer.length)
          },
          body: JSON.stringify(payload.body)
        });
        if (!initRes.ok) {
          const errBody = await initRes.text();
          return res.status(initRes.status).json({
            error: formatYouTubeApiError(initRes.status, errBody, "upload init"),
            requestLog: JSON.stringify(
              { step: "resumable_init", endpoint: payload.endpoint, payload: payload.body },
              null,
              2
            )
          });
        }
        const uploadSessionUrl = initRes.headers.get("location");
        if (!uploadSessionUrl || !isAllowedYouTubeUploadUrl(uploadSessionUrl)) {
          return res.status(502).json({
            error: "YouTube did not return a resumable upload Location URL."
          });
        }
        const uploadRes = await fetch(uploadSessionUrl, {
          method: "PUT",
          headers: {
            Authorization: authHeader,
            "Content-Type": safeMime,
            "Content-Length": String(videoBuffer.length)
          },
          body: new Uint8Array(videoBuffer)
        });
        const uploadText = await uploadRes.text();
        let ytJson = {};
        try {
          ytJson = JSON.parse(uploadText);
        } catch {
        }
        if (!uploadRes.ok || !ytJson.id) {
          return res.status(uploadRes.status || 502).json({
            error: formatYouTubeApiError(uploadRes.status || 502, uploadText, "binary upload"),
            requestLog: JSON.stringify(
              {
                step: "resumable_binary_put",
                bytesAttempted: videoBuffer.length,
                mimeType: safeMime,
                status: uploadRes.status
              },
              null,
              2
            )
          });
        }
        const realVideoId = ytJson.id;
        return res.json({
          mode: "youtube",
          uploadedToYouTube: true,
          status: scheduledFor ? "scheduled" : "published",
          youtubeVideoId: realVideoId,
          youtubeUrl: `https://www.youtube.com/shorts/${realVideoId}`,
          studioUrl: `https://studio.youtube.com/video/${realVideoId}/edit`,
          requestLog: JSON.stringify(
            {
              mode: "youtube_resumable_v3_uploaded",
              youtubeVideoId: realVideoId,
              youtubeUrl: `https://www.youtube.com/shorts/${realVideoId}`,
              bytesUploaded: videoBuffer.length,
              mimeType: safeMime,
              payload: payload.body
            },
            null,
            2
          )
        });
      }
      const sandboxId = `sbx_${Date.now().toString(36)}`;
      const requestLog = JSON.stringify(
        {
          mode: "sandbox_preview_not_uploaded",
          uploadedToYouTube: false,
          reason: 'YouTube Channel OAuth is not connected yet. Click "Connect YouTube Channel" in Schedule & Auto-Post or Settings to upload real videos to your channel.',
          validatedEndpoint: payload.endpoint,
          method: payload.method,
          body: payload.body
        },
        null,
        2
      );
      return res.json({
        mode: "sandbox",
        uploadedToYouTube: false,
        status: scheduledFor ? "scheduled" : "published",
        youtubeVideoId: sandboxId,
        requestLog
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to process publish request."
      });
    }
  });
  app.get("/api/drive/files", async (req, res) => {
    const token = extractGoogleBearerAuth(req);
    if (!token) {
      return res.status(401).json({ error: "Google Drive access token required. Sign in with Google first." });
    }
    try {
      const q = encodeURIComponent(
        "trashed = false and (mimeType contains 'video/' or mimeType = 'application/json' or mimeType = 'text/plain' or name contains 'ClipPulse')"
      );
      const fields = encodeURIComponent(
        "files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink)"
      );
      const driveRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?pageSize=20&orderBy=modifiedTime%20desc&q=${q}&fields=${fields}`,
        { headers: { Authorization: token } }
      );
      const data = await driveRes.json();
      if (!driveRes.ok) {
        return res.status(driveRes.status).json({
          error: data?.error?.message || "Unable to list Google Drive files."
        });
      }
      return res.json(data);
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Google Drive request failed."
      });
    }
  });
  app.post("/api/drive/export", async (req, res) => {
    const token = extractGoogleBearerAuth(req);
    if (!token) {
      return res.status(401).json({ error: "Google Drive access token required." });
    }
    const { fileName, content, mimeType = "text/plain" } = req.body;
    if (!fileName?.trim() || typeof content !== "string") {
      return res.status(400).json({ error: "fileName and content are required." });
    }
    try {
      const boundary = `clippulse_boundary_${Date.now()}`;
      const metadata = JSON.stringify({
        name: fileName.trim().slice(0, 120),
        mimeType
      });
      const multipartBody = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        metadata,
        `--${boundary}`,
        `Content-Type: ${mimeType}; charset=UTF-8`,
        "",
        content,
        `--${boundary}--`
      ].join("\r\n");
      const driveRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink,modifiedTime",
        {
          method: "POST",
          headers: {
            Authorization: token,
            "Content-Type": `multipart/related; boundary=${boundary}`
          },
          body: multipartBody
        }
      );
      const data = await driveRes.json();
      if (!driveRes.ok) {
        return res.status(driveRes.status).json({
          error: data?.error?.message || "Failed to upload file to Google Drive."
        });
      }
      return res.json({ file: data });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Google Drive export failed."
      });
    }
  });
  app.post("/api/drive/upload/init", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = extractDriveBearerAuth(req);
    if (!token) {
      return res.status(401).json({ error: "Google Drive access token required." });
    }
    try {
      const {
        fileName = "ClipPulse_Short.mp4",
        mimeType = "video/mp4",
        fileSize
      } = req.body || {};
      const byteLength = Number(fileSize);
      if (!Number.isSafeInteger(byteLength) || byteLength < 1) {
        return res.status(400).json({ error: "A valid non-empty fileSize is required." });
      }
      const cleanMime = String(mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";
      const safeName = String(fileName || "ClipPulse_Short.mp4").trim().slice(0, 140) || "ClipPulse_Short.mp4";
      const initRes = await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,modifiedTime",
        {
          method: "POST",
          redirect: "manual",
          headers: {
            Authorization: token,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": cleanMime,
            "X-Upload-Content-Length": String(byteLength)
          },
          body: JSON.stringify({ name: safeName, mimeType: cleanMime }),
          signal: AbortSignal.timeout(25e3)
        }
      );
      if (initRes.status === 401) {
        return res.status(401).json({
          error: 'Your Google Drive session expired. Click "Connect Google Drive" again and retry.'
        });
      }
      const uploadSessionUrl = initRes.headers.get("location") || "";
      if (!initRes.ok) {
        const rawErr = await initRes.text().catch(() => "");
        let msg = "";
        try {
          msg = JSON.parse(rawErr)?.error?.message || "";
        } catch {
          msg = rawErr.slice(0, 220);
        }
        return res.status(initRes.status).json({
          error: msg || `Failed to start Google Drive upload session (HTTP ${initRes.status}).`
        });
      }
      if (!isAllowedDriveUploadUrl(uploadSessionUrl)) {
        return res.status(502).json({
          error: "Google Drive did not return a valid resumable upload Location URL."
        });
      }
      return res.json({ uploadSessionUrl });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to initialize Google Drive upload."
      });
    }
  });
  app.post(
    "/api/drive/upload/chunk",
    express.raw({ type: "*/*", limit: "6mb" }),
    async (req, res) => {
      res.set("Cache-Control", "no-store");
      const token = extractDriveBearerAuth(req);
      if (!token) {
        return res.status(401).json({ error: "Google Drive access token required." });
      }
      try {
        const uploadSessionUrl = String(req.headers["x-upload-session-url"] || "").trim();
        const range = String(req.headers["x-upload-range"] || "").trim();
        const cleanMime = String(req.headers["x-video-mime-type"] || "video/mp4").split(";")[0].trim() || "video/mp4";
        if (!isAllowedDriveUploadUrl(uploadSessionUrl)) {
          return res.status(400).json({ error: "Invalid Google Drive resumable upload session URL." });
        }
        const chunkBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (range ? !validUploadRange(range, chunkBuffer.length, 6 * 1024 * 1024) : chunkBuffer.length < 1) {
          return res.status(400).json({ error: "Invalid Drive upload chunk payload or byte range." });
        }
        const uploadRes = await fetch(uploadSessionUrl, {
          method: "PUT",
          redirect: "manual",
          headers: {
            Authorization: token,
            "Content-Type": cleanMime,
            "Content-Length": String(chunkBuffer.length),
            ...range ? { "Content-Range": range } : {}
          },
          body: new Uint8Array(chunkBuffer),
          signal: AbortSignal.timeout(9e4)
        });
        const retryAfter = uploadRes.headers.get("retry-after");
        if (retryAfter) res.set("Retry-After", retryAfter);
        if (uploadRes.status === 308) {
          return res.json({
            done: false,
            nextOffset: confirmedBytes(uploadRes.headers.get("range"))
          });
        }
        if (uploadRes.status === 401) {
          return res.status(401).json({
            error: 'Your Google Drive session expired. Click "Connect Google Drive" again and retry.'
          });
        }
        const rawText = await uploadRes.text().catch(() => "");
        let driveJson = {};
        try {
          driveJson = JSON.parse(rawText);
        } catch {
        }
        if (uploadRes.status === 200 || uploadRes.status === 201) {
          return res.json({ done: true, file: driveJson });
        }
        return res.status(uploadRes.status || 502).json({
          error: driveJson?.error?.message || `Failed to upload MP4 chunk to Google Drive (HTTP ${uploadRes.status || 502}).`
        });
      } catch (err) {
        return res.status(500).json({
          error: err instanceof Error ? err.message : "Google Drive chunk upload failed."
        });
      }
    }
  );
  app.post("/api/automation/n8n-webhook", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { webhookUrl, project, clips, privacyStatus = "public" } = req.body || {};
      const urlCheck = validateN8nWebhookUrl(webhookUrl || "", { isProd: IS_PROD });
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        return res.status(400).json({
          ok: false,
          error: urlCheck.error || "Invalid n8n webhook URL."
        });
      }
      const parsedWebhook = new URL(urlCheck.normalizedUrl);
      const hostname = parsedWebhook.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      if (hostname !== "localhost") {
        let resolvedAddresses = [];
        try {
          resolvedAddresses = await dns.lookup(hostname, { all: true });
        } catch {
          return res.status(400).json({
            ok: false,
            error: "Could not resolve the n8n webhook hostname."
          });
        }
        if (resolvedAddresses.length === 0 || resolvedAddresses.some((entry) => isBlockedIpAddress(entry.address))) {
          return res.status(400).json({
            ok: false,
            error: "Webhook target resolves to a blocked private or loopback IP address."
          });
        }
      }
      if (!Array.isArray(clips) || clips.length === 0) {
        return res.status(400).json({
          ok: false,
          error: "At least one clip is required to dispatch to n8n."
        });
      }
      const payload = buildN8nWebhookPayload({
        project,
        clips,
        privacyStatus
      });
      const webhookRes = await fetch(urlCheck.normalizedUrl, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "ClipPulse-AI-n8n-Bridge/1.0"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15e3)
      });
      const rawText = await webhookRes.text().catch(() => "");
      const responsePreview = rawText.trim().slice(0, 400);
      if (webhookRes.status >= 300 && webhookRes.status < 400) {
        return res.status(502).json({
          ok: false,
          status: webhookRes.status,
          error: "n8n webhook returned an unexpected redirect response."
        });
      }
      if (!webhookRes.ok) {
        return res.status(webhookRes.status >= 400 ? webhookRes.status : 502).json({
          ok: false,
          status: webhookRes.status,
          error: `n8n webhook returned HTTP ${webhookRes.status}${responsePreview ? `: ${responsePreview}` : ""}`,
          responsePreview
        });
      }
      return res.json({
        ok: true,
        status: webhookRes.status,
        clipsSent: payload.clips.length,
        responsePreview
      });
    } catch (err) {
      const isTimeout = err instanceof DOMException && err.name === "TimeoutError";
      return res.status(isTimeout ? 504 : 502).json({
        ok: false,
        status: isTimeout ? 504 : 502,
        error: isTimeout ? "n8n webhook timed out after 15 seconds." : err instanceof Error ? err.message : "Failed to reach n8n automation webhook."
      });
    }
  });
  app.post("/api/drive/to-youtube", async (req, res) => {
    const ytBearer = extractGoogleBearerAuth(req);
    if (!ytBearer) {
      return res.status(401).json({ error: "YouTube OAuth access token required." });
    }
    const driveHeaderRaw = String(req.headers["x-drive-access-token"] || "").trim();
    const driveBearer = driveHeaderRaw ? driveHeaderRaw.startsWith("Bearer ") ? driveHeaderRaw : `Bearer ${driveHeaderRaw}` : ytBearer;
    const {
      driveFileId,
      title,
      description = "",
      tags = [],
      privacyStatus = "public",
      scheduledFor,
      mimeType = "video/mp4"
    } = req.body || {};
    if (!driveFileId || !/^[a-zA-Z0-9_-]{8,128}$/.test(String(driveFileId))) {
      return res.status(400).json({ error: "Valid Google Drive file ID is required." });
    }
    if (!title?.trim()) {
      return res.status(400).json({ error: "A Short title is required before uploading to YouTube." });
    }
    const clientAbort = new AbortController();
    const onDisconnect = () => {
      if (!res.writableEnded) {
        clientAbort.abort(new Error("Client disconnected during Drive-to-YouTube transfer."));
      }
    };
    res.on("close", onDisconnect);
    req.on("close", () => {
      if (!res.writableEnded && (res.destroyed || req.socket?.destroyed)) {
        onDisconnect();
      }
    });
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    const sendEvent = (payload) => {
      if (res.writableEnded || clientAbort.signal.aborted) return;
      res.write(`data: ${JSON.stringify(payload)}

`);
    };
    let reader = null;
    try {
      sendEvent({
        type: "progress",
        phase: "uploading",
        phasePercent: 2,
        bytesUploaded: 0,
        bytesTotal: 0,
        message: "Reading video metadata from Google Drive\u2026"
      });
      const metaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType,size`,
        {
          headers: { Authorization: driveBearer },
          signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(15e3)])
        }
      );
      if (!metaRes.ok) {
        const errText = await metaRes.text().catch(() => "");
        const msg = metaRes.status === 401 ? "Google Drive session expired while reading source video. Reconnect Drive and retry." : `Unable to read Google Drive file metadata (HTTP ${metaRes.status}): ${errText.slice(0, 180)}`;
        sendEvent({ type: "error", status: metaRes.status, error: msg });
        return res.end();
      }
      const metaJson = await metaRes.json().catch(() => ({}));
      let totalBytes = Number(metaJson.size || 0);
      const resolvedMime = normalizeUploadVideoMimeType(metaJson.mimeType || mimeType || "video/mp4");
      const driveMediaRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
        {
          headers: { Authorization: driveBearer },
          signal: clientAbort.signal
        }
      );
      if (!driveMediaRes.ok || !driveMediaRes.body) {
        const errText = await driveMediaRes.text().catch(() => "");
        const msg = driveMediaRes.status === 401 ? "Google Drive session expired while streaming video bytes. Reconnect Drive and retry." : `Google Drive download failed (HTTP ${driveMediaRes.status}): ${errText.slice(0, 180)}`;
        sendEvent({ type: "error", status: driveMediaRes.status || 502, error: msg });
        return res.end();
      }
      if (!totalBytes) {
        totalBytes = Number(driveMediaRes.headers.get("content-length") || 0);
      }
      const ytPayload = buildYouTubePublishPayload(
        {
          title: title.trim(),
          description: description || "",
          hashtags: Array.isArray(tags) ? tags : []
        },
        { privacyStatus, scheduledFor }
      );
      const initHeaders = {
        Authorization: ytBearer,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": resolvedMime
      };
      if (totalBytes > 0) {
        initHeaders["X-Upload-Content-Length"] = String(totalBytes);
      }
      const initRes = await fetch(ytPayload.endpoint, {
        method: "POST",
        headers: initHeaders,
        body: JSON.stringify(ytPayload.body),
        signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(25e3)])
      });
      if (!initRes.ok) {
        const errBody = await initRes.text().catch(() => "");
        sendEvent({
          type: "error",
          status: initRes.status,
          error: formatYouTubeApiError(initRes.status, errBody, "upload init")
        });
        return res.end();
      }
      const uploadSessionUrl = initRes.headers.get("location");
      if (!uploadSessionUrl || !isAllowedYouTubeUploadUrl(uploadSessionUrl)) {
        sendEvent({
          type: "error",
          status: 502,
          error: "YouTube did not return a valid resumable upload Location URL."
        });
        return res.end();
      }
      sendEvent({
        type: "progress",
        phase: "uploading",
        phasePercent: 5,
        bytesUploaded: 0,
        bytesTotal: totalBytes,
        message: "Streaming Drive video into YouTube resumable upload\u2026"
      });
      const CHUNK_BYTES2 = 4 * 1024 * 1024;
      reader = driveMediaRes.body.getReader();
      let pendingParts = [];
      let pendingLen = 0;
      let driveDone = false;
      let offset = 0;
      let youtubeVideoId = "";
      while (!clientAbort.signal.aborted) {
        while (!driveDone && pendingLen < CHUNK_BYTES2) {
          const { done, value } = await reader.read();
          if (done) {
            driveDone = true;
            break;
          }
          if (value && value.byteLength > 0) {
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            pendingParts.push(buf);
            pendingLen += buf.length;
          }
        }
        if (pendingLen === 0 && driveDone) {
          break;
        }
        const merged = pendingParts.length === 1 ? pendingParts[0] : Buffer.concat(pendingParts, pendingLen);
        const takeLen = driveDone ? merged.length : Math.min(CHUNK_BYTES2, merged.length);
        let chunkBuf = merged.subarray(0, takeLen);
        if (merged.length > takeLen) {
          const rem = merged.subarray(takeLen);
          pendingParts = [rem];
          pendingLen = rem.length;
        } else {
          pendingParts = [];
          pendingLen = 0;
        }
        const isFinalUnknownTotal = driveDone && !totalBytes;
        const knownTotal = totalBytes > 0 ? totalBytes : isFinalUnknownTotal ? offset + chunkBuf.length : 0;
        let chunkUploaded = false;
        let attempt = 0;
        while (!chunkUploaded && !clientAbort.signal.aborted) {
          attempt += 1;
          const endByte = offset + chunkBuf.length - 1;
          const contentRange = knownTotal > 0 ? `bytes ${offset}-${endByte}/${knownTotal}` : `bytes ${offset}-${endByte}/*`;
          const putRes = await fetch(uploadSessionUrl, {
            method: "PUT",
            redirect: "manual",
            headers: {
              Authorization: ytBearer,
              "Content-Type": resolvedMime,
              "Content-Length": String(chunkBuf.length),
              "Content-Range": contentRange
            },
            body: new Uint8Array(chunkBuf),
            signal: AbortSignal.any([clientAbort.signal, AbortSignal.timeout(95e3)])
          });
          if (putRes.status === 308) {
            const rangeHeader = putRes.headers.get("range");
            const confirmed = confirmedBytes(rangeHeader);
            const expectedEnd = offset + chunkBuf.length;
            const nextOffset = confirmed !== null && confirmed >= offset && confirmed <= expectedEnd ? confirmed : expectedEnd;
            if (nextOffset < expectedEnd) {
              const unsent = chunkBuf.subarray(nextOffset - offset);
              pendingParts.unshift(unsent);
              pendingLen += unsent.length;
            }
            offset = nextOffset;
            chunkUploaded = true;
            const pct = totalBytes > 0 ? Math.max(6, Math.min(99, Math.round(offset / totalBytes * 100))) : driveDone ? 99 : 50;
            sendEvent({
              type: "progress",
              phase: "uploading",
              phasePercent: pct,
              bytesUploaded: offset,
              bytesTotal: totalBytes || offset,
              message: `Uploaded ${(offset / (1024 * 1024)).toFixed(1)} MB to YouTube (${pct}%)\u2026`
            });
            break;
          }
          if (putRes.ok) {
            const uploadText = await putRes.text().catch(() => "");
            let ytJson = {};
            try {
              ytJson = JSON.parse(uploadText);
            } catch {
            }
            if (!ytJson.id) {
              sendEvent({
                type: "error",
                status: 502,
                error: "YouTube upload completed without returning a video ID."
              });
              return res.end();
            }
            youtubeVideoId = ytJson.id;
            offset += chunkBuf.length;
            chunkUploaded = true;
            break;
          }
          const retryable = putRes.status === 408 || putRes.status === 429 || putRes.status >= 500;
          if (retryable && attempt <= 3 && !clientAbort.signal.aborted) {
            const ra = Number(putRes.headers.get("retry-after") || "");
            const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(15e3, ra * 1e3) : Math.min(8e3, 1e3 * 2 ** (attempt - 1));
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          const errText = await putRes.text().catch(() => "");
          sendEvent({
            type: "error",
            status: putRes.status || 502,
            error: formatYouTubeApiError(putRes.status || 502, errText, "chunked upload")
          });
          return res.end();
        }
        if (youtubeVideoId) {
          break;
        }
      }
      if (clientAbort.signal.aborted) {
        return res.end();
      }
      if (!youtubeVideoId) {
        sendEvent({
          type: "error",
          status: 502,
          error: "Drive-to-YouTube stream ended before YouTube confirmed video ID."
        });
        return res.end();
      }
      const finalTotal = totalBytes || offset;
      sendEvent({
        type: "done",
        youtubeVideoId,
        youtubeShortUrl: `https://www.youtube.com/shorts/${youtubeVideoId}`,
        bytesUploaded: offset,
        bytesTotal: finalTotal
      });
      return res.end();
    } catch (err) {
      if (!clientAbort.signal.aborted) {
        const errMsg = err instanceof Error ? err.message : "Drive-to-YouTube stream transfer failed.";
        sendEvent({
          type: "error",
          status: 500,
          error: errMsg
        });
      }
      return res.end();
    } finally {
      if (reader) {
        try {
          await reader.cancel();
        } catch {
        }
        try {
          reader.releaseLock();
        } catch {
        }
      }
    }
  });
  app.delete("/api/drive/files/:fileId", async (req, res) => {
    const token = extractGoogleBearerAuth(req);
    if (!token) {
      return res.status(401).json({ error: "Google Drive access token required." });
    }
    const fileId = req.params.fileId;
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(fileId)) {
      return res.status(400).json({ error: "Invalid Google Drive file ID." });
    }
    try {
      const driveRes = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
        method: "DELETE",
        headers: { Authorization: token }
      });
      if (!driveRes.ok) {
        const data = await driveRes.json().catch(() => ({}));
        return res.status(driveRes.status).json({
          error: data?.error?.message || "Failed to delete Google Drive file."
        });
      }
      return res.json({ deleted: true, fileId });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to delete file from Drive."
      });
    }
  });
  let activeTranscodes = 0;
  const MAX_CONCURRENT_TRANSCODES = 2;
  app.post(
    "/api/video/transcode-mp4",
    express.raw({
      type: ["video/webm", "video/mp4", "application/octet-stream", "video/*"],
      limit: "60mb"
    }),
    async (req, res) => {
      if (activeTranscodes >= MAX_CONCURRENT_TRANSCODES) {
        return res.status(429).json({
          error: "MP4 transcoder is currently busy with 2 active jobs. Please retry in a few seconds."
        });
      }
      const inputBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (inputBuffer.length < 100) {
        return res.status(400).json({ error: "Input video payload was empty." });
      }
      activeTranscodes += 1;
      const uid = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const inPath = path.join(TRANSCODE_DIR, `transcode_in_${uid}.webm`);
      const outPath = path.join(TRANSCODE_DIR, `transcode_out_${uid}.mp4`);
      try {
        fs.writeFileSync(inPath, inputBuffer);
        await runFfmpegAsync(
          [
            "-y",
            "-loglevel",
            "error",
            "-i",
            inPath,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-ar",
            "44100",
            "-movflags",
            "+faststart",
            outPath
          ],
          9e4
        );
        if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 100) {
          return res.status(500).json({ error: "MP4 transcoding produced an empty file." });
        }
        const stat = fs.statSync(outPath);
        res.setHeader("Content-Type", "video/mp4");
        res.setHeader("Content-Length", String(stat.size));
        res.status(200);
        await new Promise((resolve, reject) => {
          const readStream = fs.createReadStream(outPath);
          readStream.on("error", reject);
          res.on("error", reject);
          res.on("finish", resolve);
          res.on("close", resolve);
          readStream.pipe(res);
        });
        return;
      } catch (err) {
        if (!res.headersSent) {
          return res.status(500).json({
            error: err instanceof Error ? err.message : "MP4 transcoding failed."
          });
        }
        return;
      } finally {
        activeTranscodes = Math.max(0, activeTranscodes - 1);
        try {
          if (fs.existsSync(inPath)) fs.unlinkSync(inPath);
        } catch {
        }
        try {
          if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        } catch {
        }
      }
    }
  );
  app.post("/api/clips/analyze-spotlight", async (req, res) => {
    try {
      const {
        videoTitle = "",
        nicheTone = "Comedy",
        durationSec = 30,
        captions = [],
        frames = []
      } = req.body;
      const safeDur = Math.max(4, Math.min(120, Number(durationSec) || 30));
      const sampleFrames = Array.isArray(frames) ? frames.filter(
        (f) => typeof f?.imageBase64 === "string" && f.imageBase64.length > 200 && f.imageBase64.length < 15e5
      ).slice(0, 8).map((f, idx) => {
        const raw = String(f.imageBase64);
        const mimeMatch = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
        const frameMime = mimeMatch?.[1]?.toLowerCase() || "image/jpeg";
        return {
          timeSec: Math.max(0, Math.min(safeDur, Number(f.timeSec) || idx * (safeDur / 6))),
          imageBase64: raw.replace(/^data:[^;]+;base64,/i, ""),
          mimeType: frameMime
        };
      }) : [];
      const captionLines = Array.isArray(captions) ? captions.slice(0, 20).map(
        (c, idx) => `[${Number(c.start ?? idx * 2).toFixed(1)}s-${Number(c.end ?? idx * 2 + 2).toFixed(1)}s] ${String(c.text || "").trim()}`
      ).filter(Boolean).join("\n") : "";
      const promptText = [
        `You are an expert vertical 9:16 video cinematographer specializing in active-speaker spotlighting for ${nicheTone} Shorts (including multi-character comedy scenes, Bollywood skits, interviews, and podcasts).`,
        `A horizontal 16:9 video frame loses outer characters when naively cropped to 9:16 center (only ~32% of width is visible!).`,
        `Analyze the ${sampleFrames.length > 0 ? "timestamped video frames and dialogue captions below" : "clip dialogue captions and context below"} and determine EXACTLY where the camera focal window should be centered at each beat so the speaking/reacting main characters stay inside the 9:16 frame (never cut off at left or right edges!).`,
        `Video Title: "${String(videoTitle).slice(0, 140)}"`,
        `Clip Duration: ${safeDur.toFixed(1)}s`,
        captionLines ? `Dialogue / Captions Timeline:
${captionLines}` : "",
        `Rules:`,
        `- Measure focalX carefully from 0 (far left edge of the 16:9 image) to 100 (far right edge of the 16:9 image).`,
        `- Measure focalY carefully from 20 (near top/head level) to 65 (lower torso); typically 32..48 keeps faces and comedic expressions nicely above bottom captions.`,
        `- If a speaker is standing on the left third, set focalX around 18..32. If on the right third, set focalX around 68..84. If centered, 45..55.`,
        `- Whenever the active speaker changes across timestamps or dialogue turns, emit a new keyframe at that timestamp so the 9:16 frame pans smoothly to spotlight who is speaking or reacting!`,
        `- If two characters stand wide apart and talk simultaneously in the same shot where tight cropping would cut one out, recommend cropMode="smart-blur" (or use zoom=1.0 and switch keyframes per speaker beat for cropMode="center-fill").`,
        `- Provide 2 to 6 ordered keyframes starting at time 0.`
      ].filter(Boolean).join("\n\n");
      const ai = getAiClient();
      const inputParts = [{ type: "text", text: promptText }];
      for (const frame of sampleFrames) {
        inputParts.push({
          type: "text",
          text: `Frame at t=${frame.timeSec.toFixed(2)}s (width 0=left..100=right, height 0=top..100=bottom):`
        });
        inputParts.push({
          type: "image",
          mime_type: frame.mimeType,
          data: frame.imageBase64
        });
      }
      const spotlightSchema = {
        type: "object",
        properties: {
          recommendedCropMode: {
            type: "string",
            description: "Recommended 9:16 layout: center-fill, smart-blur, or split-commentary"
          },
          sceneSummary: {
            type: "string",
            description: "1 concise sentence describing speaker positions & camera pan strategy."
          },
          keyframes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                time: { type: "number", description: "Relative seconds from clip start (0..duration)" },
                focalX: { type: "number", description: "Horizontal speaker center percentage 5..95" },
                focalY: { type: "number", description: "Vertical face/upper-body percentage 15..75" },
                zoom: { type: "number", description: "Dynamic crop scale 1.0..1.35" },
                speakerLabel: { type: "string", description: "Short speaker/character label" },
                reason: { type: "string", description: "Brief explanation of framing focus" }
              },
              required: ["time", "focalX", "focalY", "zoom", "speakerLabel"]
            }
          }
        },
        required: ["recommendedCropMode", "sceneSummary", "keyframes"]
      };
      let parsedResult = null;
      let modelUsed = "gemini-4-hydrogen";
      let lastErr = null;
      for (const modelCandidate of [
        { model: "gemini-4-hydrogen", timeoutMs: 25e3 },
        { model: "gemini-3.5-flash-lite", timeoutMs: 25e3 }
      ]) {
        const candidateModel = modelCandidate.model;
        try {
          const interaction = await withTimeout(
            (abortSignal) => ai.interactions.create(
              {
                model: candidateModel,
                input: inputParts.length === 1 ? promptText : inputParts,
                system_instruction: "You are a precision 9:16 vertical cinematography AI. Visually locate active speakers and return calibrated focalX (0..100), focalY (15..75), zoom, and keyframes JSON.",
                generation_config: {
                  thinking_level: "low"
                },
                store: false,
                response_format: {
                  type: "text",
                  mime_type: "application/json",
                  schema: spotlightSchema
                }
              },
              { signal: abortSignal }
            ),
            modelCandidate.timeoutMs,
            `Speaker spotlight (${candidateModel})`
          );
          const parsedCandidate = parseModelJson(interaction.output_text, {});
          if (Array.isArray(parsedCandidate.keyframes) && parsedCandidate.keyframes.length > 0) {
            parsedResult = parsedCandidate;
            modelUsed = candidateModel;
            break;
          }
        } catch (err) {
          lastErr = err;
          if (!isRetryableGeminiError(err)) {
            throw err;
          }
        }
      }
      if (!parsedResult || !Array.isArray(parsedResult.keyframes) || parsedResult.keyframes.length === 0) {
        if (lastErr) {
          const classified = classifyGeminiError(lastErr);
          return res.status(classified.status).json({ error: classified.message, code: classified.code });
        }
        return res.status(502).json({ error: "AI speaker analysis returned empty keyframes. Please retry." });
      }
      const rawMode = String(parsedResult.recommendedCropMode || "center-fill").toLowerCase();
      const recommendedCropMode = rawMode === "smart-blur" || rawMode === "split-commentary" || rawMode === "center-fill" ? rawMode : "center-fill";
      const normalizedKeyframes = parsedResult.keyframes.slice(0, 8).map((kf, idx) => ({
        time: Number(
          Math.max(0, Math.min(safeDur - 0.5, Number(kf.time) || (idx === 0 ? 0 : idx * (safeDur / 4)))).toFixed(1)
        ),
        focalX: Math.max(5, Math.min(95, Math.round(Number(kf.focalX) || 50))),
        focalY: Math.max(15, Math.min(75, Math.round(Number(kf.focalY) || 40))),
        zoom: Number(Math.max(1, Math.min(1.35, Number(kf.zoom) || 1.05)).toFixed(2)),
        speakerLabel: String(kf.speakerLabel || `Speaker ${idx + 1}`).trim().slice(0, 36),
        reason: String(kf.reason || "").trim().slice(0, 90)
      })).sort((a, b) => a.time - b.time);
      if (normalizedKeyframes.length > 0 && normalizedKeyframes[0].time > 0) {
        normalizedKeyframes[0] = { ...normalizedKeyframes[0], time: 0 };
      }
      return res.json({
        recommendedCropMode,
        sceneSummary: String(parsedResult.sceneSummary || "Dynamic speaker tracking calibrated.").slice(0, 240),
        keyframes: normalizedKeyframes,
        framesAnalyzed: sampleFrames.length,
        visionGrounded: sampleFrames.length > 0,
        modelUsed
      });
    } catch (err) {
      const classified = classifyGeminiError(err);
      return res.status(classified.status).json({ error: classified.message, code: classified.code });
    }
  });
  const resolveBridgeOrigin = (req) => {
    const appUrl = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
    if (appUrl && /^https?:\/\//i.test(appUrl)) {
      return appUrl;
    }
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const proto = forwardedProto || req.protocol || "https";
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`).split(",")[0].trim();
    return `${proto}://${host}`;
  };
  const extractColabToken = (req) => {
    const custom = String(req.headers["x-clippulse-token"] || "").trim();
    if (custom) return custom;
    const authHdr = String(req.headers.authorization || "").trim();
    if (authHdr.toLowerCase().startsWith("bearer ")) {
      return authHdr.slice(7).trim();
    }
    if (req.body && typeof req.body === "object" && typeof req.body.pairingToken === "string") {
      return String(req.body.pairingToken || "").trim();
    }
    return "";
  };
  const authenticateColabSession = (req) => {
    const candidateToken = extractColabToken(req);
    if (!candidateToken) return null;
    for (const session of colabSessions.values()) {
      if (timingSafeTokenMatch(session.pairingToken, candidateToken)) {
        return session;
      }
    }
    return null;
  };
  const buildSessionStatusPayload = (session, req) => {
    const nowMs = Date.now();
    const online = isColabWorkerOnline(session.worker.lastHeartbeatAt, nowMs, COLAB_WORKER_TTL_MS);
    const heartbeatAgeSec = session.worker.lastHeartbeatAt && Number.isFinite(Date.parse(session.worker.lastHeartbeatAt)) ? Math.max(0, Math.round((nowMs - Date.parse(session.worker.lastHeartbeatAt)) / 1e3)) : null;
    let queuedJobs = 0;
    let runningJobs = 0;
    for (const job of colabJobs.values()) {
      if (job.sessionId !== session.sessionId) continue;
      if (job.status === "queued") queuedJobs += 1;
      if (job.status === "claimed" || job.status === "rendering" || job.status === "encoding") runningJobs += 1;
    }
    const origin = resolveBridgeOrigin(req);
    return {
      sessionId: session.sessionId,
      mcpUrl: `${origin}/api/mcp`,
      bridgeBaseUrl: origin,
      paired: true,
      worker: {
        ...session.worker,
        online,
        heartbeatAgeSec
      },
      queuedJobs,
      runningJobs
    };
  };
  const executeMcpTool = (toolName, args, session, req) => {
    const origin = resolveBridgeOrigin(req);
    if (toolName === "colab_get_gpu_status") {
      return { payload: buildSessionStatusPayload(session, req) };
    }
    if (toolName === "colab_list_jobs") {
      const limit = Math.max(1, Math.min(25, Number(args.limit) || 12));
      const jobs = Array.from(colabJobs.values()).filter((j) => j.sessionId === session.sessionId).slice(-limit).reverse().map((j) => ({
        jobId: j.jobId,
        clipTitle: j.spec.clipTitle,
        status: j.status,
        progressPercent: j.progressPercent,
        stageLabel: j.stageLabel,
        gpuName: j.gpuName,
        encoderUsed: j.encoderUsed,
        outputBytes: j.outputBytes,
        createdAt: j.createdAt,
        updatedAt: j.updatedAt
      }));
      return { payload: { sessionId: session.sessionId, jobs } };
    }
    if (toolName === "colab_enqueue_render") {
      const spec = sanitizeColabJobSpec(args);
      const jobId = `cjob_${crypto.randomBytes(8).toString("hex")}`;
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const hasDriveSource = Boolean(spec.driveSourceFileId);
      const record = {
        jobId,
        sessionId: session.sessionId,
        spec,
        status: hasDriveSource ? "queued" : "awaiting_source",
        progressPercent: 4,
        stageLabel: hasDriveSource ? "Queued for Colab GPU\u2026" : "Waiting for source video upload\u2026",
        detailText: hasDriveSource ? `Ready for ${session.worker.gpuName || "Colab GPU"} via Google Drive` : "Upload source MP4 slice to dispatch to Colab GPU",
        hasSourceUploaded: hasDriveSource,
        sourceBytes: 0,
        outputBytes: 0,
        outputMimeType: "video/mp4",
        gpuName: session.worker.gpuName || "Colab GPU",
        encoderUsed: session.worker.nvencAvailable ? "h264_nvenc" : "libx264",
        error: null,
        createdAt: now,
        updatedAt: now
      };
      colabJobs.set(jobId, record);
      evictOverflowColabState();
      return { payload: { job: record } };
    }
    if (toolName === "colab_claim_next_job") {
      const now = (/* @__PURE__ */ new Date()).toISOString();
      if (typeof args.gpuName === "string" && args.gpuName.trim()) {
        session.worker.gpuName = args.gpuName.trim().slice(0, 64);
      }
      if (typeof args.nvencAvailable === "boolean") {
        session.worker.nvencAvailable = args.nvencAvailable;
      }
      session.worker.connected = true;
      session.worker.online = true;
      session.worker.lastHeartbeatAt = now;
      let nextJob = null;
      for (const candidate of colabJobs.values()) {
        if (candidate.sessionId === session.sessionId && candidate.status === "queued") {
          nextJob = candidate;
          break;
        }
      }
      if (!nextJob) {
        return { payload: { job: null } };
      }
      nextJob.status = "claimed";
      nextJob.progressPercent = 8;
      nextJob.stageLabel = `Claimed by ${session.worker.gpuName || "Colab GPU"}\u2026`;
      nextJob.gpuName = session.worker.gpuName || "Colab GPU";
      nextJob.encoderUsed = session.worker.nvencAvailable ? "h264_nvenc" : "libx264";
      nextJob.updatedAt = now;
      session.worker.activeJobId = nextJob.jobId;
      return {
        payload: {
          job: nextJob,
          sourceDownloadUrl: `${origin}/api/colab/jobs/${nextJob.jobId}/source`,
          resultUploadUrl: `${origin}/api/colab/worker/result`
        }
      };
    }
    if (toolName === "colab_report_progress") {
      const jobId = String(args.jobId || "").trim();
      const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
      if (!job || job.sessionId !== session.sessionId) {
        return { isError: true, payload: { error: "Render job not found for this pairing session." } };
      }
      if (job.status === "cancelled") {
        cleanupColabJobFiles(jobId);
        return { isError: true, payload: { error: "Render job was cancelled." } };
      }
      const nextStatus = String(args.status || job.status);
      if (nextStatus === "claimed" || nextStatus === "rendering" || nextStatus === "encoding" || nextStatus === "completed" || nextStatus === "failed") {
        job.status = nextStatus;
      }
      if (typeof args.progressPercent === "number" && Number.isFinite(args.progressPercent)) {
        job.progressPercent = Math.max(0, Math.min(100, Math.round(args.progressPercent)));
      }
      if (typeof args.stageLabel === "string" && args.stageLabel.trim()) {
        job.stageLabel = args.stageLabel.trim().slice(0, 100);
      }
      if (typeof args.detailText === "string") {
        job.detailText = args.detailText.trim().slice(0, 160);
      }
      if (typeof args.encoderUsed === "string" && args.encoderUsed.trim()) {
        job.encoderUsed = args.encoderUsed.trim().slice(0, 32);
      }
      if (nextStatus === "failed") {
        job.error = typeof args.error === "string" && args.error.trim() ? args.error.trim().slice(0, 320) : "Colab GPU render failed.";
        if (session.worker.activeJobId === job.jobId) session.worker.activeJobId = null;
      }
      job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      return { payload: { ok: true, job } };
    }
    if (toolName === "colab_get_job_result") {
      const jobId = String(args.jobId || "").trim();
      const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
      if (!job || job.sessionId !== session.sessionId) {
        return { isError: true, payload: { error: "Render job not found for this pairing session." } };
      }
      return {
        payload: {
          job,
          artifactUrl: job.status === "completed" ? `${origin}/api/colab/jobs/${job.jobId}/artifact` : null
        }
      };
    }
    return { isError: true, payload: { error: `Unknown MCP tool: ${toolName}` } };
  };
  app.post("/api/colab/pair", (req, res) => {
    const body = req.body || {};
    if (!body.rotate && typeof body.sessionId === "string" && typeof body.pairingToken === "string" && isValidColabIdentifier(body.sessionId, 8, 64)) {
      const existing = colabSessions.get(body.sessionId);
      if (existing && timingSafeTokenMatch(existing.pairingToken, body.pairingToken)) {
        return res.json({
          ...buildSessionStatusPayload(existing, req),
          pairingToken: existing.pairingToken
        });
      }
    }
    const sessionId = `csess_${crypto.randomBytes(8).toString("hex")}`;
    const pairingToken = `cp_gpu_${crypto.randomBytes(24).toString("hex")}`;
    const newSession = {
      sessionId,
      pairingToken,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      worker: createEmptyWorkerTelemetry()
    };
    colabSessions.set(sessionId, newSession);
    evictOverflowColabState();
    return res.json({
      ...buildSessionStatusPayload(newSession, req),
      pairingToken
    });
  });
  app.get("/api/colab/status", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    return res.json(buildSessionStatusPayload(session, req));
  });
  app.post("/api/colab/worker/heartbeat", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Invalid or expired Colab pairing token." });
    }
    const body = req.body || {};
    const now = (/* @__PURE__ */ new Date()).toISOString();
    session.worker = {
      ...session.worker,
      connected: true,
      online: true,
      gpuName: typeof body.gpuName === "string" && body.gpuName.trim() ? body.gpuName.trim().slice(0, 64) : session.worker.gpuName || "Colab GPU",
      vramTotalGb: typeof body.vramTotalGb === "number" && Number.isFinite(body.vramTotalGb) ? Math.max(0, Math.min(256, body.vramTotalGb)) : session.worker.vramTotalGb,
      nvencAvailable: typeof body.nvencAvailable === "boolean" ? body.nvencAvailable : session.worker.nvencAvailable,
      cudaVersion: typeof body.cudaVersion === "string" ? body.cudaVersion.trim().slice(0, 24) : session.worker.cudaVersion,
      googleAccountEmail: typeof body.googleAccountEmail === "string" ? body.googleAccountEmail.trim().slice(0, 80) : session.worker.googleAccountEmail,
      driveMounted: typeof body.driveMounted === "boolean" ? body.driveMounted : session.worker.driveMounted,
      workerVersion: typeof body.workerVersion === "string" ? body.workerVersion.trim().slice(0, 24) : session.worker.workerVersion,
      activeJobId: typeof body.activeJobId === "string" ? body.activeJobId.slice(0, 48) : null,
      lastHeartbeatAt: now,
      heartbeatAgeSec: 0
    };
    return res.json({ ok: true, status: buildSessionStatusPayload(session, req) });
  });
  app.post("/api/colab/jobs", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    const body = req.body || {};
    const spec = sanitizeColabJobSpec(body);
    const jobId = `cjob_${crypto.randomBytes(8).toString("hex")}`;
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const expectSourceUpload = Boolean(body.expectSourceUpload);
    const readyImmediately = !expectSourceUpload && Boolean(spec.driveSourceFileId);
    const record = {
      jobId,
      sessionId: session.sessionId,
      spec,
      status: readyImmediately ? "queued" : "awaiting_source",
      progressPercent: readyImmediately ? 5 : 2,
      stageLabel: readyImmediately ? `Queued for ${session.worker.gpuName || "Colab GPU"}\u2026` : "Preparing source stream for Colab GPU\u2026",
      detailText: readyImmediately ? "Colab worker is pulling source directly from Google Drive" : "Transferring clip source footage to Colab GPU relay",
      hasSourceUploaded: readyImmediately,
      sourceBytes: 0,
      outputBytes: 0,
      outputMimeType: "video/mp4",
      gpuName: session.worker.gpuName || "Colab GPU",
      encoderUsed: session.worker.nvencAvailable ? "h264_nvenc" : "libx264",
      error: null,
      createdAt: now,
      updatedAt: now
    };
    colabJobs.set(jobId, record);
    evictOverflowColabState();
    return res.json({ job: record });
  });
  app.post(
    "/api/colab/jobs/:jobId/source",
    express.raw({ type: "application/octet-stream", limit: "145mb" }),
    (req, res) => {
      const session = authenticateColabSession(req);
      if (!session) {
        return res.status(401).json({ error: "Valid Colab pairing token is required." });
      }
      const { jobId } = req.params;
      if (!isValidColabIdentifier(jobId, 8, 48)) {
        return res.status(400).json({ error: "Invalid render job ID." });
      }
      const job = colabJobs.get(jobId);
      if (!job || job.sessionId !== session.sessionId) {
        return res.status(404).json({ error: "Render job not found." });
      }
      if (job.status === "cancelled") {
        cleanupColabJobFiles(jobId);
        return res.status(409).json({ error: "Colab render job was cancelled." });
      }
      const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (rawBuf.length < 512 || rawBuf.length > MAX_COLAB_RELAY_BYTES) {
        return res.status(400).json({ error: "Source video payload must be between 512 bytes and 140 MB." });
      }
      const destPath = resolveColabArtifactPath(jobId, "source");
      if (!destPath) {
        return res.status(400).json({ error: "Invalid source storage path." });
      }
      fs.writeFileSync(destPath, rawBuf);
      job.hasSourceUploaded = true;
      job.sourceBytes = rawBuf.length;
      if (job.status === "awaiting_source") {
        job.status = "queued";
        job.progressPercent = 6;
        job.stageLabel = `Queued for ${session.worker.gpuName || "Colab GPU"}\u2026`;
        job.detailText = `${(rawBuf.length / (1024 * 1024)).toFixed(2)} MB staged for GPU worker`;
      }
      job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      return res.json({ ok: true, job });
    }
  );
  app.get("/api/colab/jobs/:jobId/source", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    const { jobId } = req.params;
    const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
    if (!job || job.sessionId !== session.sessionId) {
      return res.status(404).json({ error: "Render job not found." });
    }
    const srcPath = resolveColabArtifactPath(jobId, "source");
    if (!srcPath || !fs.existsSync(srcPath)) {
      return res.status(404).json({ error: "Source binary not available for this job." });
    }
    return res.sendFile(srcPath);
  });
  app.get("/api/colab/jobs/:jobId", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    const { jobId } = req.params;
    const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
    if (!job || job.sessionId !== session.sessionId) {
      return res.status(404).json({ error: "Render job not found." });
    }
    return res.json({ job, worker: buildSessionStatusPayload(session, req).worker });
  });
  app.post("/api/colab/jobs/:jobId/cancel", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    const { jobId } = req.params;
    const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
    if (!job || job.sessionId !== session.sessionId) {
      return res.status(404).json({ error: "Render job not found." });
    }
    job.status = "cancelled";
    job.stageLabel = "Render cancelled";
    job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    cleanupColabJobFiles(jobId);
    return res.json({ ok: true, job });
  });
  app.post(
    "/api/colab/worker/result",
    express.raw({ type: "application/octet-stream", limit: "145mb" }),
    (req, res) => {
      const session = authenticateColabSession(req);
      if (!session) {
        return res.status(401).json({ error: "Invalid or expired Colab pairing token." });
      }
      const jobId = String(req.headers["x-clippulse-job-id"] || "").trim();
      if (!isValidColabIdentifier(jobId, 8, 48)) {
        return res.status(400).json({ error: "Valid X-ClipPulse-Job-Id header is required." });
      }
      const job = colabJobs.get(jobId);
      if (!job || job.sessionId !== session.sessionId) {
        return res.status(404).json({ error: "Render job not found for this pairing session." });
      }
      if (job.status === "cancelled") {
        cleanupColabJobFiles(jobId);
        return res.status(409).json({ error: "Colab render job was cancelled." });
      }
      const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (rawBuf.length < 512 || rawBuf.length > MAX_COLAB_RELAY_BYTES) {
        return res.status(400).json({ error: "Rendered MP4 payload must be between 512 bytes and 140 MB." });
      }
      const outPath = resolveColabArtifactPath(jobId, "output");
      if (!outPath) {
        return res.status(400).json({ error: "Invalid output artifact path." });
      }
      fs.writeFileSync(outPath, rawBuf);
      const srcPath = resolveColabArtifactPath(jobId, "source");
      if (srcPath) fs.unlink(srcPath, () => {
      });
      const encoderHdr = String(req.headers["x-clippulse-encoder"] || "").trim().slice(0, 32);
      const gpuHdr = String(req.headers["x-clippulse-gpu"] || "").trim().slice(0, 64);
      job.status = "completed";
      job.progressPercent = 100;
      job.outputBytes = rawBuf.length;
      job.outputMimeType = "video/mp4";
      if (encoderHdr) job.encoderUsed = encoderHdr;
      if (gpuHdr) job.gpuName = gpuHdr;
      job.stageLabel = `Rendered 1080\xD71920 MP4 (${job.encoderUsed})`;
      job.detailText = `${(rawBuf.length / (1024 * 1024)).toFixed(2)} MB delivered from ${job.gpuName}`;
      job.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      session.worker.completedJobs += 1;
      if (session.worker.activeJobId === jobId) {
        session.worker.activeJobId = null;
      }
      session.worker.lastHeartbeatAt = job.updatedAt;
      return res.json({ ok: true, job });
    }
  );
  app.get("/api/colab/jobs/:jobId/artifact", (req, res) => {
    const session = authenticateColabSession(req);
    if (!session) {
      return res.status(401).json({ error: "Valid Colab pairing token is required." });
    }
    const { jobId } = req.params;
    const job = isValidColabIdentifier(jobId, 8, 48) ? colabJobs.get(jobId) : void 0;
    if (!job || job.sessionId !== session.sessionId) {
      return res.status(404).json({ error: "Render job not found." });
    }
    const outPath = resolveColabArtifactPath(jobId, "output");
    if (!outPath || !fs.existsSync(outPath)) {
      return res.status(404).json({ error: "Rendered GPU MP4 is not ready yet." });
    }
    res.setHeader("Content-Type", "video/mp4");
    return res.sendFile(outPath);
  });
  app.get("/api/mcp", (req, res) => {
    const origin = resolveBridgeOrigin(req);
    res.json({
      name: "clippulse-colab-mcp",
      version: "1.0.0",
      protocolVersion: MCP_PROTOCOL_VERSION,
      endpoint: `${origin}/api/mcp`,
      transport: "streamable-http-jsonrpc",
      authentication: "X-ClipPulse-Token or Authorization: Bearer <pairingToken>",
      tools: MCP_TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: t.description }))
    });
  });
  app.post("/api/mcp", (req, res) => {
    const validated = validateJsonRpcRequest(req.body);
    if (!validated.ok) {
      return res.status(400).json({
        jsonrpc: "2.0",
        id: validated.id,
        error: { code: validated.code, message: validated.message }
      });
    }
    const { id, method, params = {} } = validated.req;
    if (method === "initialize") {
      return res.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false }
          },
          serverInfo: {
            name: "clippulse-colab-mcp",
            version: "1.0.0"
          }
        }
      });
    }
    if (method === "notifications/initialized") {
      return res.status(202).json({});
    }
    if (method === "ping") {
      return res.json({ jsonrpc: "2.0", id, result: {} });
    }
    if (method === "tools/list") {
      return res.json({
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOL_DEFINITIONS }
      });
    }
    if (method === "resources/list") {
      return res.json({
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: "colab://gpu/status",
              name: "Google Colab GPU Telemetry",
              mimeType: "application/json",
              description: "Live NVIDIA GPU, NVENC availability, and Google Drive mount state."
            },
            {
              uri: "colab://jobs",
              name: "Colab GPU Render Queue",
              mimeType: "application/json",
              description: "Queued and active 9:16 vertical Short rendering jobs."
            }
          ]
        }
      });
    }
    if (method === "tools/call") {
      const session = authenticateColabSession(req);
      if (!session) {
        return res.status(401).json({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32001,
            message: "Unauthorized: Provide valid X-ClipPulse-Token or Authorization: Bearer <pairingToken>."
          }
        });
      }
      const toolName = typeof params.name === "string" ? params.name.trim() : "";
      const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
      const toolResult = executeMcpTool(toolName, toolArgs, session, req);
      return res.json({
        jsonrpc: "2.0",
        id,
        result: {
          isError: Boolean(toolResult.isError),
          content: [
            {
              type: "text",
              text: JSON.stringify(toolResult.payload)
            }
          ]
        }
      });
    }
    return res.status(404).json({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `MCP method not found: ${method}` }
    });
  });
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false
      },
      appType: "spa"
    });
    app.get("/@vite/client", (_req, res) => {
      res.type("application/javascript; charset=utf-8").send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
const hotDataMap = new Map();
export function createHotContext(ownerPath) {
  if (!hotDataMap.has(ownerPath)) hotDataMap.set(ownerPath, {});
  return {
    get data() { return hotDataMap.get(ownerPath); },
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.use(
    (err, req, res, next) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const status = typeof err === "object" && err !== null && "status" in err && typeof err.status === "number" ? Number(err.status) : 500;
      const message = err instanceof Error ? err.message : "Unexpected server error occurred.";
      if (req.path.startsWith("/api/") || req.accepts("json")) {
        res.status(status).json({ error: message });
      } else {
        next(err);
      }
    }
  );
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    try {
      const originHeader = request.headers.origin;
      if (originHeader) {
        let allowedOrigin = false;
        try {
          const parsedOrigin = new URL(originHeader);
          const originHost = parsedOrigin.host.toLowerCase();
          const originHostname = parsedOrigin.hostname.toLowerCase();
          const reqHost = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0].trim().toLowerCase();
          const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).host.toLowerCase() : "";
          allowedOrigin = Boolean(reqHost) && originHost === reqHost || Boolean(appHost) && originHost === appHost || originHostname === "localhost" || originHostname === "127.0.0.1";
        } catch {
          allowedOrigin = false;
        }
        if (!allowedOrigin) {
          socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
      }
      const reqUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
      if (reqUrl.pathname === "/api/ws/transcribe-live") {
        wss.handleUpgrade(request, socket, head, (ws) => {
          wss.emit("connection", ws, request);
        });
      } else {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  });
  wss.on("connection", async (clientWs) => {
    let liveSession = null;
    let clientClosed = false;
    const cleanupLiveSession = () => {
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
        }
        liveSession = null;
      }
    };
    clientWs.on("close", () => {
      clientClosed = true;
      cleanupLiveSession();
    });
    clientWs.on("message", (rawData) => {
      try {
        const parsed = JSON.parse(rawData.toString());
        if (parsed.audio && liveSession) {
          liveSession.sendRealtimeInput({
            audio: { data: parsed.audio, mimeType: "audio/pcm;rate=16000" }
          });
        }
      } catch {
      }
    });
    try {
      const liveAi = getLiveAiClient();
      const connectedSession = await liveAi.live.connect({
        model: "gemini-3.5-transcribe-live",
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: []
          }
        },
        callbacks: {
          onmessage: (message) => {
            if (clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;
            if (content?.interimInputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ interimTranscript: content.interimInputTranscription.text })
              );
            }
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ transcript: content.inputTranscription.text })
              );
            }
          },
          onerror: (err) => {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  error: err instanceof Error ? err.message : "Live transcription stream error."
                })
              );
            }
          }
        }
      });
      if (clientClosed || clientWs.readyState !== WebSocket.OPEN) {
        try {
          connectedSession.close();
        } catch {
        }
        return;
      }
      liveSession = connectedSession;
      clientWs.send(JSON.stringify({ ready: true }));
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        const classified = classifyGeminiError(err);
        clientWs.send(JSON.stringify({ error: classified.message }));
        clientWs.close();
      }
    }
  });
  const cleanupTempDirs = () => {
    for (const dir of [TRANSCODE_DIR, COLAB_TMP_DIR]) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const entry of fs.readdirSync(dir)) {
          try {
            fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
          } catch {
          }
        }
      } catch {
      }
    }
  };
  let shuttingDown = false;
  const shutdown = (signalName) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signalName}, shutting down ClipPulse AI server...`);
    for (const wsClient of wss.clients) {
      try {
        wsClient.close();
      } catch {
      }
    }
    cleanupTempDirs();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5e3).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`ClipPulse AI server listening on http://localhost:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start ClipPulse AI server:", err);
  process.exit(1);
});
