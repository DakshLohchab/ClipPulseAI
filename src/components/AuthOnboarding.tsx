import React, { useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Film,
  Lock,
  Mail,
  Play,
  ShieldCheck,
  Youtube,
} from 'lucide-react';
import { STUDIO_ASSETS } from '../data/sampleProjects';

interface AuthOnboardingProps {
  onGoogleSignIn: (scopeMode: 'drive' | 'youtube') => Promise<void>;
  onEmailAuth: (email: string, password: string, mode: 'login' | 'signup') => Promise<void>;
  onContinueTestMode: () => void;
  authError: string | null;
  isAuthenticating: boolean;
}

export const AuthOnboarding: React.FC<AuthOnboardingProps> = ({
  onGoogleSignIn,
  onEmailAuth,
  onContinueTestMode,
  authError,
  isAuthenticating,
}) => {
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [googleScopeMode, setGoogleScopeMode] = useState<'drive' | 'youtube'>('drive');
  const [localError, setLocalError] = useState<string | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!email.trim() || !email.includes('@')) {
      setLocalError('Enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }
    try {
      await onEmailAuth(email.trim(), password, authMode);
    } catch {
      // Handled via authError prop
    }
  };

  const displayError = localError || authError;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 grid lg:grid-cols-12">
      {/* Left Visual Showcase Column */}
      <div className="lg:col-span-7 relative overflow-hidden border-b lg:border-b-0 lg:border-r border-zinc-800/80 flex flex-col justify-between p-8 lg:p-14 min-h-[360px] lg:min-h-screen">
        {!heroImgFailed ? (
          <img
            src={STUDIO_ASSETS.heroBackdrop}
            alt="ClipPulse AI dark post-production editing studio"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-40"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-zinc-900 via-zinc-950 to-violet-950/40" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/75 to-zinc-950/35" />

        {/* Brand Wordmark */}
        <div className="relative z-10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-violet-600 flex items-center justify-center shadow-lg shadow-violet-950/50">
            <Film className="w-5 h-5 text-white" />
          </div>
          <span className="text-lg font-bold tracking-tight text-white">ClipPulse AI</span>
        </div>

        {/* Hero Copy */}
        <div className="relative z-10 max-w-xl space-y-6 my-12 lg:my-0">
          <p className="text-xs font-medium tracking-wider text-emerald-400">
            Automated YouTube-to-Shorts Studio
          </p>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-bold tracking-tight text-white leading-[1.12]">
            Turn long-form YouTube videos into viral 9:16 Shorts in minutes.
          </h1>
          <p className="text-base text-zinc-300 leading-relaxed max-w-lg">
            Analyze full episodes with Gemini multimodal AI, score hook retention, render dynamic
            karaoke captions, and publish directly to your YouTube channel or scheduling queue.
          </p>

          <div className="grid sm:grid-cols-3 gap-6 pt-4 border-t border-zinc-800/80">
            <div>
              <p className="text-2xl font-bold text-white tabular-nums">9:16</p>
              <p className="text-xs text-zinc-400 mt-1">Vertical framing & safe zones</p>
            </div>
            <div>
              <p className="text-2xl font-bold text-white tabular-nums">4-Axis</p>
              <p className="text-xs text-zinc-400 mt-1">Virality & retention scoring</p>
            </div>
            <div>
              <p className="text-2xl font-bold text-white tabular-nums">Direct</p>
              <p className="text-xs text-zinc-400 mt-1">YouTube v3 & Drive sync</p>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-4 text-xs text-zinc-400">
          <span>Server-side Gemini orchestration</span>
          <span aria-hidden="true">·</span>
          <span>Cloud Firestore sync</span>
          <span aria-hidden="true">·</span>
          <span>Google Drive export</span>
        </div>
      </div>

      {/* Right Auth & Channel Onboarding Panel */}
      <div className="lg:col-span-5 flex items-center justify-center p-6 sm:p-10 lg:p-14 bg-zinc-950">
        <div className="w-full max-w-md space-y-7">
          <div className="space-y-2">
            <h2 className="text-2xl font-bold text-white tracking-tight">Sign in to your studio</h2>
            <p className="text-sm text-zinc-400">
              Connect your Google account for Firestore sync, Google Drive assets, and YouTube
              channel publishing—or launch immediately in Test Mode.
            </p>
          </div>

          {displayError && (
            <div
              role="alert"
              className="p-3.5 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 leading-relaxed"
            >
              {displayError}
            </div>
          )}

          {/* Official-style Sign in with Google Button */}
          <div className="space-y-3">
            <button
              type="button"
              disabled={isAuthenticating}
              onClick={() => onGoogleSignIn(googleScopeMode)}
              className="w-full h-11 px-4 rounded-lg bg-white hover:bg-zinc-100 text-zinc-900 font-medium text-sm flex items-center justify-center gap-3 transition-colors disabled:opacity-60 cursor-pointer"
            >
              <svg
                version="1.1"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 48 48"
                className="w-5 h-5 shrink-0"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>{isAuthenticating ? 'Connecting account...' : 'Sign in with Google'}</span>
            </button>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setGoogleScopeMode('drive')}
                  className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    googleScopeMode === 'drive'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Google Drive Access
                </button>
                <button
                  type="button"
                  onClick={() => setGoogleScopeMode('youtube')}
                  className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    googleScopeMode === 'youtube'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  YouTube Channel Access
                </button>
              </div>
              <p className="text-[11px] text-zinc-500 leading-relaxed">
                Google authorizes Drive and YouTube separately. Connect one now and link the other
                anytime inside Google Drive or Settings.
              </p>
            </div>
          </div>

          {/* Divider */}
          <div className="relative flex items-center">
            <div className="flex-grow border-t border-zinc-800" />
            <span className="px-3 text-xs text-zinc-500">or continue with email</span>
            <div className="flex-grow border-t border-zinc-800" />
          </div>

          {/* Email / Password Form */}
          <form onSubmit={handleEmailSubmit} className="space-y-4">
            <div className="flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-lg">
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  authMode === 'login'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => setAuthMode('signup')}
                className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  authMode === 'signup'
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Create Account
              </button>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="auth-email" className="block text-xs font-medium text-zinc-300">
                Email address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="creator@studio.com"
                  className="w-full h-10 pl-9 pr-3 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="block text-xs font-medium text-zinc-300">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full h-10 pl-9 pr-3 rounded-lg bg-zinc-900 border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isAuthenticating}
              className="w-full h-10 px-4 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-medium transition-colors disabled:opacity-60 cursor-pointer"
            >
              {authMode === 'login' ? 'Sign in with Email' : 'Create Creator Account'}
            </button>
          </form>

          {/* Instant Test Mode Onboarding Card */}
          <div className="pt-4 border-t border-zinc-800/80 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Youtube className="w-4 h-4 text-emerald-400" />
                  <span>Quick Onboarding — Test Mode</span>
                </div>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Explore the full studio immediately with a simulated YouTube channel, sample
                  episodes, and Sandbox Publish Mode—no OAuth secrets required.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onContinueTestMode}
              className="w-full h-11 px-4 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Continue in Test Mode</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex items-center justify-between text-[11px] text-zinc-500 pt-1">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                Zero API keys exposed to browser
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-violet-400" />
                Connect YouTube anytime
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
