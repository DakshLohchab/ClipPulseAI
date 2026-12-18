import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_BYTES,
  DRIVE_CHUNK_BYTES,
  confirmedBytes,
  parseRetryAfterSeconds,
  resumeVideoUpload,
  validUploadRange,
} from './resumableUpload';

const done = () => Response.json({ uploadedToYouTube: true, youtubeVideoId: 'test-video' });
const noDelay = async () => {};
const sample = new Blob([new Uint8Array(1000)]);

test('checks byte ranges, probes, last chunks and YouTube/Drive acknowledgements', () => {
  assert.equal(CHUNK_BYTES, 1024 * 1024);
  assert.equal(DRIVE_CHUNK_BYTES, 2 * 1024 * 1024);
  assert.equal(validUploadRange('bytes */1000', 0), true);
  assert.equal(validUploadRange('bytes */1000', 1), false);
  assert.equal(validUploadRange('bytes 900-999/1000', 100), true);
  assert.equal(validUploadRange('bytes 0-999/1000', 999), false);
  assert.equal(validUploadRange('bytes 0-1000/1000', 1001), false);
  assert.equal(validUploadRange('bytes 900-10/1000', 10), false);
  assert.equal(
    validUploadRange(`bytes 0-${DRIVE_CHUNK_BYTES - 1}/${DRIVE_CHUNK_BYTES + 500}`, DRIVE_CHUNK_BYTES, DRIVE_CHUNK_BYTES),
    true
  );
  assert.equal(
    validUploadRange(`bytes ${DRIVE_CHUNK_BYTES}-${DRIVE_CHUNK_BYTES + 499}/${DRIVE_CHUNK_BYTES + 500}`, 500, DRIVE_CHUNK_BYTES),
    true
  );
  assert.equal(confirmedBytes('bytes=0-199'), 200);
  assert.equal(confirmedBytes(null), 0);
  assert.throws(() => confirmedBytes('bytes=1-100'));
});

test('splits at 1 MiB and accepts a final chunk of one byte', async () => {
  const video = new Blob([new Uint8Array(CHUNK_BYTES + 1)]);
  const sizes: number[] = [];
  const progress: number[] = [];
  const id = await resumeVideoUpload(video, async (range, body) => {
    sizes.push(body.size);
    if (!validUploadRange(range, body.size)) return new Response(null, { status: 400 });
    return sizes.length === 1 ? Response.json({ nextOffset: CHUNK_BYTES }) : done();
  }, p => progress.push(p), noDelay);
  assert.equal(id, 'test-video');
  assert.deepEqual(sizes, [CHUNK_BYTES, 1]);
  assert.deepEqual(progress, [99, 100]);
});

test('re-throws AbortError immediately without retrying', async () => {
  let calls = 0;
  await assert.rejects(
    resumeVideoUpload(sample, async () => {
      calls++;
      throw new DOMException('Cancelled by user', 'AbortError');
    }, undefined, noDelay),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
  );
  assert.equal(calls, 1);
});

test('parses numeric and HTTP-date Retry-After headers clamped to 60s', async () => {
  const baseNow = Date.parse('2026-12-18T12:00:00.000Z');
  assert.equal(parseRetryAfterSeconds('12', baseNow), 12);
  assert.equal(parseRetryAfterSeconds('999', baseNow), 60);
  assert.equal(parseRetryAfterSeconds('Fri, 18 Dec 2026 12:00:25 GMT', baseNow), 25);
  assert.equal(parseRetryAfterSeconds('Fri, 18 Dec 2026 12:05:00 GMT', baseNow), 60);
  assert.equal(parseRetryAfterSeconds('Fri, 18 Dec 2026 11:59:00 GMT', baseNow), 0);

  const waits: number[] = [];
  let attempt = 0;
  const futureDate = new Date(Date.now() + 180_000).toUTCString();
  await resumeVideoUpload(
    sample,
    async () => {
      attempt++;
      if (attempt === 1) {
        return new Response(null, { status: 429, headers: { 'Retry-After': futureDate } });
      }
      return done();
    },
    undefined,
    async (ms) => {
      waits.push(ms);
    }
  );
  assert.equal(waits.length, 1);
  assert.equal(waits[0], 60000);
});

test('interruption probes the same session before resuming at the confirmed offset', async () => {
  const ranges: string[] = [];
  await resumeVideoUpload(sample, async range => {
    ranges.push(range);
    if (ranges.length === 1) throw new TypeError('offline');
    if (ranges.length === 2) return Response.json({ nextOffset: 120 });
    return done();
  }, undefined, noDelay);
  assert.deepEqual(ranges, ['bytes 0-999/1000', 'bytes */1000', 'bytes 120-999/1000']);
});

test('lost completion response recovers the original ID without resending data', async () => {
  const sizes: number[] = [];
  const id = await resumeVideoUpload(sample, async (_, body) => {
    sizes.push(body.size);
    return sizes.length === 1 ? new Response(null, { status: 503 }) : done();
  }, undefined, noDelay);
  assert.equal(id, 'test-video');
  assert.deepEqual(sizes, [1000, 0]);
});

test('stops on expired credentials, invalid acknowledgements or exhausted retries', async () => {
  await assert.rejects(resumeVideoUpload(sample, async () => new Response(null, { status: 401 })), /expired/);
  await assert.rejects(resumeVideoUpload(sample, async () => Response.json({ nextOffset: 1001 })), /Unconfirmed/);
  await assert.rejects(resumeVideoUpload(sample, async () => Response.json({ mode: 'sandbox' })), /Unconfirmed/);
  let calls = 0;
  await assert.rejects(resumeVideoUpload(sample, async () => {
    calls++;
    return new Response(null, { status: 503 });
  }, undefined, noDelay), /avoid duplicates/);
  assert.equal(calls, 5);
});
