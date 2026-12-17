import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Link2,
  Loader2,
  RefreshCw,
  Server,
  Unlink,
  Youtube,
} from 'lucide-react';
import type {
  ApiHealthStatus,
  CaptionStylePreset,
  PrivacyStatus,
  UserProfileSettings,
} from '../types/studio';

interface SettingsViewProps {
  settings: UserProfileSettings;
  apiHealth: ApiHealthStatus | null;
  onSaveSettings: (updated: UserProfileSettings) => Promise<void>;
  onConnectYouTube: () => Promise<void>;
  onDisconnectYouTube: () => Promise<void>;
  onRefreshHealth: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  apiHealth,
  onSaveSettings,
  onConnectYouTube,
  onDisconnectYouTube,
  onRefreshHealth,
}) => {
  const [form, setForm] = useState<UserProfileSettings>(settings);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSavedNotice(false);
    try {
      await onSaveSettings(form);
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
    </div>
  );
};
