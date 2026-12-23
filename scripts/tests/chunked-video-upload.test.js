import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { createAttachmentStore, MAX_ATTACHMENT_BYTES } from "../../src/ui/attachments.js";
import {
  buildUploadFingerprint,
  LARGE_UPLOAD_CONFIRM_BYTES,
  shouldConfirmLargeUpload,
  uploadFileWithChunks,
} from "../../src/ui/public/composer-attachments.js";

test("MAX_ATTACHMENT_BYTES allows >10 MB uploads and preserves video extensions", async (t) => {
  assert.ok(MAX_ATTACHMENT_BYTES >= 1024 * 1024 * 1024, "MAX_ATTACHMENT_BYTES should be >= 1 GiB");

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-att-big-"));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

  const store = createAttachmentStore({ homeDir: tmpRoot });
  const bigSize = 12 * 1024 * 1024;
  const bigBuf = Buffer.alloc(bigSize, 0x5a);
  const saved = await store.saveAttachmentStream({
    sessionId: "codex:big-video",
    name: "demo-clip.mp4",
    mimeType: "video/mp4",
    stream: Readable.from([bigBuf]),
    contentLength: bigSize,
  });

  assert.equal(saved.size, bigSize);
  assert.equal(saved.mimeType, "video/mp4");
  assert.ok(saved.name.endsWith(".mp4"));
  assert.equal(readFileSync(saved.path).length, bigSize);
});

test("AttachmentStore supports chunked upload, resume on reconnect, and clean merge", async (t) => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-att-chunk-"));
  const wsDir = mkdtempSync(path.join(os.tmpdir(), "lmcp-att-ws-"));
  t.after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  });

  const store = createAttachmentStore({ homeDir: tmpRoot });
  const totalSize = 5 * 1024 * 1024 + 12345;
  const chunkSize = 2 * 1024 * 1024;
  const payload = Buffer.alloc(totalSize);
  for (let i = 0; i < payload.length; i += 1024) {
    payload[i] = (i / 1024) & 0xff;
  }

  const fp = "screen-rec.mp4:5255225:1700000000:video/mp4";
  const init1 = await store.initChunkUpload({
    sessionId: "codex:chunk-1",
    workspaceDir: wsDir,
    name: "screen-rec.mp4",
    mimeType: "video/mp4",
    totalSize,
    chunkSize,
    fingerprint: fp,
  });
  assert.equal(init1.resumed, false);
  assert.equal(init1.totalChunks, 3);
  assert.deepEqual(init1.receivedChunks, []);

  // Upload chunk 0 and chunk 2, simulating network drop before chunk 1.
  await store.saveUploadChunk({
    uploadId: init1.uploadId,
    chunkIndex: 0,
    stream: Readable.from([payload.subarray(0, chunkSize)]),
    contentLength: chunkSize,
  });
  await store.saveUploadChunk({
    uploadId: init1.uploadId,
    chunkIndex: 2,
    stream: Readable.from([payload.subarray(2 * chunkSize)]),
    contentLength: totalSize - 2 * chunkSize,
  });

  // Re-init with same fingerprint should resume with chunks [0, 2].
  const init2 = await store.initChunkUpload({
    sessionId: "codex:chunk-1",
    workspaceDir: wsDir,
    name: "screen-rec.mp4",
    mimeType: "video/mp4",
    totalSize,
    chunkSize,
    fingerprint: fp,
  });
  assert.equal(init2.resumed, true);
  assert.equal(init2.uploadId, init1.uploadId);
  assert.deepEqual(init2.receivedChunks, [0, 2]);

  // Upload missing chunk 1.
  await store.saveUploadChunk({
    uploadId: init2.uploadId,
    chunkIndex: 1,
    stream: Readable.from([payload.subarray(chunkSize, 2 * chunkSize)]),
    contentLength: chunkSize,
  });

  const merged = await store.completeChunkUpload({
    uploadId: init2.uploadId,
    sessionId: "codex:chunk-1",
    workspaceDir: wsDir,
  });
  assert.equal(merged.size, totalSize);
  assert.equal(merged.mimeType, "video/mp4");
  assert.ok(merged.relativePath.startsWith(".local-mcp-uploads/"));
  assert.deepEqual(readFileSync(merged.path), payload);

  // Temp chunk directory should be cleaned up after completion.
  assert.equal(existsSync(path.join(store.rootDir, "_chunks", init2.uploadId)), false);
});

