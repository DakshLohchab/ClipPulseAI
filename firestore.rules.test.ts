import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');

test('firestore.rules enforces Eight Pillars and Dirty Dozen invariants', () => {
  const rules = fs.readFileSync(rulesPath, 'utf-8');

  // Pillar 0 & 4: Default deny catch-all at top
  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  // Pillar 2 & 3: Path ID hardening & strict validation helpers
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /function isValidUserProfile\(data\)/);
  assert.match(rules, /function isValidVideoProject\(data\)/);
  assert.match(rules, /function isValidGeneratedClip\(data\)/);
  assert.match(rules, /function isValidScheduledPost\(data\)/);

  // Pillar 1: Master Gate on clips subcollection checking parent project owner
  assert.match(rules, /function ownsParentProject\(projectId\)/);
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/projects\/\$\(projectId\)\)\.data\.ownerId == request\.auth\.uid/);

  // Pillar 5: Bounded array and map checks
  assert.match(rules, /data\.hashtags\.size\(\) <= 15/);
  assert.match(rules, /data\.captions\.size\(\) <= 120/);
  assert.match(rules, /data\.editingCues\.size\(\) <= 20/);
  assert.match(rules, /data\.studioPrefs is map && data\.studioPrefs\.size\(\) <= 24/);

  // Pillar 6: PII isolation (users collection denies list)
  assert.match(rules, /allow list: if false;/);

  // Pillar 8: Query enforcer on list rules and safe get existence check
  assert.match(rules, /allow list: if isSignedIn\(\) && existing\(\)\.ownerId == request\.auth\.uid;/);
  assert.match(rules, /allow get:[\s\S]*resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid/);

  // Verified email enforcement & server timestamps & terminal state lock
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rules, /existing\(\)\.status != 'published'/);
});
