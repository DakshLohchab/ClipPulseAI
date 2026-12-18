import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Film,
  Layers,
  Loader2,
  PlayCircle,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
  Youtube,
} from 'lucide-react';
import type {
  BatchQueueItem,
  DurationRange,
  GeneratedClip,
  NicheTone,
  PipelineProgressStep,
  PublishMode,
  ScheduledPost,
  VideoProject,
} from '../types/studio';
import {
  computeDashboardKpis,
  formatSeconds,
  parseBatchYouTubeUrls,
  parseYouTubeUrl,
} from '../utils/studioLogic';
import { SAMPLE_VIDEO_PRESET, STUDIO_ASSETS } from '../data/sampleProjects';

interface DashboardViewProps {
  projects: VideoProject[];
  clips: GeneratedClip[];
  posts: ScheduledPost[];
  autoGenerateOnPaste: boolean;
  isProcessing: boolean;
  pipelineSteps: PipelineProgressStep[];
  pipelineError: string | null;
  batchQueue: BatchQueueItem[];
  isBatchRunning: boolean;
  onGenerateFromUrl: (params: {
    url: string;
    sourceFile?: File;
    targetClipCount: number;
    targetDurationRange: DurationRange;
    nicheTone: NicheTone;
    publishMode: PublishMode;
  }) => Promise<void>;
  onRunBatchUrls: (params: {
    urls: string[];
    targetClipCount: number;
    targetDurationRange: DurationRange;
    nicheTone: NicheTone;
    publishMode: PublishMode;
  }) => Promise<void>;
  onRetryBatchItem: (itemId: string) => Promise<void>;
  onClearCompletedBatch: () => void;
  onTrySampleVideo: () => Promise<void>;
  onOpenProjectInStudio: (projectId: string) => void;
  onDismissError: () => void;
}

const CLIP_COUNTS = [3, 5, 10] as const;
const DURATION_RANGES: DurationRange[] = ['15-30s', '30-45s', '45-60s'];
const NICHE_TONES: NicheTone[] = ['High-Energy', 'Educational', 'Storytelling', 'Comedy', 'Podcast'];

const BATCH_SAMPLE_URLS = [
  'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
].join('\n');

