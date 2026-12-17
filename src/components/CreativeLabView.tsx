import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  Download,
  FileAudio,
  Film,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  ScanSearch,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react';
import type { VideoProject } from '../types/studio';

interface CreativeLabViewProps {
  projects: VideoProject[];
  onSaveTextToDrive?: (fileName: string, content: string, mimeType: string) => Promise<void>;
}

type LabTab = 'analyze' | 'transcribe' | 'image' | 'video' | 'strategy' | 'fast-hooks';

const IMAGE_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'] as const;
const IMAGE_SIZES = ['1K', '2K', '4K'] as const;

function float32ToPcm16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read uploaded file.'));
    reader.readAsDataURL(file);
  });
}

export const CreativeLabView: React.FC<CreativeLabViewProps> = ({ projects, onSaveTextToDrive }) => {
  const [activeTab, setActiveTab] = useState<LabTab>('analyze');
  const [error, setError] = useState<string | null>(null);

  // 1. Video & Image Analyzer (gemini-4-neon)
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [analyzeUrl, setAnalyzeUrl] = useState('');
  const [analyzePrompt, setAnalyzePrompt] = useState(
    'Evaluate this visual frame or video for YouTube Shorts retention: analyze lighting, subject framing, visual hook strength, and suggest 4 concrete improvements.'
  );
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // 2. Audio Transcription (gemini-3.5-transcribe + live gemini-3.5-transcribe-live)
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [transcript, setTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isLiveRecording, setIsLiveRecording] = useState(false);
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveStreamRef = useRef<MediaStream | null>(null);
  const liveCtxRef = useRef<AudioContext | null>(null);

  // 3. Thumbnail & Cover Studio (gemini-nano-banana-3)
  const [imagePrompt, setImagePrompt] = useState(
    'High-contrast vertical YouTube Shorts cover artwork of a tech podcast studio with dramatic rim lighting and crisp editorial depth, no text'
  );
  const [aspectRatio, setAspectRatio] = useState<(typeof IMAGE_ASPECT_RATIOS)[number]>('9:16');
  const [imageSize, setImageSize] = useState<(typeof IMAGE_SIZES)[number]>('1K');
  const [generatedImageUrl, setGeneratedImageUrl] = useState<string | null>(null);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);

  // 4. B-Roll Video Generator (gemini-omni-1.2-flash via Interactions API)
  const [videoPrompt, setVideoPrompt] = useState(
    'Cinematic vertical slow-motion shot of a modern dark creator editing desk with glowing color-grading monitors and subtle camera push-in'
  );
  const [videoRatio, setVideoRatio] = useState<'9:16' | '16:9'>('9:16');
  const [videoDuration, setVideoDuration] = useState<'5s' | '10s'>('5s');
  const [generatedVideoUrl, setGeneratedVideoUrl] = useState<string | null>(null);
  const [isGeneratingVideo, setIsGeneratingVideo] = useState(false);

  // 5. Deep Viral Strategy (gemini-4-carbon with ThinkingLevel.HIGH)
  const [strategyQuery, setStrategyQuery] = useState(
    'Design a 14-day YouTube Shorts publishing and hook testing plan to lift average 30-second retention from 58% to 80%+ for a weekly tech podcast.'
  );
  const [strategyResult, setStrategyResult] = useState<string | null>(null);
  const [isThinkingStrategy, setIsThinkingStrategy] = useState(false);

  // 6. Fast Hook Rewriter (gemini-3.5-flash-lite)
  const [fastTopic, setFastTopic] = useState('Why 90% of podcast Shorts lose viewers in the first 2 seconds');
  const [fastHookResult, setFastHookResult] = useState<{
    title: string;
    hookOverlay: string;
    description: string;
    hashtags: string[];
  } | null>(null);
  const [isFastRewriting, setIsFastRewriting] = useState(false);

  const stopLiveTranscription = () => {
    setIsLiveRecording(false);
    setInterimTranscript('');
    if (liveWsRef.current) {
      liveWsRef.current.close();
      liveWsRef.current = null;
    }
    if (liveStreamRef.current) {
      liveStreamRef.current.getTracks().forEach((t) => t.stop());
      liveStreamRef.current = null;
    }
    if (liveCtxRef.current) {
      void liveCtxRef.current.close();
      liveCtxRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopLiveTranscription();
  }, []);

  const handleAnalyzeMedia = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!mediaFile && !analyzeUrl.trim()) {
      setError('Upload a photo/video file or enter a YouTube URL to analyze.');
      return;
    }
    setIsAnalyzing(true);
    try {
      const payload: Record<string, string> = { prompt: analyzePrompt };
      if (mediaFile) {
        payload.mediaBase64 = await fileToBase64(mediaFile);
        payload.mimeType = mediaFile.type || 'image/jpeg';
      } else {
        payload.youtubeUrl = analyzeUrl.trim();
      }
      const res = await fetch('/api/ai/analyze-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Media analysis failed.');
      setAnalysisResult(data.analysis || 'No analysis returned.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Media analysis failed.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleTranscribeFile = async () => {
    setError(null);
    if (!audioFile) {
      setError('Choose an audio file (.mp3, .wav, .webm, .m4a) to transcribe.');
      return;
    }
    setIsTranscribing(true);
    try {
      const audioBase64 = await fileToBase64(audioFile);
      const res = await fetch('/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: audioFile.type || 'audio/mpeg',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Audio transcription failed.');
      setTranscript(data.transcript || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio transcription failed.');
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleToggleLiveMic = async () => {
    setError(null);
    if (isLiveRecording) {
      stopLiveTranscription();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      liveStreamRef.current = stream;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/ws/transcribe-live`);
      liveWsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            ready?: boolean;
            transcript?: string;
            interimTranscript?: string;
            error?: string;
          };
          if (msg.error) {
            setError(msg.error);
            stopLiveTranscription();
            return;
          }
          if (msg.interimTranscript) {
            setInterimTranscript(msg.interimTranscript);
          }
          if (msg.transcript) {
            setTranscript((prev) => `${prev ? `${prev} ` : ''}${msg.transcript}`.trim());
            setInterimTranscript('');
          }
        } catch {
          // ignore
        }
      };

      ws.onopen = () => {
        const audioCtx = new AudioContext({ sampleRate: 16000 });
        liveCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        source.connect(processor);
        processor.connect(audioCtx.destination);
        processor.onaudioprocess = (ev) => {
          if (ws.readyState === WebSocket.OPEN) {
            const pcmBase64 = float32ToPcm16Base64(ev.inputBuffer.getChannelData(0));
            ws.send(JSON.stringify({ audio: pcmBase64 }));
          }
        };
        setIsLiveRecording(true);
      };

      ws.onerror = () => {
        setError('Could not connect to live transcription stream.');
        stopLiveTranscription();
      };
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Microphone access was denied. Allow microphone permissions and try again.'
      );
      stopLiveTranscription();
    }
  };

  const handleGenerateImage = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsGeneratingImage(true);
    try {
      const res = await fetch('/api/ai/generate-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: imagePrompt, aspectRatio, imageSize }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Image generation failed.');
      setGeneratedImageUrl(data.imageDataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image generation failed.');
    } finally {
      setIsGeneratingImage(false);
    }
  };

  const handleGenerateVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsGeneratingVideo(true);
    try {
      const res = await fetch('/api/ai/generate-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: videoPrompt,
          aspectRatio: videoRatio,
          duration: videoDuration,
          resolution: '720p',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'B-roll video generation failed.');
      setGeneratedVideoUrl(data.videoDataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'B-roll video generation failed.');
    } finally {
      setIsGeneratingVideo(false);
    }
  };

  const handleDeepStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsThinkingStrategy(true);
    try {
      const channelContext = projects
        .slice(0, 5)
        .map((p) => `- ${p.title} (${p.nicheTone}, avg score ${p.avgViralityScore}/100)`)
        .join('\n');
      const res = await fetch('/api/ai/deep-strategy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: strategyQuery, channelContext }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Deep strategy analysis failed.');
      setStrategyResult(data.strategy || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deep strategy analysis failed.');
    } finally {
      setIsThinkingStrategy(false);
    }
  };

  const handleFastHooks = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsFastRewriting(true);
    try {
      const res = await fetch('/api/clips/regenerate-hook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: fastTopic,
          description: fastTopic,
          hookOverlay: '',
          nicheTone: 'High-Energy',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Fast hook generation failed.');
      setFastHookResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fast hook generation failed.');
    } finally {
      setIsFastRewriting(false);
    }
  };

  const tabs: Array<{ id: LabTab; label: string; icon: React.ReactNode }> = [
    { id: 'analyze', label: 'Video & Image Analysis', icon: <ScanSearch className="w-4 h-4" /> },
    { id: 'transcribe', label: 'Audio Transcribe', icon: <Mic className="w-4 h-4" /> },
    { id: 'image', label: 'Cover Art Studio', icon: <ImageIcon className="w-4 h-4" /> },
    { id: 'video', label: 'B-Roll Video Gen', icon: <Film className="w-4 h-4" /> },
    { id: 'fast-hooks', label: 'Fast Hook Lab', icon: <Zap className="w-4 h-4" /> },
    { id: 'strategy', label: 'Deep Growth Strategy', icon: <Brain className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-xl font-bold text-white">AI Creative Lab</h2>
        <p className="text-sm text-zinc-400">
          Multimodal media inspection, speech transcription, 4K Shorts covers, B-roll video
          generation, low-latency hook rewrites, and deep-thinking strategy.
        </p>
      </div>

      {/* Interactive Tool Tabs */}
      <div
        role="tablist"
        aria-label="AI Creative Lab tools"
        className="flex flex-wrap items-center gap-1.5 p-1.5 bg-zinc-900/80 border border-zinc-800 rounded-xl"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={activeTab === tab.id}
            onClick={() => {
              setActiveTab(tab.id);
              setError(null);
            }}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === tab.id
                ? 'bg-violet-600 text-white'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 p-4 rounded-xl bg-red-950/50 border border-red-800/70 text-xs text-red-200 leading-relaxed"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* TAB 1: Video & Image Analysis (gemini-4-neon) */}
      {activeTab === 'analyze' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleAnalyzeMedia}
            className="lg:col-span-6 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Multimodal Video & Photo Inspector</h3>
              <span className="text-xs font-mono text-emerald-400">gemini-4-hydrogen · Free</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="analyze-media-file" className="block text-xs font-medium text-zinc-300">
                Upload thumbnail photo or short video clip
              </label>
              <label
                htmlFor="analyze-media-file"
                className="flex flex-col items-center justify-center gap-2 p-5 rounded-lg border border-dashed border-zinc-700 bg-zinc-950 hover:border-violet-500 transition-colors cursor-pointer text-center"
              >
                <Upload className="w-5 h-5 text-zinc-400" />
                <span className="text-xs text-zinc-300">
                  {mediaFile ? mediaFile.name : 'Click to upload PNG, JPG, WEBP, or MP4'}
                </span>
                <input
                  id="analyze-media-file"
                  type="file"
                  accept="image/*,video/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setMediaFile(f);
                    if (mediaPreviewUrl) URL.revokeObjectURL(mediaPreviewUrl);
                    setMediaPreviewUrl(f ? URL.createObjectURL(f) : null);
                  }}
                  className="hidden"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="analyze-yt-url" className="block text-xs font-medium text-zinc-300">
                Or analyze a YouTube Video URL directly
              </label>
              <input
                id="analyze-yt-url"
                type="text"
                value={analyzeUrl}
                onChange={(e) => setAnalyzeUrl(e.target.value)}
                placeholder="https://www.youtube.com/watch?v=..."
                className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="analyze-prompt" className="block text-xs font-medium text-zinc-300">
                Analysis Focus
              </label>
              <textarea
                id="analyze-prompt"
                rows={3}
                value={analyzePrompt}
                onChange={(e) => setAnalyzePrompt(e.target.value)}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <button
              type="submit"
              disabled={isAnalyzing}
              className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isAnalyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanSearch className="w-4 h-4" />}
              <span>{isAnalyzing ? 'Analyzing Media...' : 'Analyze with Gemini (Free Tier)'}</span>
            </button>
          </form>

          <div className="lg:col-span-6 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-bold text-white">Multimodal Report</h3>
            {mediaPreviewUrl && mediaFile?.type.startsWith('image/') && (
              <img
                src={mediaPreviewUrl}
                alt="Uploaded frame preview"
                className="w-full max-h-56 object-contain rounded-lg bg-zinc-950 border border-zinc-800"
              />
            )}
            {analysisResult ? (
              <div className="text-sm text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-[420px] overflow-y-auto pr-1">
                {analysisResult}
              </div>
            ) : (
              <p className="text-xs text-zinc-500 leading-relaxed">
                Upload a Shorts cover photo, raw studio frame, or paste a YouTube URL to extract
                framing critiques, key visual moments, and retention improvements.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Audio & Live Mic Transcription */}
      {activeTab === 'transcribe' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-5">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-white">Speech-to-Captions Studio</h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Upload voiceovers (
                <code className="font-mono text-[11px] text-zinc-200">gemini-3.5-transcribe</code>)
                or stream live microphone narration (
                <code className="font-mono text-[11px] text-zinc-200">
                  gemini-3.5-transcribe-live
                </code>
                ).
              </p>
            </div>

            <div className="space-y-3 pb-4 border-b border-zinc-800">
              <label htmlFor="audio-upload" className="block text-xs font-medium text-zinc-300">
                Upload Pre-Recorded Audio File
              </label>
              <input
                id="audio-upload"
                type="file"
                accept="audio/*"
                onChange={(e) => setAudioFile(e.target.files?.[0] || null)}
                className="block w-full text-xs text-zinc-400 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-zinc-800 file:text-zinc-100 hover:file:bg-zinc-700"
              />
              <button
                type="button"
                disabled={isTranscribing || !audioFile}
                onClick={handleTranscribeFile}
                className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isTranscribing ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileAudio className="w-4 h-4" />}
                <span>{isTranscribing ? 'Transcribing Audio...' : 'Transcribe Audio File'}</span>
              </button>
            </div>

            <div className="space-y-3">
              <p className="text-xs font-medium text-zinc-300">Live Microphone Dictation</p>
              <button
                type="button"
                onClick={handleToggleLiveMic}
                className={`w-full h-11 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                  isLiveRecording
                    ? 'bg-red-600 hover:bg-red-500 text-white'
                    : 'bg-zinc-800 hover:bg-zinc-700 text-white'
                }`}
              >
                {isLiveRecording ? (
                  <>
                    <MicOff className="w-4 h-4" />
                    <span>Stop Live Transcription</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-4 h-4 text-emerald-400" />
                    <span>Start Live Mic Stream</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Transcript Output</h3>
              {transcript && onSaveTextToDrive && (
                <button
                  type="button"
                  onClick={() =>
                    void onSaveTextToDrive(
                      `ClipPulse_Transcript_${Date.now()}.txt`,
                      transcript,
                      'text/plain'
                    )
                  }
                  className="text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  Save to Drive
                </button>
              )}
            </div>
            <textarea
              aria-label="Generated transcript"
              rows={11}
              value={transcript + (interimTranscript ? ` ${interimTranscript}` : '')}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder="Transcribed speech and live microphone narration will stream here..."
              className="w-full p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 leading-relaxed focus:outline-none focus:border-violet-500"
            />
          </div>
        </div>
      )}

      {/* TAB 3: High-Quality Image Generation (gemini-nano-banana-3 with Aspect Ratio + 1K/2K/4K) */}
      {activeTab === 'image' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleGenerateImage}
            className="lg:col-span-5 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Shorts Cover & Thumbnail Studio</h3>
              <span className="text-xs font-mono text-zinc-400">gemini-nano-banana-3</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="image-gen-prompt" className="block text-xs font-medium text-zinc-300">
                Visual Prompt
              </label>
              <textarea
                id="image-gen-prompt"
                rows={4}
                value={imagePrompt}
                onChange={(e) => setImagePrompt(e.target.value)}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-300">Aspect Ratio</span>
              <div className="grid grid-cols-4 gap-1.5">
                {IMAGE_ASPECT_RATIOS.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => setAspectRatio(ratio)}
                    className={`py-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                      aspectRatio === ratio
                        ? 'bg-violet-600 border-violet-500 text-white'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium text-zinc-300">Output Resolution</span>
              <div className="grid grid-cols-3 gap-2">
                {IMAGE_SIZES.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => setImageSize(sz)}
                    className={`py-2 rounded-lg border text-xs font-mono font-semibold transition-colors cursor-pointer ${
                      imageSize === sz
                        ? 'bg-emerald-950/70 border-emerald-500 text-emerald-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={isGeneratingImage}
              className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isGeneratingImage ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>
                {isGeneratingImage
                  ? `Rendering ${imageSize} (${aspectRatio})...`
                  : `Generate ${imageSize} Cover (${aspectRatio})`}
              </span>
            </button>
          </form>

          <div className="lg:col-span-7 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 flex flex-col justify-between gap-4 min-h-[380px]">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Generated Artwork Preview</h3>
              {generatedImageUrl && (
                <a
                  href={generatedImageUrl}
                  download={`clippulse_cover_${aspectRatio.replace(':', 'x')}_${imageSize}.png`}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-400 hover:text-violet-300"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PNG</span>
                </a>
              )}
            </div>

            <div className="flex-1 flex items-center justify-center rounded-lg bg-zinc-950 border border-zinc-800 overflow-hidden p-4">
              {generatedImageUrl ? (
                <img
                  src={generatedImageUrl}
                  alt="AI generated YouTube Shorts cover artwork"
                  className="max-h-[420px] w-auto object-contain rounded-md"
                />
              ) : (
                <div className="text-center space-y-2 text-zinc-500">
                  <ImageIcon className="w-8 h-8 mx-auto opacity-60" />
                  <p className="text-xs max-w-sm mx-auto leading-relaxed">
                    Select any aspect ratio (1:1 through 21:9) and 1K, 2K, or 4K resolution to
                    render custom Shorts covers or B-roll stills.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Text-to-Video B-Roll Generator (gemini-omni-1.2-flash via Interactions API) */}
      {activeTab === 'video' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleGenerateVideo}
            className="lg:col-span-5 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">AI B-Roll Video Generator</h3>
              <span className="text-xs font-mono text-zinc-400">gemini-omni-1.2-flash</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="video-gen-prompt" className="block text-xs font-medium text-zinc-300">
                Scene Prompt
              </label>
              <textarea
                id="video-gen-prompt"
                rows={4}
                value={videoPrompt}
                onChange={(e) => setVideoPrompt(e.target.value)}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-zinc-300">Aspect Ratio</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['9:16', '16:9'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setVideoRatio(r)}
                      className={`py-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                        videoRatio === r
                          ? 'bg-violet-600 border-violet-500 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-zinc-300">Duration</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['5s', '10s'] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setVideoDuration(d)}
                      className={`py-2 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                        videoDuration === d
                          ? 'bg-zinc-800 border-zinc-600 text-white'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={isGeneratingVideo}
              className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isGeneratingVideo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Film className="w-4 h-4" />}
              <span>
                {isGeneratingVideo
                  ? 'Synthesizing Video via Interactions API...'
                  : `Generate ${videoRatio} B-Roll (${videoDuration})`}
              </span>
            </button>
          </form>

          <div className="lg:col-span-7 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 flex flex-col gap-4 min-h-[380px]">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Generated Video Output</h3>
              {generatedVideoUrl && (
                <a
                  href={generatedVideoUrl}
                  download={`clippulse_broll_${videoRatio.replace(':', 'x')}.mp4`}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-400 hover:text-violet-300"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download MP4</span>
                </a>
              )}
            </div>
            <div className="flex-1 flex items-center justify-center rounded-lg bg-zinc-950 border border-zinc-800 overflow-hidden p-4">
              {generatedVideoUrl ? (
                <video
                  src={generatedVideoUrl}
                  controls
                  autoPlay
                  loop
                  className="max-h-[420px] rounded-md"
                />
              ) : (
                <div className="text-center space-y-2 text-zinc-500">
                  <Film className="w-8 h-8 mx-auto opacity-60" />
                  <p className="text-xs">
                    Generate custom 9:16 portrait or 16:9 landscape B-roll cutaways using Gemini
                    Omni Flash via the Interactions API.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Low-Latency Instant Hook Lab (gemini-3.5-flash-lite) */}
      {activeTab === 'fast-hooks' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleFastHooks}
            className="lg:col-span-5 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Low-Latency Hook Generator</h3>
              <span className="text-xs font-mono text-zinc-400">gemini-3.5-flash-lite</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="fast-hook-topic" className="block text-xs font-medium text-zinc-300">
                Clip Premise or Rough Title
              </label>
              <textarea
                id="fast-hook-topic"
                rows={4}
                value={fastTopic}
                onChange={(e) => setFastTopic(e.target.value)}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <button
              type="submit"
              disabled={isFastRewriting}
              className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isFastRewriting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Zap className="w-4 h-4" />}
              <span>{isFastRewriting ? 'Rewriting...' : 'Generate Instant Hook'}</span>
            </button>
          </form>

          <div className="lg:col-span-7 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-bold text-white">Optimized Shorts Packaging</h3>
            {fastHookResult ? (
              <div className="space-y-4 text-sm">
                <div>
                  <p className="text-xs text-zinc-400">3-Second On-Screen Hook</p>
                  <p className="text-base font-bold text-emerald-400 mt-1">
                    {fastHookResult.hookOverlay}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-400">Click-Worthy Shorts Title</p>
                  <p className="font-semibold text-white mt-1">{fastHookResult.title}</p>
                </div>
                <div>
                  <p className="text-xs text-zinc-400">SEO Description</p>
                  <p className="text-zinc-300 mt-1 leading-relaxed">{fastHookResult.description}</p>
                </div>
                <div>
                  <p className="text-xs text-zinc-400">Hashtags</p>
                  <p className="font-mono text-xs text-violet-300 mt-1">
                    {fastHookResult.hashtags?.join(' ')}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                Sub-second Shorts title, on-screen banner, and hashtag variations powered by Gemini
                3.5 Flash Lite.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Deep Thinking Strategy Advisor (gemini-4-carbon, ThinkingLevel.HIGH) */}
      {activeTab === 'strategy' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleDeepStrategy}
            className="lg:col-span-5 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Deep Retention & Growth Strategist</h3>
              <span className="text-xs font-mono text-emerald-400">gemini-4-hydrogen · Free</span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="strategy-query" className="block text-xs font-medium text-zinc-300">
                Complex Channel or Retention Question
              </label>
              <textarea
                id="strategy-query"
                rows={5}
                value={strategyQuery}
                onChange={(e) => setStrategyQuery(e.target.value)}
                className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 focus:outline-none focus:border-violet-500"
              />
            </div>

            <button
              type="submit"
              disabled={isThinkingStrategy}
              className="w-full h-10 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isThinkingStrategy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Brain className="w-4 h-4" />}
              <span>{isThinkingStrategy ? 'Deep Reasoning Active...' : 'Run High-Thinking Analysis'}</span>
            </button>
          </form>

          <div className="lg:col-span-7 bg-zinc-900/75 border border-zinc-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Strategic Blueprint</h3>
              {strategyResult && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                  <Check className="w-3.5 h-3.5" />
                  Ready
                </span>
              )}
            </div>
            {strategyResult ? (
              <div className="text-sm text-zinc-200 whitespace-pre-wrap leading-relaxed max-h-[460px] overflow-y-auto pr-1">
                {strategyResult}
              </div>
            ) : (
              <p className="text-xs text-zinc-500 leading-relaxed">
                Uses free-tier Gemini 4 Hydrogen with High Thinking enabled (and instant Flash Lite
                failover) to analyze your recent projects and formulate multi-week retention, A/B
                hook testing, and publishing strategies.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
