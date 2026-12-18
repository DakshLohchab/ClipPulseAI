import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRenderProgressEvent,
  createInitialRenderSnapshot,
  estimateRemainingSeconds,
  formatEtaSeconds,
  getWorkflowPipelineSteps,
  isSourceMissingErrorMessage,
  mapPhaseToOverallPercent,
} from './renderProgress';

test('mapPhaseToOverallPercent produces monotonic workflow ranges across steps', () => {
  const prep = mapPhaseToOverallPercent('export-mp4', 'preparing', 50);
  const renderMid = mapPhaseToOverallPercent('export-mp4', 'rendering', 50);
  const encEnd = mapPhaseToOverallPercent('export-mp4', 'encoding', 100);

  assert.equal(prep < renderMid, true);
  assert.equal(renderMid < encEnd, true);
  assert.equal(encEnd, 100);

  const ytUploadMid = mapPhaseToOverallPercent('youtube-publish', 'uploading', 50);
  assert.equal(ytUploadMid > 80 && ytUploadMid < 100, true);
  assert.equal(getWorkflowPipelineSteps('export-mp4').length, 3);
  assert.equal(getWorkflowPipelineSteps('youtube-publish').length, 4);

  const autoSteps = getWorkflowPipelineSteps('auto-drive-youtube');
  assert.equal(autoSteps.length, 5);
  assert.equal(autoSteps[3].phase, 'saving-drive');
  assert.equal(autoSteps[4].phase, 'uploading');

  const drivePct = mapPhaseToOverallPercent('auto-drive-youtube', 'saving-drive', 50);
  const ytPct = mapPhaseToOverallPercent('auto-drive-youtube', 'uploading', 50);
  assert.equal(drivePct > 62 && drivePct < 80, true);
  assert.equal(ytPct > 80 && ytPct < 100, true);
  assert.equal(isSourceMissingErrorMessage('Attach the full original video from your device or Drive.'), true);
  assert.equal(isSourceMissingErrorMessage('Network timeout'), false);
});

test('estimateRemainingSeconds and formatEtaSeconds calculate clean countdown estimates', () => {
  const startedAtMs = 1000;
  // Mid-capture with known clip duration remaining (20s clip at 10s -> 10s + overhead)
  const renderEta = estimateRemainingSeconds({
    startedAtMs,
    nowMs: 11000,
    overallPercent: 45,
    phase: 'rendering',
    workflow: 'export-mp4',
    clipCurrentSec: 10,
    clipDurationSec: 20,
  });
  assert.equal(typeof renderEta, 'number');
  assert.equal((renderEta ?? 0) >= 12 && (renderEta ?? 0) <= 16, true);

  // Percentage-rate fallback during uploading
  const uploadEta = estimateRemainingSeconds({
    startedAtMs,
    nowMs: 21000,
    overallPercent: 80,
    phase: 'uploading',
    workflow: 'youtube-publish',
  });
  assert.equal(uploadEta, 5);

  assert.equal(formatEtaSeconds(null), 'Calculating time remaining...');
  assert.equal(formatEtaSeconds(0), 'Done');
  assert.equal(formatEtaSeconds(14), '~14s remaining');
  assert.equal(formatEtaSeconds(75), '~1m 15s remaining');
});

test('applyRenderProgressEvent keeps overall progress monotonic and updates elapsed + ETA across Drive->YouTube', () => {
  const init = createInitialRenderSnapshot('auto-drive-youtube', 'Viral Hook #Shorts', 1000);
  const step1 = applyRenderProgressEvent(
    init,
    {
      phase: 'rendering',
      phasePercent: 50,
      stageLabel: 'Rendering 9:16 frames...',
      clipCurrentSec: 15,
      clipDurationSec: 30,
    },
    16000
  );
  assert.equal(step1.elapsedSeconds, 15);
  assert.equal(step1.overallPercent > init.overallPercent, true);
  assert.equal(step1.etaSeconds !== null, true);

  // Even if encoding reports 0% within its own phase, overallPercent must not move backward
  const step2 = applyRenderProgressEvent(
    step1,
    {
      phase: 'encoding',
      phasePercent: 0,
      stageLabel: 'Encoding H.264 MP4...',
    },
    32000
  );
  assert.equal(step2.overallPercent >= step1.overallPercent, true);

  const step3 = applyRenderProgressEvent(
    step2,
    {
      phase: 'saving-drive',
      phasePercent: 60,
      stageLabel: 'Saving MP4 to Google Drive (60%)...',
      bytesUploaded: 600000,
      bytesTotal: 1000000,
    },
    35000
  );
  assert.equal(step3.overallPercent > step2.overallPercent, true);

  const step4 = applyRenderProgressEvent(
    step3,
    {
      phase: 'uploading',
      phasePercent: 50,
      stageLabel: 'Uploading Drive MP4 to YouTube (50%)...',
      bytesUploaded: 500000,
      bytesTotal: 1000000,
    },
    38000
  );
  assert.equal(step4.overallPercent > step3.overallPercent, true);

  // resetMonotonic allows progress reset when switching from Colab back to browser renderer
  const fallbackReset = applyRenderProgressEvent(
    step4,
    {
      phase: 'preparing',
      phasePercent: 10,
      stageLabel: 'Switching to browser renderer…',
      resetMonotonic: true,
    },
    39000
  );
  assert.equal(fallbackReset.overallPercent < step4.overallPercent, true);

  // NaN phasePercent falls back to previous phasePercent rather than producing NaN
  const nanSafe = applyRenderProgressEvent(
    fallbackReset,
    {
      phase: 'rendering',
      phasePercent: Number.NaN,
      stageLabel: 'Rendering frames...',
    },
    40000
  );
  assert.equal(Number.isFinite(nanSafe.phasePercent), true);
  assert.equal(nanSafe.bytesUploaded, undefined);
  assert.equal(nanSafe.bytesTotal, undefined);

  const directSteps = getWorkflowPipelineSteps('drive-to-youtube-direct');
  assert.deepEqual(
    directSteps.map((s) => s.phase),
    ['preparing', 'uploading']
  );
  assert.equal(mapPhaseToOverallPercent('drive-to-youtube-direct', 'preparing', 100), 15);
  assert.equal(mapPhaseToOverallPercent('drive-to-youtube-direct', 'uploading', 50), 58);
});
