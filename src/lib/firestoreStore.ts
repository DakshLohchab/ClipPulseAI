import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  GeneratedClip,
  ScheduledPost,
  UserProfileSettings,
  VideoProject,
} from '../types/studio';
import { sanitizeClipBounds } from '../utils/studioLogic';

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  return new Date().toISOString();
}

function nonEmptyStr(val: unknown, fallback: string, maxLen: number): string {
  const s = String(val ?? '').trim();
  return (s || fallback).slice(0, maxLen);
}

export async function loadUserProfile(userId: string): Promise<UserProfileSettings | null> {
  const path = `users/${userId}`;
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      ownerId: String(d.ownerId || userId),
      displayName: String(d.displayName || 'Creator'),
      email: String(d.email || ''),
      photoUrl: String(d.photoUrl || ''),
      youtubeChannelTitle: String(d.youtubeChannelTitle || ''),
      youtubeChannelId: String(d.youtubeChannelId || ''),
      youtubeConnected: Boolean(d.youtubeConnected),
      testMode: Boolean(d.testMode),
      autoGenerateOnPaste: Boolean(d.autoGenerateOnPaste),
      defaultPrivacy: (d.defaultPrivacy as UserProfileSettings['defaultPrivacy']) || 'unlisted',
      preferredPostingTime: String(d.preferredPostingTime || '18:00'),
      defaultCaptionPreset:
        (d.defaultCaptionPreset as UserProfileSettings['defaultCaptionPreset']) || 'bold-yellow',
      brandVoicePrompt: String(d.brandVoicePrompt || ''),
      createdAt: toIsoString(d.createdAt),
      updatedAt: toIsoString(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserProfile(
  userId: string,
  profile: UserProfileSettings,
  existsAlready: boolean
): Promise<void> {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  try {
    if (!existsAlready) {
      await setDoc(ref, {
        ownerId: userId,
        displayName: profile.displayName.slice(0, 120) || 'Creator',
        email: profile.email.slice(0, 254) || 'creator@clippulse.local',
        photoUrl: profile.photoUrl.slice(0, 512),
        youtubeChannelTitle: profile.youtubeChannelTitle.slice(0, 140),
        youtubeChannelId: profile.youtubeChannelId.slice(0, 128),
        youtubeConnected: Boolean(profile.youtubeConnected),
        testMode: Boolean(profile.testMode),
        autoGenerateOnPaste: Boolean(profile.autoGenerateOnPaste),
        defaultPrivacy: profile.defaultPrivacy,
        preferredPostingTime: profile.preferredPostingTime.slice(0, 16) || '18:00',
        defaultCaptionPreset: profile.defaultCaptionPreset,
        brandVoicePrompt: profile.brandVoicePrompt.slice(0, 1200),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: profile.displayName.slice(0, 120) || 'Creator',
        photoUrl: profile.photoUrl.slice(0, 512),
        youtubeChannelTitle: profile.youtubeChannelTitle.slice(0, 140),
        youtubeChannelId: profile.youtubeChannelId.slice(0, 128),
        youtubeConnected: Boolean(profile.youtubeConnected),
        testMode: Boolean(profile.testMode),
        autoGenerateOnPaste: Boolean(profile.autoGenerateOnPaste),
        defaultPrivacy: profile.defaultPrivacy,
        preferredPostingTime: profile.preferredPostingTime.slice(0, 16) || '18:00',
        defaultCaptionPreset: profile.defaultCaptionPreset,
        brandVoicePrompt: profile.brandVoicePrompt.slice(0, 1200),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsAlready ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function loadUserProjects(ownerId: string): Promise<VideoProject[]> {
  const path = 'projects';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(30));
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        ownerId: String(d.ownerId),
        youtubeUrl: String(d.youtubeUrl),
        youtubeVideoId: String(d.youtubeVideoId),
        title: String(d.title),
        channelName: String(d.channelName),
        thumbnailUrl: String(d.thumbnailUrl || ''),
        durationSeconds: Number(d.durationSeconds || 600),
        targetClipCount: Number(d.targetClipCount || 3),
        targetDurationRange: d.targetDurationRange || '30-45s',
        nicheTone: d.nicheTone || 'High-Energy',
        publishMode: d.publishMode || 'review_queue',
        status: d.status || 'clips_ready',
        clipsCount: Number(d.clipsCount || 0),
        avgViralityScore: Number(d.avgViralityScore || 0),
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      } as VideoProject;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveProjectToFirestore(
  project: VideoProject,
  isUpdate?: boolean
): Promise<void> {
  const path = `projects/${project.id}`;
  const ref = doc(db, 'projects', project.id);
  let exists = Boolean(isUpdate);
  try {
    if (isUpdate === undefined) {
      const snap = await getDoc(ref);
      exists = snap.exists();
    }
    const title = nonEmptyStr(project.title, 'Untitled Video', 200);
    const channelName = nonEmptyStr(project.channelName, 'YouTube Creator', 140);
    const thumbnailUrl = String(project.thumbnailUrl || '').slice(0, 512);
    const durationSeconds = Math.max(1, Math.min(86400, Math.round(project.durationSeconds || 600)));
    const clipsCount = Math.max(0, Math.min(30, Math.round(project.clipsCount || 0)));
    const avgViralityScore = Math.max(0, Math.min(100, Number(project.avgViralityScore) || 0));

    if (exists) {
      await updateDoc(ref, {
        title,
        channelName,
        thumbnailUrl,
        durationSeconds,
        status: project.status,
        clipsCount,
        avgViralityScore,
        publishMode: project.publishMode,
        updatedAt: serverTimestamp(),
      });
    } else {
      const rawVideoId = nonEmptyStr(project.youtubeVideoId, 'unknown', 32).replace(
        /[^a-zA-Z0-9_-]/g,
        ''
      );
      const youtubeVideoId = (rawVideoId || 'unknown').slice(0, 32);
      const youtubeUrl = nonEmptyStr(
        project.youtubeUrl,
        `https://www.youtube.com/watch?v=${youtubeVideoId}`,
        512
      );
      await setDoc(ref, {
        ownerId: project.ownerId,
        youtubeUrl,
        youtubeVideoId,
        title,
        channelName,
        thumbnailUrl,
        durationSeconds,
        targetClipCount: Math.max(1, Math.min(15, Math.round(project.targetClipCount || 3))),
        targetDurationRange: project.targetDurationRange,
        nicheTone: project.nicheTone,
        publishMode: project.publishMode,
        status: project.status,
        clipsCount,
        avgViralityScore,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function loadClipsForProject(
  ownerId: string,
  projectId: string
): Promise<GeneratedClip[]> {
  const path = `projects/${projectId}/clips`;
  try {
    const q = query(
      collection(db, 'projects', projectId, 'clips'),
      where('ownerId', '==', ownerId),
      limit(30)
    );
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        ownerId: String(d.ownerId),
        projectId: String(d.projectId),
        title: String(d.title),
        description: String(d.description || ''),
        hashtags: Array.isArray(d.hashtags) ? d.hashtags : [],
        startTime: Number(d.startTime || 0),
        endTime: Number(d.endTime || 30),
        startFormatted: String(d.startFormatted || '00:00'),
        endFormatted: String(d.endFormatted || '00:30'),
        viralityScore: Number(d.viralityScore || 85),
        hookStrength: Number(d.hookStrength || 85),
        pacingEnergy: Number(d.pacingEnergy || 85),
        emotionalPeak: Number(d.emotionalPeak || 85),
        replayValue: Number(d.replayValue || 85),
        aiReasoning: String(d.aiReasoning || ''),
        hookOverlay: String(d.hookOverlay || ''),
        captionStyle: d.captionStyle || 'bold-yellow',
        captionFontSize: Number(d.captionFontSize || 28),
        captionYPosition: Number(d.captionYPosition || 68),
        captions: Array.isArray(d.captions) ? d.captions : [],
        editingCues: Array.isArray(d.editingCues) ? d.editingCues : [],
        status: d.status || 'ready',
        privacyStatus: d.privacyStatus || 'unlisted',
        scheduledFor: d.scheduledFor ? String(d.scheduledFor) : undefined,
        youtubeShortId: d.youtubeShortId ? String(d.youtubeShortId) : undefined,
        sandboxMode: Boolean(d.sandboxMode),
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      } as GeneratedClip;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveClipToFirestore(clip: GeneratedClip, isUpdate = false): Promise<void> {
  const safe = sanitizeClipBounds(clip);
  const path = `projects/${safe.projectId}/clips/${safe.id}`;
  const ref = doc(db, 'projects', safe.projectId, 'clips', safe.id);
  try {
    if (!isUpdate) {
      const payload: Record<string, unknown> = {
        ownerId: safe.ownerId,
        projectId: safe.projectId,
        title: safe.title,
        description: safe.description,
        hashtags: safe.hashtags,
        startTime: safe.startTime,
        endTime: safe.endTime,
        startFormatted: safe.startFormatted,
        endFormatted: safe.endFormatted,
        viralityScore: safe.viralityScore,
        hookStrength: safe.hookStrength,
        pacingEnergy: safe.pacingEnergy,
        emotionalPeak: safe.emotionalPeak,
        replayValue: safe.replayValue,
        aiReasoning: safe.aiReasoning,
        hookOverlay: safe.hookOverlay,
        captionStyle: safe.captionStyle,
        captionFontSize: safe.captionFontSize,
        captionYPosition: safe.captionYPosition,
        captions: safe.captions,
        editingCues: safe.editingCues,
        status: safe.status,
        privacyStatus: safe.privacyStatus,
        sandboxMode: safe.sandboxMode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safe.scheduledFor && safe.scheduledFor.trim()) {
        payload.scheduledFor = safe.scheduledFor.trim().slice(0, 64);
      }
      if (safe.youtubeShortId) payload.youtubeShortId = safe.youtubeShortId.slice(0, 64);
      await setDoc(ref, payload);
    } else {
      const updatePayload: Record<string, unknown> = {
        title: safe.title,
        description: safe.description,
        hashtags: safe.hashtags,
        startTime: safe.startTime,
        endTime: safe.endTime,
        startFormatted: nonEmptyStr(safe.startFormatted, '00:00', 16),
        endFormatted: nonEmptyStr(safe.endFormatted, '00:30', 16),
        hookOverlay: safe.hookOverlay,
        captionStyle: safe.captionStyle,
        captionFontSize: safe.captionFontSize,
        captionYPosition: safe.captionYPosition,
        captions: safe.captions,
        editingCues: safe.editingCues,
        status: safe.status,
        privacyStatus: safe.privacyStatus,
        sandboxMode: safe.sandboxMode,
        updatedAt: serverTimestamp(),
      };
      if (safe.scheduledFor && safe.scheduledFor.trim()) {
        updatePayload.scheduledFor = safe.scheduledFor.trim().slice(0, 64);
      } else {
        updatePayload.scheduledFor = deleteField();
      }
      if (safe.youtubeShortId) updatePayload.youtubeShortId = safe.youtubeShortId.slice(0, 64);
      await updateDoc(ref, updatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, isUpdate ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function loadScheduledPosts(ownerId: string): Promise<ScheduledPost[]> {
  const path = 'scheduledPosts';
  try {
    const q = query(collection(db, path), where('ownerId', '==', ownerId), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((docSnap) => {
      const d = docSnap.data();
      return {
        id: docSnap.id,
        ownerId: String(d.ownerId),
        projectId: String(d.projectId),
        clipId: String(d.clipId),
        title: String(d.title),
        description: String(d.description || ''),
        hashtags: Array.isArray(d.hashtags) ? d.hashtags : [],
        thumbnailUrl: String(d.thumbnailUrl || ''),
        privacyStatus: d.privacyStatus || 'unlisted',
        scheduledFor: String(d.scheduledFor || new Date().toISOString()),
        status: d.status || 'scheduled',
        publishMode: d.publishMode || 'sandbox',
        youtubeVideoId: d.youtubeVideoId ? String(d.youtubeVideoId) : undefined,
        apiRequestLog: String(d.apiRequestLog || ''),
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      } as ScheduledPost;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveScheduledPostToFirestore(
  post: ScheduledPost,
  isUpdate?: boolean
): Promise<void> {
  const path = `scheduledPosts/${post.id}`;
  const ref = doc(db, 'scheduledPosts', post.id);
  let exists = Boolean(isUpdate);
  try {
    if (isUpdate === undefined) {
      const snap = await getDoc(ref);
      exists = snap.exists();
    }
    const title = nonEmptyStr(post.title, 'Untitled Short #Shorts', 120);
    const description = String(post.description || '').slice(0, 2000);
    const hashtags = (Array.isArray(post.hashtags) ? post.hashtags : []).slice(0, 15);
    const scheduledFor = nonEmptyStr(post.scheduledFor, new Date().toISOString(), 64);
    const apiRequestLog = String(post.apiRequestLog || '').slice(0, 4000);

    if (exists) {
      const updatePayload: Record<string, unknown> = {
        title,
        description,
        hashtags,
        privacyStatus: post.privacyStatus,
        scheduledFor,
        status: post.status,
        publishMode: post.publishMode,
        apiRequestLog,
        updatedAt: serverTimestamp(),
      };
      if (post.youtubeVideoId) updatePayload.youtubeVideoId = post.youtubeVideoId.slice(0, 64);
      await updateDoc(ref, updatePayload);
    } else {
      const createPayload: Record<string, unknown> = {
        ownerId: post.ownerId,
        projectId: post.projectId,
        clipId: post.clipId,
        title,
        description,
        hashtags,
        thumbnailUrl: String(post.thumbnailUrl || '').slice(0, 512),
        privacyStatus: post.privacyStatus,
        scheduledFor,
        status: post.status,
        publishMode: post.publishMode,
        apiRequestLog,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (post.youtubeVideoId) createPayload.youtubeVideoId = post.youtubeVideoId.slice(0, 64);
      await setDoc(ref, createPayload);
    }
  } catch (error) {
    handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteScheduledPostFromFirestore(postId: string): Promise<void> {
  const path = `scheduledPosts/${postId}`;
  try {
    await deleteDoc(doc(db, 'scheduledPosts', postId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
