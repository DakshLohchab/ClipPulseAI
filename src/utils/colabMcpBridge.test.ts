import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildColabNotebookJson,
  buildColabWorkerPythonScript,
  isColabWorkerOnline,
  isValidColabIdentifier,
  MCP_PROTOCOL_VERSION,
  MCP_TOOL_DEFINITIONS,
  sanitizeColabJobSpec,
  validateJsonRpcRequest,
} from './colabMcpBridge.ts';

test('MCP tool definitions include expected Colab GPU tools with schemas', () => {
  const names = MCP_TOOL_DEFINITIONS.map((t) => t.name);
  assert.ok(names.includes('colab_get_gpu_status'));
  assert.ok(names.includes('colab_list_jobs'));
  assert.ok(names.includes('colab_enqueue_render'));
  assert.ok(names.includes('colab_claim_next_job'));
  assert.ok(names.includes('colab_report_progress'));
  assert.ok(names.includes('colab_get_job_result'));
  assert.equal(MCP_PROTOCOL_VERSION, '2025-03-26');
});

test('validateJsonRpcRequest enforces JSON-RPC 2.0 contract', () => {
  const bad = validateJsonRpcRequest({ id: 1, method: 'tools/list' });
  assert.equal(bad.ok, false);

  const ok = validateJsonRpcRequest({
    jsonrpc: '2.0',
    id: 42,
    method: 'tools/call',
    params: { name: 'colab_get_gpu_status' },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.req.method, 'tools/call');
    assert.equal(ok.req.id, 42);
  }
});

test('sanitizeColabJobSpec clamps focal coordinates, durations, and safe filenames', () => {
  const spec = sanitizeColabJobSpec({
    clipId: 'clip_bollywood_01',
    clipTitle: 'Funny Scene!! #Shorts / Part 1',
    startTime: 120,
    endTime: 152,
    cropFocalX: 250,
    cropFocalY: -10,
    cropZoom: 4,
    driveSourceFileId: '1AbCDefGhIjKlMnOpQrStUvWxYz_90',
    captions: [
      { start: 0.5, end: 2.5, text: 'Wait until he replies!', highlightWord: 'replies' },
    ],
  });

  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
  assert.equal(spec.durationSec, 32);
  assert.equal(spec.cropFocalX, 95);
  assert.equal(spec.cropFocalY, 10);
  assert.equal(spec.cropZoom, 1.5);
  assert.equal(spec.driveSourceFileId, '1AbCDefGhIjKlMnOpQrStUvWxYz_90');
  assert.equal(spec.captions.length, 1);
  assert.match(spec.outputFileName, /^ClipPulse_.*_9x16_GPU\.mp4$/);
});

test('isColabWorkerOnline respects heartbeat TTL', () => {
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  assert.equal(isColabWorkerOnline('2026-12-17T11:59:45.000Z', now), true);
  assert.equal(isColabWorkerOnline('2026-12-17T11:58:00.000Z', now), false);
  assert.equal(isColabWorkerOnline(null, now), false);
});

test('isValidColabIdentifier rejects traversal or unsafe IDs', () => {
  assert.equal(isValidColabIdentifier('colab_job_123456'), true);
  assert.equal(isValidColabIdentifier('../etc/passwd'), false);
  assert.equal(isValidColabIdentifier('short'), false);
});

test('buildColabNotebookJson emits valid Jupyter nbformat 4 notebook bound to bridge', () => {
  const script = buildColabWorkerPythonScript({
    bridgeUrl: 'https://example.run.app/',
    pairingToken: 'tok_abc_1234567890',
    sessionId: 'sess_xyz_123456',
  });
  assert.ok(script.includes("BRIDGE_URL = 'https://example.run.app'"));
  assert.ok(script.includes('h264_nvenc'));
  assert.ok(script.includes('google.colab'));
  assert.ok(script.includes('divmod(total_ms, 1000)'));
  assert.ok(script.includes('get_valid_drive_token'));
  assert.equal(script.includes('min(iw\\,trunc'), false);

  const nbRaw = buildColabNotebookJson({
    bridgeUrl: 'https://example.run.app',
    pairingToken: 'tok_abc_1234567890',
    sessionId: 'sess_xyz_123456',
    userEmail: 'creator@example.com',
  });
  const nb = JSON.parse(nbRaw) as {
    nbformat: number;
    metadata: { accelerator?: string; colab?: { gpuType?: string } };
    cells: Array<{ cell_type: string; source: string[] }>;
  };
  assert.equal(nb.nbformat, 4);
  assert.equal(nb.metadata.accelerator, 'GPU');
  assert.equal(nb.metadata.colab?.gpuType, 'T4');
  assert.equal(nb.cells.length, 3);
  assert.equal(nb.cells[2].cell_type, 'code');
  assert.ok(nb.cells[2].source.join('').includes('tok_abc_1234567890'));
});