test("Client chunked uploader confirms >50 MB, resumes received chunks, and retries transient failures", async () => {
  assert.equal(LARGE_UPLOAD_CONFIRM_BYTES, 50 * 1024 * 1024);
  assert.equal(shouldConfirmLargeUpload({ size: 50 * 1024 * 1024 }), false);
  assert.equal(shouldConfirmLargeUpload({ size: 50 * 1024 * 1024 + 1 }), true);

  const bytes = new Uint8Array(1200);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i & 0xff;
  const fakeFile = new File([bytes], "clip.mp4", { type: "video/mp4", lastModified: 123456 });
  assert.ok(buildUploadFingerprint(fakeFile).includes("clip.mp4:1200:123456:video/mp4"));

  const uploadedIndices = [];
  let chunk1Attempts = 0;
  const progressEvents = [];

  const mockFetch = async (url, opts = {}) => {
    if (url.endsWith("/api/ui/attachments/upload/init")) {
      return new Response(
        JSON.stringify({
          ok: true,
          uploadId: "up_abcdef1234567890",
          chunkSize: 500,
          totalChunks: 3,
          totalSize: 1200,
          receivedChunks: [0],
          resumed: true,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.includes("/api/ui/attachments/upload/chunk")) {
      const parsed = new URL(url, "http://localhost");
      const idx = Number(parsed.searchParams.get("chunkIndex"));
      if (idx === 1 && chunk1Attempts === 0) {
        chunk1Attempts += 1;
        return new Response(JSON.stringify({ ok: false, error: "transient" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      uploadedIndices.push(idx);
      return new Response(JSON.stringify({ ok: true, chunkIndex: idx }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/api/ui/attachments/upload/complete")) {
      return new Response(
        JSON.stringify({
          ok: true,
          attachment: {
            id: "att_0011223344556677",
            name: "clip.mp4",
            mimeType: "video/mp4",
            size: 1200,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("not found", { status: 404 });
  };

  const att = await uploadFileWithChunks({
    file: fakeFile,
    sessionId: "codex:1",
    weakNet: true,
    fetchFn: mockFetch,
    chunkSizeOverride: 500,
    onProgress: (p) => progressEvents.push(p.percent),
  });

  assert.equal(att.id, "att_0011223344556677");
  // Chunk 0 was resumed, so only chunks 1 and 2 should be uploaded.
  assert.deepEqual(uploadedIndices, [1, 2]);
  assert.equal(chunk1Attempts, 1);
  assert.equal(progressEvents[progressEvents.length - 1], 100);
});

test("Chunk failure preserves the first error and never requests a partial merge", async () => {
  const file = new File(["clip"], "clip.mp4", { type: "video/mp4" });
  const calls = [];
  await assert.rejects(uploadFileWithChunks({
    file,
    fetchFn: async (url, options) => {
      const { pathname, searchParams } = new URL(url, "http://localhost");
      calls.push(pathname.split("/").pop());
      if (pathname.endsWith("/init")) return Response.json({ ok: true, uploadId: "up_test" });
      assert.equal(searchParams.get("uploadId"), "up_test");
      assert.equal(searchParams.get("chunkIndex"), "0");
      assert.deepEqual(Object.keys(options.headers), ["Content-Type"]);
      return Response.json({ error: "Upload denied" }, { status: 403 });
    },
  }), { message: "Upload denied", statusCode: 403 });
  assert.deepEqual(calls, ["init", "chunk"]);
});

test("completeChunkUpload is idempotent across retries and concurrent calls", async (t) => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "lmcp-att-idem-"));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
  const store = createAttachmentStore({ homeDir: tmpRoot });
  const payload = Buffer.from("0123456789abcdef".repeat(16));
  const init = await store.initChunkUpload({
    sessionId: "codex:idem",
    name: "clip.mp4",
    mimeType: "video/mp4",
    totalSize: payload.length,
    chunkSize: 128,
    fingerprint: "clip.mp4:idem",
  });
  await store.saveUploadChunk({
    uploadId: init.uploadId,
    chunkIndex: 0,
    stream: Readable.from([payload.subarray(0, 128)]),
    contentLength: 128,
  });
  await store.saveUploadChunk({
    uploadId: init.uploadId,
    chunkIndex: 1,
    stream: Readable.from([payload.subarray(128)]),
    contentLength: payload.length - 128,
  });
  const [first, second] = await Promise.all([
    store.completeChunkUpload({ uploadId: init.uploadId, sessionId: "codex:idem" }),
    store.completeChunkUpload({ uploadId: init.uploadId, sessionId: "codex:idem" }),
  ]);
  const third = await store.completeChunkUpload({ uploadId: init.uploadId, sessionId: "codex:idem" });
  assert.equal(first.id, second.id);
  assert.equal(first.id, third.id);
  assert.equal(existsSync(path.join(store.rootDir, "_chunks", init.uploadId)), false);
});

test("uploadFileWithChunks retries transient init and complete failures with raw fingerprint", async () => {
  const bytes = new Uint8Array(600);
  const fakeFile = new File([bytes], "clip.mp4", { type: "video/mp4", lastModified: 42 });
  let initCalls = 0;
  let completeCalls = 0;
  const seenFingerprints = [];
  const statuses = [];
  const att = await uploadFileWithChunks({
    file: fakeFile,
    fingerprintOverride: "raw-clip.mp4:1024:100:video/mp4:c",
    chunkSizeOverride: 600,
    onStatus: (st) => statuses.push(st),
    fetchFn: async (url, opts) => {
      const { pathname } = new URL(url, "http://localhost");
      if (pathname.endsWith("/init")) {
        seenFingerprints.push(JSON.parse(opts.body).fingerprint);
        initCalls += 1;
        if (initCalls === 1) return Response.json({ error: "busy" }, { status: 503 });
        return Response.json({ ok: true, uploadId: "up_retry1234567890", chunkSize: 600, totalChunks: 1, totalSize: 600, receivedChunks: [] });
      }
      if (pathname.endsWith("/chunk")) {
        return Response.json({ ok: true, chunkIndex: 0 });
      }
      if (pathname.endsWith("/complete")) {
        completeCalls += 1;
        if (completeCalls === 1) return Response.json({ error: "jitter" }, { status: 502 });
        return Response.json({ ok: true, attachment: { id: "att_done", name: "clip.mp4", size: 600 } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  assert.equal(att.id, "att_done");
  assert.equal(initCalls, 2);
  assert.equal(completeCalls, 2);
  assert.ok(seenFingerprints.every((fp) => fp === "raw-clip.mp4:1024:100:video/mp4:c"));
  assert.ok(statuses.some((s) => s.state === "retrying" && s.percent === 99));
});