function getStatusMeta(status: VideoProject['status']): { label: string; colorClass: string } {
  switch (status) {
    case 'analyzing':
      return { label: 'Analyzing', colorClass: 'text-amber-400' };
    case 'clips_ready':
      return { label: 'Clips Ready', colorClass: 'text-violet-400' };
    case 'scheduled':
      return { label: 'Scheduled', colorClass: 'text-sky-400' };
    case 'published':
      return { label: 'Published', colorClass: 'text-emerald-400' };
    case 'failed':
      return { label: 'Needs Attention', colorClass: 'text-red-400' };
  }
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  projects,
  clips,
  posts,
  autoGenerateOnPaste,
  isProcessing,
  pipelineSteps,
  pipelineError,
  batchQueue,
  isBatchRunning,
  onGenerateFromUrl,
  onRunBatchUrls,
  onRetryBatchItem,
  onClearCompletedBatch,
  onTrySampleVideo,
  onOpenProjectInStudio,
  onDismissError,
}) => {
  const [inputMode, setInputMode] = useState<'single' | 'batch'>('single');
  const [urlInput, setUrlInput] = useState('');
  const [batchInput, setBatchInput] = useState('');
  const [targetClipCount, setTargetClipCount] = useState<number>(3);
  const [targetDurationRange, setTargetDurationRange] = useState<DurationRange>('30-45s');
  const [nicheTone, setNicheTone] = useState<NicheTone>('Podcast');
  const [sourceFile, setSourceFile] = useState<File>();
  const [publishMode, setPublishMode] = useState<PublishMode>('review_queue');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | VideoProject['status']>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const kpis = computeDashboardKpis(projects, clips, posts);

  const batchPreview = useMemo(() => parseBatchYouTubeUrls(batchInput), [batchInput]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    onDismissError();

    if (inputMode === 'batch') {
      if (batchPreview.validItems.length === 0) {
        setUrlError('Paste at least one valid YouTube URL (one per line) to start the batch queue.');
        return;
      }
      await onRunBatchUrls({
        urls: batchPreview.validItems.map((item) => item.canonicalUrl),
        targetClipCount,
        targetDurationRange,
        nicheTone,
        publishMode: 'review_queue',
      });
      setBatchInput('');
      return;
    }

    const parsed = parseYouTubeUrl(urlInput);
    if (!parsed.valid) {
      setUrlError(parsed.error || 'Enter a valid YouTube URL.');
      return;
    }
    await onGenerateFromUrl({
      sourceFile,
      url: parsed.canonicalUrl!,
      targetClipCount,
      targetDurationRange,
      nicheTone,
      publishMode: sourceFile ? publishMode : 'review_queue',
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    // If the user pastes multiple URLs into the single input, auto-switch to Batch Queue mode
    const multiCheck = parseBatchYouTubeUrls(pasted);
    if (multiCheck.validItems.length > 1) {
      e.preventDefault();
      setInputMode('batch');
      setSourceFile(undefined);
      setPublishMode('review_queue');
      setBatchInput(pasted.trim());
      setUrlError(null);
      return;
    }
    if (!autoGenerateOnPaste || isProcessing || sourceFile || publishMode === 'auto_publish') return;
    const parsed = parseYouTubeUrl(pasted);
    if (parsed.valid && parsed.canonicalUrl) {
      setUrlError(null);
      setTimeout(() => {
        void onGenerateFromUrl({
          url: parsed.canonicalUrl!,
          targetClipCount,
          targetDurationRange,
          nicheTone,
          publishMode: 'review_queue',
        });
      }, 150);
    }
  };

  const filteredProjects = projects.filter((proj) => {
    const matchesStatus = statusFilter === 'all' || proj.status === statusFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      proj.title.toLowerCase().includes(q) ||
      proj.channelName.toLowerCase().includes(q) ||
      proj.nicheTone.toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const completedBatchCount = batchQueue.filter((item) => item.status === 'completed').length;
  const activeBatchCount = batchQueue.filter(
    (item) => item.status === 'queued' || item.status === 'fetching' || item.status === 'analyzing'
  ).length;

  return (
    <div className="space-y-8">
      {/* KPI Metrics Row */}
      <section aria-label="Studio performance overview">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-2">
            <p className="text-xs font-medium text-zinc-400">Videos Processed</p>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-white tabular-nums">{kpis.totalVideos}</p>
              <span className="text-xs text-zinc-500">Long-form sources</span>
            </div>
          </div>

          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-2">
            <p className="text-xs font-medium text-zinc-400">Shorts Generated</p>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-white tabular-nums">{kpis.totalShorts}</p>
              <span className="text-xs text-violet-400">9:16 vertical ready</span>
            </div>
          </div>

          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-2">
            <p className="text-xs font-medium text-zinc-400">Scheduled & Published</p>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-white tabular-nums">
                {kpis.scheduledOrPublished}
              </p>
              <span className="text-xs text-emerald-400">Queue active</span>
            </div>
          </div>

          <div className="bg-zinc-900/75 border border-zinc-800/90 rounded-xl p-5 space-y-2">
            <p className="text-xs font-medium text-zinc-400">Average Virality Score</p>
            <div className="flex items-baseline justify-between">
              <p className="text-3xl font-bold text-white tabular-nums">
                {kpis.avgViralityScore}
                <span className="text-base font-medium text-zinc-500">/100</span>
              </p>
              <span className="text-xs text-zinc-500">4-axis retention index</span>
            </div>
          </div>
        </div>
      </section>

      {/* Quick-Create Hero Input (Single URL + Multi-URL Batch Processing Queue) */}
      <section
        aria-label="Create Shorts from YouTube URL"
        className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-6 lg:p-7 space-y-6"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-white tracking-tight">
              Find Shorts in a public YouTube video
            </h2>
            <p className="text-sm text-zinc-400">
              Use a link for analysis and preview. Attach the matching original once per project to render and upload your clips.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* Single vs Batch Queue Switcher */}
            <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setInputMode('single');
                  setUrlError(null);
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  inputMode === 'single'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Single URL
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMode('batch');
                  setSourceFile(undefined);
                  setPublishMode('review_queue');
                  setUrlError(null);
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  inputMode === 'batch'
                    ? 'bg-violet-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Batch Queue</span>
              </button>
            </div>

            <button
              type="button"
              disabled={isProcessing}
              onClick={() => {
                setInputMode('single');
                setUrlInput(SAMPLE_VIDEO_PRESET.url);
                setUrlError(null);
                void onTrySampleVideo();
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-zinc-700 bg-zinc-950 hover:bg-zinc-800 text-zinc-100 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
            >
              <PlayCircle className="w-4 h-4 text-emerald-400" />
              Try Sample Video
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {inputMode === 'single' && (
            <label className="block text-xs text-zinc-300 space-y-2">
              <span>Source MP4 for 1-click Drive save &amp; YouTube upload · optional for AI analysis (YouTube links cannot download raw video automatically).</span>
              <input type="file" accept="video/mp4,video/webm,video/quicktime" disabled={isProcessing}
                className="block w-full file:mr-3 file:rounded-lg file:bg-violet-600/20 file:text-violet-200 file:px-3 file:py-2"
                onChange={e => { setSourceFile(e.target.files?.[0]); setPublishMode('review_queue'); }} />
            </label>
          )}
          {/* Single URL or Multi-URL Batch Input */}
          {inputMode === 'single' ? (
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <label htmlFor="youtube-url-input" className="sr-only">
                  YouTube video URL
                </label>
                <Youtube className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="youtube-url-input"
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    setPublishMode('review_queue');
                    if (urlError) setUrlError(null);
                  }}
                  onPaste={handlePaste}
                  placeholder="https://www.youtube.com/watch?v=... (or paste multiple links to auto-batch)"
                  className="w-full h-12 pl-10 pr-4 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500 transition-colors"
                />
              </div>
              <button
                type="submit"
                disabled={isProcessing}
                className="h-12 px-6 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Analyzing Video...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>{publishMode === 'auto_publish' && sourceFile ? 'Generate & publish first clip' : 'Generate ' + targetClipCount + ' Shorts'}</span>
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="batch-youtube-urls" className="text-xs font-medium text-zinc-300">
                  Paste multiple YouTube URLs (one per line — up to 3 videos run simultaneously)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setBatchInput(BATCH_SAMPLE_URLS);
                    setUrlError(null);
                  }}
                  className="text-xs font-medium text-violet-400 hover:text-violet-300 cursor-pointer"
                >
                  Load 2 Sample URLs
                </button>
              </div>
              <textarea
                id="batch-youtube-urls"
                rows={4}
                value={batchInput}
                onChange={(e) => {
                  setBatchInput(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                placeholder={
                  'https://www.youtube.com/watch?v=...\nhttps://youtu.be/...\nhttps://www.youtube.com/live/...'
                }
                className="w-full p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm font-mono text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500 transition-colors"
              />
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-zinc-400 flex flex-wrap items-center gap-3 tabular-nums">
                  <span className="text-emerald-400 font-medium">
                    {batchPreview.validItems.length}{' '}
                    {batchPreview.validItems.length === 1 ? 'valid URL' : 'valid URLs'} ready
                  </span>
                  {batchPreview.duplicateCount > 0 && (
                    <span className="text-zinc-500">
                      {batchPreview.duplicateCount} duplicate skipped
                    </span>
                  )}
                  {batchPreview.invalidEntries.length > 0 && (
                    <span className="text-amber-400">
                      {batchPreview.invalidEntries.length} unrecognized line
                      {batchPreview.invalidEntries.length === 1 ? '' : 's'} ignored
                    </span>
                  )}
                  {batchPreview.validItems.length > 0 && (
                    <span className="text-zinc-500">
                      · {batchPreview.validItems.length * targetClipCount} total Shorts planned
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={isBatchRunning || batchPreview.validItems.length === 0}
                  className="h-11 px-5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
                >
                  {isBatchRunning ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Processing Batch...</span>
                    </>
                  ) : (
                    <>
                      <Layers className="w-4 h-4" />
                      <span>
                        Run Batch Queue ({batchPreview.validItems.length}{' '}
                        {batchPreview.validItems.length === 1 ? 'Video' : 'Videos'})
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Inline validation or API error banner */}
          {(urlError || pipelineError) && (
            <div
              role="alert"
              className="flex items-start gap-3 p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{urlError || pipelineError}</div>
            </div>
          )}

          {/* Generation Controls Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 pt-2 border-t border-zinc-800/70">
            {/* Clip Count */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-400">Target Clip Count</span>
              <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
                {CLIP_COUNTS.map((count) => (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setTargetClipCount(count)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors tabular-nums cursor-pointer ${
                      targetClipCount === count
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {count} Shorts
                  </button>
                ))}
              </div>
            </div>

            {/* Duration Range */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-400">Target Duration</span>
              <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
                {DURATION_RANGES.map((range) => (
                  <button
                    key={range}
                    type="button"
                    onClick={() => setTargetDurationRange(range)}
                    className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors tabular-nums cursor-pointer ${
                      targetDurationRange === range
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {range}
                  </button>
                ))}
              </div>
            </div>

            {/* Niche / Tone */}
            <div className="space-y-2">
              <label htmlFor="niche-tone-select" className="block text-xs font-medium text-zinc-400">
                Niche & Tone
              </label>
              <select
                id="niche-tone-select"
                value={nicheTone}
                onChange={(e) => setNicheTone(e.target.value as NicheTone)}
                className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-medium text-zinc-100 focus:outline-none focus:border-violet-500"
              >
                {NICHE_TONES.map((tone) => (
                  <option key={tone} value={tone}>
                    {tone}
                  </option>
                ))}
              </select>
            </div>

            {/* Publish Mode */}
            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-400">Publishing Destination</span>
              <div className="flex items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setPublishMode('review_queue')}
                  className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    publishMode === 'review_queue'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Review Queue
                </button>
                <button
                  type="button"
                  disabled={!sourceFile || inputMode === 'batch'}
                  title="Attach a matching original for single-video publishing"
                  onClick={() => setPublishMode('auto_publish')}
                  className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    publishMode === 'auto_publish'
                      ? 'bg-emerald-950/90 text-emerald-300 border border-emerald-800/60'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Publish first clip
                </button>
              </div>
            </div>
          </div>
        </form>

        {/* Live Step-by-Step Animated Pipeline Progress (Single Video) */}
        {(isProcessing || pipelineSteps.some((s) => s.status === 'done')) && pipelineSteps.length > 0 && (
          <div
            aria-live="polite"
            className="pt-5 border-t border-zinc-800/80 space-y-3"
          >
            <div className="flex items-center justify-between text-xs text-zinc-400">
              <span className="font-medium text-zinc-200">AI Extraction Pipeline</span>
              <span className="font-mono tabular-nums">
                {pipelineSteps.filter((s) => s.status === 'done').length}/{pipelineSteps.length} steps
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
              {pipelineSteps.map((step) => (
                <div
                  key={step.id}
                  className={`px-3 py-2.5 rounded-lg border text-xs flex items-center gap-2 transition-colors ${
                    step.status === 'done'
                      ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                      : step.status === 'active'
                      ? 'bg-violet-950/40 border-violet-600/70 text-violet-100'
                      : step.status === 'error'
                      ? 'bg-red-950/40 border-red-800/70 text-red-200'
                      : 'bg-zinc-950 border-zinc-800/70 text-zinc-500'
                  }`}
                >
                  {step.status === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : step.status === 'active' ? (
                    <Loader2 className="w-3.5 h-3.5 text-violet-400 animate-spin shrink-0" />
                  ) : step.status === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                  )}
                  <span className="truncate">{step.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Live Simultaneous Batch Processing Queue Panel */}
      {batchQueue.length > 0 && (
        <section
          aria-label="Batch processing queue"
          className="bg-zinc-900/80 border border-zinc-800 rounded-xl p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Layers className="w-4 h-4 text-violet-400" />
              <h3 className="text-sm font-bold text-white">Batch Processing Queue</h3>
              <span className="text-xs font-mono text-zinc-400 tabular-nums">
                {completedBatchCount}/{batchQueue.length} completed
                {activeBatchCount > 0 ? ` · ${activeBatchCount} active` : ''}
              </span>
            </div>

            {completedBatchCount > 0 && (
              <button
                type="button"
                onClick={onClearCompletedBatch}
                className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Completed</span>
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {batchQueue.map((item) => {
              const progressPct =
                item.status === 'completed'
                  ? 100
                  : item.status === 'analyzing'
                    ? 68
                    : item.status === 'fetching'
                      ? 30
                      : item.status === 'failed'
                        ? 100
                        : 8;
              return (
                <div
                  key={item.id}
                  className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800/90 space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-16 h-10 rounded bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0 flex items-center justify-center">
                        {item.thumbnailUrl ? (
                          <img
                            src={item.thumbnailUrl}
                            alt={item.title || item.videoId}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Youtube className="w-4 h-4 text-zinc-600" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          {item.title || item.url}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                          {item.channelName && <span>{item.channelName}</span>}
                          {item.channelName && <span aria-hidden="true">·</span>}
                          <span
                            className={
                              item.status === 'completed'
                                ? 'text-emerald-400 font-medium'
                                : item.status === 'failed'
                                  ? 'text-red-400 font-medium'
                                  : 'text-violet-300 font-medium'
                            }
                          >
                            {item.status === 'queued' && 'Queued'}
                            {item.status === 'fetching' && 'Fetching metadata...'}
                            {item.status === 'analyzing' &&
                              `Extracting ${item.targetClipCount} viral Shorts...`}
                            {item.status === 'completed' &&
                              `${item.clipsGenerated} ${item.clipsGenerated === 1 ? 'Short' : 'Shorts'} Ready`}
                            {item.status === 'failed' && (item.error || 'Extraction failed')}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.status === 'completed' && item.projectId && (
                        <button
                          type="button"
                          onClick={() => onOpenProjectInStudio(item.projectId!)}
                          className="h-8 px-3 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <span>Open Studio</span>
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {item.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => void onRetryBatchItem(item.id)}
                          className="h-8 px-3 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry</span>
                        </button>
                      )}
                      {(item.status === 'fetching' || item.status === 'analyzing') && (
                        <Loader2 className="w-4 h-4 text-violet-400 animate-spin" />
                      )}
                    </div>
                  </div>

                  <div className="h-1.5 rounded-full bg-zinc-900 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        item.status === 'completed'
                          ? 'bg-emerald-500'
                          : item.status === 'failed'
                            ? 'bg-red-500'
                            : 'bg-violet-500'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Projects Grid */}
      <section aria-label="Recent video projects" className="space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h2 className="text-lg font-bold text-white">Recent Projects</h2>
            <p className="text-xs text-zinc-400">
              Select any analyzed episode to open its extracted clips in the 9:16 Shorts Studio.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <label htmlFor="project-search" className="sr-only">
                Search projects
              </label>
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="project-search"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by title or channel"
                className="h-9 pl-8 pr-3 w-52 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
              {(
                [
                  ['all', 'All'],
                  ['clips_ready', 'Clips Ready'],
                  ['scheduled', 'Scheduled'],
                  ['published', 'Published'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setStatusFilter(val)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    statusFilter === val
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredProjects.length === 0 ? (
          <div className="bg-zinc-900/60 border border-zinc-800 rounded-xl p-10 text-center space-y-3">
            <Film className="w-8 h-8 text-zinc-600 mx-auto" />
            <h3 className="text-sm font-semibold text-zinc-200">No matching projects yet</h3>
            <p className="text-xs text-zinc-400 max-w-md mx-auto">
              Paste a YouTube link above or click Try Sample Video to generate your first batch of
              9:16 viral Shorts.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filteredProjects.map((project) => {
              const statusMeta = getStatusMeta(project.status);
              const projectClipCount = clips.filter((c) => c.projectId === project.id).length || project.clipsCount;
              return (
                <article
                  key={project.id}
                  className="bg-zinc-900/75 border border-zinc-800/90 hover:border-zinc-700 rounded-xl overflow-hidden flex flex-col transition-colors"
                >
                  <div className="relative aspect-video bg-zinc-950 overflow-hidden">
                    <img
                      src={project.thumbnailUrl || STUDIO_ASSETS.thumbPodcast}
                      alt={project.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.src = STUDIO_ASSETS.thumbPodcast;
                      }}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/85 via-transparent to-transparent" />
                    <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[11px] font-mono text-zinc-200 tabular-nums">
                      <span>{formatSeconds(project.durationSeconds)}</span>
                      <span>
                        {projectClipCount} {projectClipCount === 1 ? 'Short' : 'Shorts'}
                      </span>
                    </div>
                  </div>

                  <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                    <div className="space-y-2">
                      <div className="flex items-center gap-2 text-xs text-zinc-400">
                        <span className={`font-medium ${statusMeta.colorClass}`}>
                          {statusMeta.label}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{project.channelName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{project.nicheTone}</span>
                      </div>

                      <h3 className="text-base font-semibold text-white leading-snug line-clamp-2">
                        {project.title}
                      </h3>
                    </div>

                    <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1.5 text-xs text-zinc-300 tabular-nums">
                        <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Avg Virality {project.avgViralityScore}/100</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenProjectInStudio(project.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-violet-400 hover:text-violet-300 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <span>Open Studio</span>
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
