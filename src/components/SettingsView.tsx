import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Send,
  Server,
  Terminal,
  Unlink,
  Youtube,
} from 'lucide-react';
import type {
  ApiHealthStatus,
  CaptionStylePreset,
  PrivacyStatus,
  UserProfileSettings,
} from '../types/studio';
import {
  buildColabNotebookJson,
  buildColabWorkerPythonScript,
  type ColabBridgeStatus,
} from '../utils/colabMcpBridge';
import {
  ensureColabPairingSession,
  fetchColabBridgeStatus,
  getPreferColabGpu,
  runColabMcpDiagnostics,
  setPreferColabGpu,
  type ColabMcpDiagnosticResult,
} from '../utils/colabClient';
import { validateN8nWebhookUrl } from '../utils/n8nBridge';

interface SettingsViewProps {
  settings: UserProfileSettings;
  apiHealth: ApiHealthStatus | null;
  driveAccessToken?: string | null;
  onConnectDrive?: () => Promise<void>;
  onSaveExportToDrive?: (fileName: string, content: string, mimeType: string) => Promise<void>;
  onColabBridgeChanged?: (status: ColabBridgeStatus | null, preferGpu: boolean) => void;
  onSaveSettings: (updated: UserProfileSettings) => Promise<void>;
  onConnectYouTube: () => Promise<void>;
  onDisconnectYouTube: () => Promise<void>;
  onRefreshHealth: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  apiHealth,
  driveAccessToken,
  onConnectDrive,
  onSaveExportToDrive,
  onColabBridgeChanged,
  onSaveSettings,
  onConnectYouTube,
  onDisconnectYouTube,
  onRefreshHealth,
}) => {
  const [form, setForm] = useState<UserProfileSettings>(settings);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  useEffect(() => {
    setForm(settings);
    setWebhookError(null);
  }, [settings]);

  const [colabStatus, setColabStatus] = useState<ColabBridgeStatus | null>(null);
  const [pairingToken, setPairingToken] = useState<string>('');
  const [preferColabGpuState, setPreferColabGpuState] = useState<boolean>(() => getPreferColabGpu());
  const [showToken, setShowToken] = useState(false);
  const [isColabLoading, setIsColabLoading] = useState(false);
  const [colabError, setColabError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'mcp' | 'token' | 'cell' | null>(null);
  const [isTestingMcp, setIsTestingMcp] = useState(false);
  const [mcpDiagnostic, setMcpDiagnostic] = useState<ColabMcpDiagnosticResult | null>(null);

  const refreshColabStatus = async (rotate = false) => {
    setIsColabLoading(true);
    setColabError(null);
    try {
      const res = rotate
        ? await ensureColabPairingSession(true)
        : await fetchColabBridgeStatus();
      setColabStatus(res.status);
      setPairingToken(res.pairingToken);
      onColabBridgeChanged?.(res.status, preferColabGpuState);
    } catch (err) {
      setColabError(err instanceof Error ? err.message : 'Unable to reach Colab MCP Bridge.');
    } finally {
      setIsColabLoading(false);
    }
  };

  useEffect(() => {
    void refreshColabStatus(false);
    const id = window.setInterval(() => {
      void fetchColabBridgeStatus()
        .then((res) => {
          setColabStatus(res.status);
          setPairingToken(res.pairingToken);
          onColabBridgeChanged?.(res.status, getPreferColabGpu());
        })
        .catch(() => {});
    }, 8000);
    return () => window.clearInterval(id);
  }, []);

  const copyTextWithBadge = async (field: 'mcp' | 'token' | 'cell', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2200);
    } catch {
      setColabError('Clipboard copy was blocked. Use Download .ipynb instead.');
    }
  };

  const bridgeBaseUrl =
    colabStatus?.bridgeBaseUrl || (typeof window !== 'undefined' ? window.location.origin : '');
  const mcpUrl = colabStatus?.mcpUrl || `${bridgeBaseUrl}/api/mcp`;

  const handleDownloadNotebook = () => {
    if (!pairingToken || !colabStatus?.sessionId) return;
    const ipynb = buildColabNotebookJson({
      bridgeUrl: bridgeBaseUrl,
      pairingToken,
      sessionId: colabStatus.sessionId,
      userEmail: settings.email || undefined,
    });
    const blob = new Blob([ipynb], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ClipPulse_Colab_GPU_MCP_Worker.ipynb';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveNotebookToDrive = async () => {
    if (!pairingToken || !colabStatus?.sessionId) return;
    if (!driveAccessToken) {
      if (onConnectDrive) {
        await onConnectDrive();
      }
      return;
    }
    if (!onSaveExportToDrive) return;
    const ipynb = buildColabNotebookJson({
      bridgeUrl: bridgeBaseUrl,
      pairingToken,
      sessionId: colabStatus.sessionId,
      userEmail: settings.email || undefined,
    });
    await onSaveExportToDrive(
      'ClipPulse_Colab_GPU_MCP_Worker.ipynb',
      ipynb,
      'application/json'
    );
  };

  const handleCopyWorkerCell = () => {
    if (!pairingToken || !colabStatus?.sessionId) return;
    const script = buildColabWorkerPythonScript({
      bridgeUrl: bridgeBaseUrl,
      pairingToken,
      sessionId: colabStatus.sessionId,
    });
    void copyTextWithBadge('cell', script);
  };

  const handleTestMcpBridge = async () => {
    setIsTestingMcp(true);
    setColabError(null);
    try {
      const diag = await runColabMcpDiagnostics();
      setMcpDiagnostic(diag);
      setColabStatus(diag.status);
      onColabBridgeChanged?.(diag.status, preferColabGpuState);
    } catch (err) {
      setColabError(err instanceof Error ? err.message : 'MCP Bridge diagnostic failed.');
    } finally {
      setIsTestingMcp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawWebhook = (form.n8nWebhookUrl || '').trim();
    let normalizedWebhook = '';
    if (rawWebhook) {
      const isProd =
        typeof window !== 'undefined' &&
        !['localhost', '127.0.0.1'].includes(window.location.hostname);
      const check = validateN8nWebhookUrl(rawWebhook, { isProd });
      if (!check.valid || !check.normalizedUrl) {
        setWebhookError(check.error || 'Enter a valid https:// n8n webhook URL.');
        return;
      }
      normalizedWebhook = check.normalizedUrl;
    }
    setWebhookError(null);
    setIsSaving(true);
    setSavedNotice(false);
    try {
      const nextSettings: UserProfileSettings = {
        ...form,
        n8nWebhookUrl: normalizedWebhook,
      };
      setForm(nextSettings);
      await onSaveSettings(nextSettings);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="space-y-1">
        <h2 className="text-xl font-bold text-white">Settings & Automation Rules</h2>
        <p className="text-sm text-zinc-400">
          Manage your connected YouTube channel, default Shorts automation rules, brand voice
          prompt, and server-side Gemini model health.
        </p>
      </div>

      {/* Connected YouTube Channel Card */}
      <section className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-center shrink-0">
              <Youtube className="w-5 h-5 text-red-400" />
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-white">Connected YouTube Channel</h3>
              <p className="text-xs text-zinc-400">
                {settings.youtubeConnected
                  ? `${settings.youtubeChannelTitle || 'Connected Creator Channel'} · ${
                      settings.testMode ? 'Test Mode Simulation' : 'OAuth Authorized'
                    }`
                  : 'No YouTube channel connected yet. Connect via Google OAuth or stay in Test Mode.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onConnectYouTube()}
              className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{settings.youtubeConnected ? 'Refresh Token' : 'Connect YouTube'}</span>
            </button>
            {settings.youtubeConnected && (
              <button
                type="button"
                onClick={() => void onDisconnectYouTube()}
                className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Unlink className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Default Automation Rules Form */}
      <form
        onSubmit={handleSubmit}
        className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-white">Default Automation Rules</h3>
          {savedNotice && (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
              Rules saved
            </span>
          )}
        </div>

        <label className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-zinc-100">Auto-generate Shorts on paste</p>
            <p className="text-xs text-zinc-400">
              Immediately launch the AI clip discovery pipeline when a valid YouTube link is pasted
              into the Dashboard input.
            </p>
          </div>
          <input
            type="checkbox"
            checked={form.autoGenerateOnPaste}
            onChange={(e) => setForm({ ...form, autoGenerateOnPaste: e.target.checked })}
            className="w-4 h-4 accent-violet-500"
          />
        </label>

        <div className="grid sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="rule-privacy" className="block text-xs font-medium text-zinc-300">
              Default Privacy Status
            </label>
            <select
              id="rule-privacy"
              value={form.defaultPrivacy}
              onChange={(e) =>
                setForm({ ...form, defaultPrivacy: e.target.value as PrivacyStatus })
              }
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
            >
              <option value="private">Private</option>
              <option value="unlisted">Unlisted</option>
              <option value="public">Public</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rule-time" className="block text-xs font-medium text-zinc-300">
              Preferred Posting Time
            </label>
            <input
              id="rule-time"
              type="time"
              value={form.preferredPostingTime}
              onChange={(e) => setForm({ ...form, preferredPostingTime: e.target.value })}
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rule-caption" className="block text-xs font-medium text-zinc-300">
              Default Caption Preset
            </label>
            <select
              id="rule-caption"
              value={form.defaultCaptionPreset}
              onChange={(e) =>
                setForm({
                  ...form,
                  defaultCaptionPreset: e.target.value as CaptionStylePreset,
                })
              }
              className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
            >
              <option value="bold-yellow">Bold Yellow Pop</option>
              <option value="neon-cyan">Neon Cyan Glow</option>
              <option value="minimal-white">Minimal White Box</option>
              <option value="viral-karaoke">Viral Karaoke</option>
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="rule-brand-voice" className="block text-xs font-medium text-zinc-300">
            Custom AI Brand Voice System Instructions
          </label>
          <textarea
            id="rule-brand-voice"
            rows={4}
            maxLength={1200}
            value={form.brandVoicePrompt}
            onChange={(e) => setForm({ ...form, brandVoicePrompt: e.target.value })}
            placeholder="Example: Speak directly to technical founders. Avoid clickbait exclamation marks; favor crisp quantified claims and punchy active verbs."
            className="w-full p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="rule-n8n-webhook" className="block text-xs font-medium text-zinc-300">
            <span className="inline-flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-violet-400" />
              <span>n8n Automation Webhook URL (Optional)</span>
            </span>
          </label>
          <input
            id="rule-n8n-webhook"
            type="url"
            value={form.n8nWebhookUrl || ''}
            onChange={(e) => {
              setWebhookError(null);
              setForm({ ...form, n8nWebhookUrl: e.target.value });
            }}
            placeholder="https://your-n8n.example.com/webhook/clippulse-shorts"
            className="w-full h-10 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
          />
          <p className="text-[11px] text-zinc-400">
            Optional hands-free bridge: unlocks a 1-click &ldquo;Send All Clips to n8n&rdquo; button in
            Shorts Studio and Google Drive so n8n can process URL → Drive → YouTube without attaching an
            MP4 in your browser.
          </p>
          {webhookError && (
            <p role="alert" className="text-xs text-red-400">
              {webhookError}
            </p>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isSaving}
            className="h-10 px-5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            <span>Save Automation Rules</span>
          </button>
        </div>
      </form>

      {/* Usage & API Health Panel */}
      <section className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-emerald-400" />
            <h3 className="text-base font-bold text-white">Usage & API Health</h3>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshHealth()}
            className="h-8 px-3 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Check Status</span>
          </button>
        </div>

        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between">
            <span className="text-zinc-400">Server-Side Gemini Runtime</span>
            <span
              className={`font-semibold ${
                apiHealth?.geminiConfigured ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {apiHealth?.geminiConfigured ? 'Configured' : 'Awaiting Key'}
            </span>
          </div>
          <div className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-between">
            <span className="text-zinc-400">YouTube Upload Mode</span>
            <span
              className={`font-semibold ${
                apiHealth?.youtubeDirectOAuthReady || apiHealth?.youtubeOAuthConfigured
                  ? 'text-emerald-400'
                  : 'text-sky-400'
              }`}
            >
              {apiHealth?.youtubeDirectOAuthReady || apiHealth?.youtubeOAuthConfigured
                ? 'Direct YouTube OAuth Ready'
                : 'Sandbox Publish Mode'}
            </span>
          </div>
        </div>

        {apiHealth?.models && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-zinc-800/80 text-xs">
            {[
              ['Clip Discovery', apiHealth.models.clipDiscovery],
              ['Video & Image Analysis', apiHealth.models.videoAndImageAnalysis],
              ['Audio Transcription', apiHealth.models.audioTranscription],
              ['Live Mic Stream', apiHealth.models.liveTranscription],
              ['Instant Hook Rewrite', apiHealth.models.fastRewrite],
              ['Cover Image Studio', apiHealth.models.imageGeneration],
              ['B-Roll Video Gen', apiHealth.models.videoGeneration],
              ['Deep Strategy', apiHealth.models.deepThinking],
            ].map(([label, model]) => (
              <div key={label} className="p-3 rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-1">
                <p className="text-zinc-400 text-[11px]">{label}</p>
                <p className="font-mono text-zinc-200 text-[11px] truncate">{model}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Google Colab GPU MCP Bridge Card */}
      <section
        data-testid="colab-mcp-bridge-card"
        className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-11 h-11 rounded-lg border flex items-center justify-center shrink-0 ${
                colabStatus?.worker.online
                  ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-400'
                  : 'bg-zinc-950 border-zinc-800 text-violet-400'
              }`}
            >
              <Cpu className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-white">Google Colab GPU MCP Bridge</h3>
                <span
                  data-testid="colab-worker-status-badge"
                  className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                    colabStatus?.worker.online
                      ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-300'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                  }`}
                >
                  {colabStatus?.worker.online
                    ? `ONLINE · ${colabStatus.worker.gpuName}`
                    : 'Awaiting Colab Worker'}
                </span>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Offload 1080×1920 H.264 rendering (NVENC GPU), speaker-spotlight panning, color
                LUTs, and background music mixing to your Google account&apos;s Colab T4/L4/A100 GPU
                over Model Context Protocol (MCP).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void refreshColabStatus(false)}
            disabled={isColabLoading}
            className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isColabLoading ? 'animate-spin' : ''}`} />
            <span>Refresh GPU</span>
          </button>
        </div>

        <label className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer">
          <div>
            <p className="text-sm font-medium text-zinc-100">
              Route 9:16 video rendering through Google Colab GPU when online
            </p>
            <p className="text-xs text-zinc-400">
              Automatically falls back to in-browser rendering whenever Colab is offline.
            </p>
          </div>
          <input
            type="checkbox"
            checked={preferColabGpuState}
            onChange={(e) => {
              const next = e.target.checked;
              setPreferColabGpuState(next);
              setPreferColabGpu(next);
              onColabBridgeChanged?.(colabStatus, next);
            }}
            className="w-4 h-4 accent-violet-500"
          />
        </label>

        {colabStatus?.worker.online && (
          <div className="grid sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-lg bg-emerald-950/20 border border-emerald-800/40 space-y-0.5">
              <p className="text-zinc-400 text-[11px]">GPU Accelerator</p>
              <p className="font-mono font-semibold text-emerald-300 truncate">
                {colabStatus.worker.gpuName}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 space-y-0.5">
              <p className="text-zinc-400 text-[11px]">Hardware Encoder</p>
              <p className="font-mono font-semibold text-zinc-100">
                {colabStatus.worker.nvencAvailable ? 'h264_nvenc Ready' : 'libx264 Fallback'}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 space-y-0.5">
              <p className="text-zinc-400 text-[11px]">VRAM / Drive</p>
              <p className="font-mono text-zinc-100 truncate">
                {colabStatus.worker.vramTotalGb > 0 ? `${colabStatus.worker.vramTotalGb} GB` : 'CPU'}{' '}
                · {colabStatus.worker.driveMounted ? 'Drive Linked' : 'Relay Mode'}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 space-y-0.5">
              <p className="text-zinc-400 text-[11px]">Completed / Queue</p>
              <p className="font-mono text-zinc-100">
                {colabStatus.worker.completedJobs} done · {colabStatus.runningJobs} active
              </p>
            </div>
          </div>
        )}

        {/* MCP Endpoint & Pairing Token */}
        {typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-') && (
          <div className="p-3 rounded-lg bg-amber-950/30 border border-amber-700/50 text-xs text-amber-200 leading-relaxed">
            <strong>Colab Access Note:</strong> Google Colab cannot auto-start in the background or
            log into private <code className="font-mono text-[11px]">ais-dev-</code> preview URLs.
            To connect a live Colab GPU, open the published <strong>Shared App URL</strong>,
            download the <code className="font-mono text-[11px]">.ipynb</code> from there, and click{' '}
            <strong>Runtime → Run all</strong> in Google Colab. While Colab is offline, ClipPulse
            renders automatically in your browser.
          </div>
        )}

        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 space-y-2">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="font-medium">MCP JSON-RPC 2.0 Endpoint</span>
              <button
                type="button"
                onClick={() => void copyTextWithBadge('mcp', mcpUrl)}
                className="text-violet-400 hover:text-violet-300 inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedField === 'mcp' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    <span className="text-emerald-400">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy URL</span>
                  </>
                )}
              </button>
            </div>
            <p
              data-testid="colab-mcp-endpoint"
              className="font-mono text-[11px] text-zinc-200 truncate select-all"
            >
              {mcpUrl}
            </p>
          </div>

          <div className="p-3.5 rounded-lg bg-zinc-950 border border-zinc-800 space-y-2">
            <div className="flex items-center justify-between text-zinc-400">
              <span className="font-medium inline-flex items-center gap-1">
                <KeyRound className="w-3 h-3 text-violet-400" />
                <span>Bridge Pairing Token</span>
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  className="text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>{showToken ? 'Hide' : 'Show'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void copyTextWithBadge('token', pairingToken)}
                  disabled={!pairingToken}
                  className="text-violet-400 hover:text-violet-300 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  {copiedField === 'token' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void refreshColabStatus(true)}
                  className="text-zinc-400 hover:text-amber-300 cursor-pointer"
                >
                  Rotate
                </button>
              </div>
            </div>
            <p className="font-mono text-[11px] text-zinc-200 truncate">
              {pairingToken
                ? showToken
                  ? pairingToken
                  : `${pairingToken.slice(0, 10)}••••••••••••••••••••`
                : 'Pairing session initializing…'}
            </p>
          </div>
        </div>

        {/* One-Click Colab Notebook & Bridge Verification Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            data-testid="download-colab-ipynb-btn"
            onClick={handleDownloadNotebook}
            disabled={!pairingToken}
            className="h-9 px-3.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download .ipynb for Colab</span>
          </button>

          <button
            type="button"
            data-testid="save-colab-drive-btn"
            onClick={() => void handleSaveNotebookToDrive()}
            disabled={!pairingToken}
            className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>
              {driveAccessToken ? 'Save .ipynb to Google Drive' : 'Connect Drive & Save .ipynb'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleCopyWorkerCell}
            disabled={!pairingToken}
            className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {copiedField === 'cell' ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-400">Colab Cell Copied</span>
              </>
            ) : (
              <>
                <Terminal className="w-3.5 h-3.5" />
                <span>Copy Worker Cell</span>
              </>
            )}
          </button>

          <a
            href="https://colab.research.google.com/#create=true"
            target="_blank"
            rel="noopener noreferrer"
            className="h-9 px-3.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Open Google Colab</span>
          </a>

          <button
            type="button"
            data-testid="test-mcp-bridge-btn"
            onClick={() => void handleTestMcpBridge()}
            disabled={isTestingMcp}
            className="h-9 px-3.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ml-auto"
          >
            {isTestingMcp ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span>Test MCP Bridge</span>
          </button>
        </div>

        {mcpDiagnostic && (
          <div
            data-testid="mcp-diagnostic-result"
            className="p-3.5 rounded-lg bg-emerald-950/30 border border-emerald-800/50 text-xs text-emerald-200 space-y-1"
          >
            <p className="font-semibold flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                MCP Handshake Verified ({mcpDiagnostic.serverName} · {mcpDiagnostic.protocolVersion} ·{' '}
                {mcpDiagnostic.latencyMs}ms)
              </span>
            </p>
            <p className="text-[11px] font-mono text-emerald-300/90">
              {mcpDiagnostic.toolNames.length} MCP Tools Ready: {mcpDiagnostic.toolNames.join(', ')}
            </p>
          </div>
        )}

        {colabError && (
          <div className="p-3 rounded-lg bg-red-950/40 border border-red-800/60 text-xs text-red-200">
            {colabError}
          </div>
        )}
      </section>
    </div>
  );
};
