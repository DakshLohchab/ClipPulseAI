import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildN8nWebhookPayload,
  isAllowedDriveUploadUrl,
  isBlockedIpAddress,
  validateN8nWebhookUrl,
} from './n8nBridge';

test('isAllowedDriveUploadUrl strictly allows Google Drive upload session URLs', () => {
  assert.equal(
    isAllowedDriveUploadUrl(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc123'
    ),
    true
  );
  assert.equal(
    isAllowedDriveUploadUrl('http://www.googleapis.com/upload/drive/v3/files?upload_id=abc'),
    false
  );
  assert.equal(
    isAllowedDriveUploadUrl('https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc'),
    false
  );
  assert.equal(
    isAllowedDriveUploadUrl('https://evil.example.com/upload/drive/v3/files'),
    false
  );
  assert.equal(
    isAllowedDriveUploadUrl('https://user@www.googleapis.com/upload/drive/v3/files'),
    false
  );
  assert.equal(
    isAllowedDriveUploadUrl('https://www.googleapis.com:8443/upload/drive/v3/files'),
    false
  );
});

test('isBlockedIpAddress catches private, loopback, link-local, and metadata IPs', () => {
  assert.equal(isBlockedIpAddress('127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('10.12.0.5'), true);
  assert.equal(isBlockedIpAddress('172.16.0.1'), true);
  assert.equal(isBlockedIpAddress('172.31.255.255'), true);
  assert.equal(isBlockedIpAddress('172.32.0.1'), false);
  assert.equal(isBlockedIpAddress('192.168.1.42'), true);
  assert.equal(isBlockedIpAddress('169.254.169.254'), true);
  assert.equal(isBlockedIpAddress('::1'), true);
  assert.equal(isBlockedIpAddress('fc00::1'), true);
  assert.equal(isBlockedIpAddress('fe80::1'), true);
  assert.equal(isBlockedIpAddress('::ffff:7f00:1'), true);
  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
});

test('validateN8nWebhookUrl enforces HTTPS, blocks private IPs, and allows explicit localhost only in dev', () => {
  assert.equal(
    validateN8nWebhookUrl('https://n8n.creatorflow.io/webhook/shorts', { isProd: true }).valid,
    true
  );
  assert.equal(
    validateN8nWebhookUrl('http://n8n.creatorflow.io/webhook/shorts', { isProd: false }).valid,
    false
  );
  assert.equal(
    validateN8nWebhookUrl('https://127.0.0.1:5678/webhook/test', { isProd: false }).valid,
    false
  );
  assert.equal(
    validateN8nWebhookUrl('https://169.254.169.254/latest/meta-data', { isProd: false }).valid,
    false
  );
  assert.equal(
    validateN8nWebhookUrl('https://192.168.1.50/webhook', { isProd: false }).valid,
    false
  );
  assert.equal(
    validateN8nWebhookUrl('http://localhost:5678/webhook/shorts', { isProd: false }).valid,
    true
  );
  assert.equal(
    validateN8nWebhookUrl('http://localhost:5678/webhook/shorts', { isProd: true }).valid,
    false
  );
  assert.equal(
    validateN8nWebhookUrl('https://user:pass@n8n.example.com/hook', { isProd: false }).valid,
    false
  );
});

test('buildN8nWebhookPayload outputs exact project and clip structure', () => {
  const payload = buildN8nWebhookPayload({
    project: {
      youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      youtubeVideoId: 'dQw4w9WgXcQ',
      title: 'Deep Dive Episode',
    },
    privacyStatus: 'unlisted',
    clips: [
      {
        id: 'clip_1',
        title: 'Hook Moment #Shorts',
        description: 'Key insight',
        hashtags: ['#Shorts', '#AI'],
        startTime: 12,
        endTime: 44,
        hookOverlay: 'WAIT FOR IT',
        captions: [{ id: 'c1', start: 0, end: 2.5, text: 'Watch this shift', highlightWord: 'shift' }],
      },
    ],
  });

  assert.deepEqual(payload, {
    youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    videoId: 'dQw4w9WgXcQ',
    title: 'Deep Dive Episode',
    privacyStatus: 'unlisted',
    clips: [
      {
        title: 'Hook Moment #Shorts',
        description: 'Key insight',
        hashtags: ['#Shorts', '#AI'],
        startTime: 12,
        endTime: 44,
        hookOverlay: 'WAIT FOR IT',
        captions: [{ start: 0, end: 2.5, text: 'Watch this shift', highlightWord: 'shift' }],
      },
    ],
  });
});
