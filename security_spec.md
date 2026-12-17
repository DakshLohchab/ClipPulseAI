# ClipPulse AI — Firestore Security Specification (Phase 0)

## Data Invariants
1. **Strict Owner Isolation & PII Protection**: `/users/{userId}` contains PII (`email`). Only the verified owner (`request.auth.uid == userId`) can read or write their own profile document; listing `/users` is strictly forbidden.
2. **Project Ownership**: Every `/projects/{projectId}` document requires `ownerId == request.auth.uid`, valid ID format (`^[a-zA-Z0-9_\-]+$`), server timestamp equality on `createdAt`/`updatedAt`, and immutable `ownerId` and `createdAt`.
3. **Master Gate on Subcollections**: Every `/projects/{projectId}/clips/{clipId}` document MUST verify the parent `/projects/{projectId}` exists and belongs to `request.auth.uid`, and `clip.projectId == projectId`.
4. **Terminal State Protection**: Once a `scheduledPosts/{postId}` document reaches `status == 'published'`, it cannot be mutated back to `scheduled` or edited.
5. **Bounded Arrays & Strings**: All strings enforce explicit `.size()` ceilings matching `firebase-blueprint.json`; all arrays (`hashtags <= 15`, `captions <= 120`, `editingCues <= 20`) enforce strict size caps and element type checks.

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read** on `/users/user-1`.
2. **Cross-user PII read** (`user-2` reading `/users/user-1`).
3. **Unverified email write** (`email_verified: false` creating `/projects/proj-1`).
4. **Identity spoofing** (`user-1` creating `/projects/proj-1` with `ownerId: "user-2"`).
5. **Shadow field injection** (adding `isAdmin: true` or `quotaBypass: true` to `/users/user-1`).
6. **Oversized ID poisoning** (creating `/projects/` with a 200-char or invalid-char document ID).
7. **Timestamp forgery** (setting `createdAt` to a client-chosen past timestamp instead of `request.time`).
8. **Orphaned subcollection clip** (creating `/projects/missing-proj/clips/clip-1`).
9. **Cross-project clip hijacking** (`user-2` writing a clip under `user-1`'s project).
10. **Array flooding / Denial of Wallet** (sending 500 hashtags or 5000-character title).
11. **Immutable field tampering** (changing `ownerId` or `createdAt` during an update).
12. **Terminal state regression** (mutating a `published` document in `/scheduledPosts/{postId}`).
