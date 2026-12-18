import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-db82f14b-a0aa-47ab-b069-b6b7c83865c0';
export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);

export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
];

export const YOUTUBE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
];

const OAUTH_TOKEN_TTL_MS = 55 * 60 * 1000;

// In-memory OAuth access token caches (never persisted in localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
let cachedDriveExpiresAtMs = 0;
let cachedYouTubeAccessToken: string | null = null;
let cachedYouTubeExpiresAtMs = 0;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function subscribeToAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      cachedDriveAccessToken = null;
      cachedDriveExpiresAtMs = 0;
      cachedYouTubeAccessToken = null;
      cachedYouTubeExpiresAtMs = 0;
    }
    callback(user);
  });
}

export type GoogleSignInScopeMode = 'drive' | 'youtube' | 'basic';

export async function signInWithGoogle(options?: {
  scopeMode?: GoogleSignInScopeMode;
}): Promise<{ user: User; accessToken: string | null; scopeMode: GoogleSignInScopeMode }> {
  const scopeMode: GoogleSignInScopeMode = options?.scopeMode ?? 'drive';
  const provider = new GoogleAuthProvider();

  // Google OAuth forbids combining YouTube Brand-Account scopes with Google Drive scopes
  // in the same consent request (Error 400: invalid_request). Always request them separately.
  if (scopeMode === 'drive') {
    for (const scope of GOOGLE_DRIVE_SCOPES) {
      provider.addScope(scope);
    }
  } else if (scopeMode === 'youtube') {
    for (const scope of YOUTUBE_OAUTH_SCOPES) {
      provider.addScope(scope);
    }
    // Always show Google consent + channel picker so youtube.upload permission is explicitly granted
    provider.setCustomParameters({
      prompt: 'consent select_account',
    });
  }

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken ?? null;
  if (accessToken) {
    const expiresAtMs = Date.now() + OAUTH_TOKEN_TTL_MS;
    if (scopeMode === 'drive') {
      cachedDriveAccessToken = accessToken;
      cachedDriveExpiresAtMs = expiresAtMs;
    } else if (scopeMode === 'youtube') {
      cachedYouTubeAccessToken = accessToken;
      cachedYouTubeExpiresAtMs = expiresAtMs;
    }
  }
  return { user: result.user, accessToken, scopeMode };
}

export async function signInWithEmail(email: string, password: string, mode: 'login' | 'signup') {
  try {
    if (mode === 'signup') {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      if (cred.user && !cred.user.emailVerified) {
        void sendEmailVerification(cred.user).catch(() => {});
      }
      return cred;
    }
    return await signInWithEmailAndPassword(auth, email, password);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/operation-not-allowed') {
      throw new Error(
        'Email/Password sign-in is not yet enabled in your Firebase project. Enable it in Firebase Console > Authentication > Sign-in method, or use Sign in with Google.'
      );
    }
    throw err;
  }
}

export function getCachedDriveToken(): string | null {
  if (!cachedDriveAccessToken) return null;
  if (cachedDriveExpiresAtMs > 0 && Date.now() >= cachedDriveExpiresAtMs) {
    cachedDriveAccessToken = null;
    cachedDriveExpiresAtMs = 0;
    return null;
  }
  return cachedDriveAccessToken;
}

export function getCachedYouTubeToken(): string | null {
  if (!cachedYouTubeAccessToken) return null;
  if (cachedYouTubeExpiresAtMs > 0 && Date.now() >= cachedYouTubeExpiresAtMs) {
    cachedYouTubeAccessToken = null;
    cachedYouTubeExpiresAtMs = 0;
    return null;
  }
  return cachedYouTubeAccessToken;
}

export function clearDriveToken() {
  cachedDriveAccessToken = null;
  cachedDriveExpiresAtMs = 0;
}

export function clearYouTubeToken() {
  cachedYouTubeAccessToken = null;
  cachedYouTubeExpiresAtMs = 0;
}

export async function logoutUser() {
  cachedDriveAccessToken = null;
  cachedDriveExpiresAtMs = 0;
  cachedYouTubeAccessToken = null;
  cachedYouTubeExpiresAtMs = 0;
  await signOut(auth);
}
