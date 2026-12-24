import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { okResult } from "../core/protocol.js";

export const CROSS_DEVICE_CHUNK_BYTES = 512 * 1024;
export const MAX_CROSS_DEVICE_TRANSFER_BYTES = 100 * 1024 * 1024;
const DEFAULT_CHUNK_TIMEOUT_MS = 60_000;

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function sha256FileStream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function pathExists(candidate) {
  try {
    await stat(candidate);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

function makeBridgeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export function validatePhoneRelativePath(raw) {
  if (typeof raw !== "string") {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path must be a non-empty relative string.");
  }
  if (raw.includes("\0")) {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path contains NUL byte.");
  }
  if (raw.includes("\\")) {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path must use forward slashes.");
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "/") {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path must point to a file inside the root.");
  }
  if (trimmed.startsWith("/")) {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path must be relative to the selected root.");
  }
  if (trimmed.length >= 2 && /^[a-zA-Z]:/.test(trimmed)) {
    throw makeBridgeError("INVALID_PHONE_PATH", "Absolute drive paths are not allowed for phone_files.");
  }
  const parts = trimmed.split("/");
  const safe = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      throw makeBridgeError("INVALID_PHONE_PATH", "Parent directory traversal '..' is not allowed for phone_files.");
    }
    safe.push(part);
  }
  if (safe.length === 0) {
    throw makeBridgeError("INVALID_PHONE_PATH", "Phone path must point to a file inside the root.");
  }
  return safe.join("/");
}

export function extractPhoneToolPayload(result) {
  let data = null;
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    data = result.structuredContent;
  } else if (Array.isArray(result?.content)) {
    const textItem = result.content.find((item) => item?.type === "text" && typeof item.text === "string");
    if (textItem) {
      try {
        const parsed = JSON.parse(textItem.text);
        if (parsed && typeof parsed === "object") data = parsed;
      } catch {
        data = { error: textItem.text };
      }
    }
  }
  const hasErrorFlag = Boolean(result?.isError || data?.ok === false || data?.error_code);
  const errorCode = String(data?.error_code || data?.code || (hasErrorFlag ? "REMOTE_TOOL_ERROR" : "")).trim();
  const error = String(data?.error || data?.message || (hasErrorFlag ? `Remote phone_files call failed (${errorCode}).` : "")).trim();
  return {
    ok: !hasErrorFlag && Boolean(data),
    data: data || {},
    errorCode,
    error,
  };
}

function normalizeExpectedSha(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

function assertExpectedShaMatch(actual, expected, label) {
  const exp = normalizeExpectedSha(expected);
  if (!exp) return;
  if (actual.toLowerCase() !== exp) {
    throw makeBridgeError("SHA256_MISMATCH", `${label} SHA-256 mismatch: expected ${exp}, got ${actual}.`);
  }
}

async function writeChunkVerified({
  forwardPhoneTool,
  targetPeer,
  phoneLocation,
  destRelPath,
  chunkBuf,
  append,
  overwrite,
  caller,
  correlationId,
  timeoutMs = DEFAULT_CHUNK_TIMEOUT_MS,
}) {
  const chunkSha = sha256Buffer(chunkBuf);
  const rawRes = await forwardPhoneTool(targetPeer, {
    name: "phone_files",
    arguments: {
      action: "write",
      location: phoneLocation,
      path: destRelPath,
      encoding: "base64",
      content: chunkBuf.toString("base64"),
      append,
      overwrite,
    },
    caller,
    correlationId,
    timeoutMs,
  });
  const parsed = extractPhoneToolPayload(rawRes);
  if (!parsed.ok) {
    throw makeBridgeError(parsed.errorCode || "REMOTE_WRITE_FAILED", parsed.error || "Remote phone_files write failed.");
  }
  if (typeof parsed.data.bytes_written === "number" && parsed.data.bytes_written !== chunkBuf.length) {
    throw makeBridgeError(
      "BYTE_COUNT_MISMATCH",
      `Remote write byte count mismatch: sent ${chunkBuf.length}, wrote ${parsed.data.bytes_written}.`
    );
  }
  if (typeof parsed.data.chunk_sha256 === "string" && parsed.data.chunk_sha256.trim()) {
    assertExpectedShaMatch(parsed.data.chunk_sha256.trim(), chunkSha, "Chunk");
  }
  return parsed.data;
}

async function statPhoneFileVerified({
  forwardPhoneTool,
  sourcePeer,
  phoneLocation,
  srcRelPath,
  caller,
  correlationId,
  expectedFileSha256,
}) {
  const rawRes = await forwardPhoneTool(sourcePeer, {
    name: "phone_files",
    arguments: {
      action: "stat",
      location: phoneLocation,
      path: srcRelPath,
    },
    caller,
    correlationId,
    timeoutMs: 30_000,
  });
  const parsed = extractPhoneToolPayload(rawRes);
  if (!parsed.ok) {
    throw makeBridgeError(parsed.errorCode || "REMOTE_STAT_FAILED", parsed.error || "Remote phone_files stat failed.");
  }
  const st = parsed.data;
  if (!st.exists) {
    throw makeBridgeError("SOURCE_NOT_FOUND", `Source file not found on phone (${phoneLocation}:${srcRelPath}).`);
  }
  if (st.is_dir || st.is_file === false) {
    throw makeBridgeError("SOURCE_NOT_A_FILE", `Source path on phone is not a regular file (${phoneLocation}:${srcRelPath}).`);
  }
  const expectedSize = typeof st.size === "number" && Number.isFinite(st.size) ? st.size : null;
  if (expectedSize !== null && expectedSize > MAX_CROSS_DEVICE_TRANSFER_BYTES) {
    throw makeBridgeError(
      "FILE_TOO_LARGE",
      `Source file (${expectedSize} bytes) exceeds cross-device transfer limit (${MAX_CROSS_DEVICE_TRANSFER_BYTES} bytes).`
    );
  }
  const remoteSha = typeof st.sha256 === "string" ? st.sha256.trim().toLowerCase() : "";
  if (remoteSha && expectedFileSha256) {
    assertExpectedShaMatch(remoteSha, expectedFileSha256, "Source file");
  }
  return { expectedSize, remoteSha };
}

async function readPhoneChunkVerified({
  forwardPhoneTool,
  sourcePeer,
  phoneLocation,
  srcRelPath,
  offset,
  chunkBytes,
  caller,
  correlationId,
}) {
  const rawRes = await forwardPhoneTool(sourcePeer, {
    name: "phone_files",
    arguments: {
      action: "read",
      location: phoneLocation,
      path: srcRelPath,
      offset,
      max_bytes: chunkBytes,
      encoding: "base64",
    },
    caller,
    correlationId,
    timeoutMs: DEFAULT_CHUNK_TIMEOUT_MS,
  });
  const parsed = extractPhoneToolPayload(rawRes);
  if (!parsed.ok) {
    throw makeBridgeError(parsed.errorCode || "REMOTE_READ_FAILED", parsed.error || "Remote phone_files read failed.");
  }
  const encoding = String(parsed.data.encoding || "base64").trim().toLowerCase();
  const rawContent = typeof parsed.data.content === "string" ? parsed.data.content : "";
  const buf = encoding === "base64"
    ? Buffer.from(rawContent.replace(/\s+/g, ""), "base64")
    : Buffer.from(rawContent, "utf8");
  const truncated = Boolean(parsed.data.truncated);
  const nextOffset = typeof parsed.data.next_offset === "number" ? parsed.data.next_offset : offset + buf.length;
  return { buf, truncated, nextOffset };
}

async function atomicReplaceFile(tmpPath, destPath, allowOverwrite) {
  try {
    await rename(tmpPath, destPath);
  } catch (err) {
    if (allowOverwrite && (err?.code === "EEXIST" || err?.code === "EPERM" || err?.code === "EACCES")) {
      await rm(destPath, { force: true });
      await rename(tmpPath, destPath);
      return;
    }
    throw err;
  }
}

export async function executeCrossDevicePhoneTransfer({
  route,
  authContext,
  config,
  auth,
  audit,
  forwardPhoneTool,
  selfDevice,
  normalizePeerPermission,
  buildPeerOfflineResult,
  buildStructuredErrorResult,
  assertNotProtectedRootOrHome,
  chunkBytes = CROSS_DEVICE_CHUNK_BYTES,
}) {
  const started = Date.now();
  const args = route?.cleanArgs || {};
  const source = route?.source;
  const target = route?.target;
  const phoneLocation = route?.phoneLocation || "storage";
  const overwrite = Boolean(args.overwrite);
  const expectedFileSha = normalizeExpectedSha(args.expectedFileSha256);
  const effectiveChunkBytes = Math.min(
    Math.max(Number(chunkBytes) || CROSS_DEVICE_CHUNK_BYTES, 1),
    CROSS_DEVICE_CHUNK_BYTES
  );
  const caller = authContext?.caller || null;
  const correlationId = typeof authContext?.correlationId === "string" ? authContext.correlationId : "";

  const srcDeviceId = source?.kind === "local" ? selfDevice?.deviceId || "local" : source?.peer?.deviceId || "";
  const dstDeviceId = target?.kind === "local" ? selfDevice?.deviceId || "local" : target?.peer?.deviceId || "";
  let bridge = "unknown";
  let bytesTransferred = 0;

  async function recordAudit(ok, errorCode = "") {
    await audit?.record?.({
      tool: "peer_file_transfer",
      bridge,
      sourceDevice: srcDeviceId,
      targetDevice: dstDeviceId,
      phoneLocation,
      bytesTransferred,
      ok,
      ...(errorCode ? { errorCode } : {}),
      authKind: authContext?.kind || "unknown",
      durationMs: Date.now() - started,
      ...(correlationId ? { correlationId } : {}),
    });
  }

  try {
    // 1. Desktop -> Phone
    if (source?.kind === "local" && target?.kind === "remote") {
      bridge = "desktop_to_phone";
      auth.requireReadAuth(authContext);
      auth.requireControlAuth(args.control_pin, authContext);

      const targetPeer = target.peer;
      if (!targetPeer.online) {
        const offlineStatus = targetPeer.status === "reconnecting" ? "reconnecting" : "offline";
        await recordAudit(false, offlineStatus === "reconnecting" ? "PEER_RECONNECTING" : "PEER_OFFLINE");
        return buildPeerOfflineResult({ peer: targetPeer, status: offlineStatus, actionLabel: "copy file to phone" });
      }
      if (normalizePeerPermission(targetPeer) === "readonly") {
        await recordAudit(false, "PEER_PERMISSION_DENIED");
        return buildStructuredErrorResult(
          "PEER_PERMISSION_DENIED",
          `Target phone '${targetPeer.alias || targetPeer.deviceId}' is restricted to 'readonly' permissions.`,
          { permission: "readonly", deviceId: targetPeer.deviceId }
        );
      }

      const destRelPath = validatePhoneRelativePath(args.destination);
      const srcPath = await config.resolveAllowedPath(args.path, { mustExist: true, accessMode: "read" });
      const srcInfo = await stat(srcPath);
      if (!srcInfo.isFile()) {
        throw makeBridgeError("SOURCE_NOT_A_FILE", `Source "${srcPath}" is not a regular file.`);
      }
      if (srcInfo.size > MAX_CROSS_DEVICE_TRANSFER_BYTES) {
        throw makeBridgeError(
          "FILE_TOO_LARGE",
          `Source file (${srcInfo.size} bytes) exceeds cross-device transfer limit (${MAX_CROSS_DEVICE_TRANSFER_BYTES} bytes).`
        );
      }
      if (expectedFileSha) {
        const preSha = await sha256FileStream(srcPath);
        assertExpectedShaMatch(preSha, expectedFileSha, "Source file");
      }

      const rollingHash = createHash("sha256");
      let offset = 0;
      let chunks = 0;
      let lastWriteData = null;
      const handle = await open(srcPath, "r");
      try {
        if (srcInfo.size === 0) {
          const empty = Buffer.alloc(0);
          rollingHash.update(empty);
          lastWriteData = await writeChunkVerified({
            forwardPhoneTool,
            targetPeer,
            phoneLocation,
            destRelPath,
            chunkBuf: empty,
            append: false,
            overwrite,
            caller,
            correlationId,
          });
          chunks = 1;
        } else {
          while (offset < srcInfo.size) {
            const toRead = Math.min(effectiveChunkBytes, srcInfo.size - offset);
            const buf = Buffer.alloc(toRead);
            const { bytesRead } = await handle.read(buf, 0, toRead, offset);
            if (bytesRead <= 0) break;
            const slice = bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
            rollingHash.update(slice);
            lastWriteData = await writeChunkVerified({
              forwardPhoneTool,
              targetPeer,
              phoneLocation,
              destRelPath,
              chunkBuf: slice,
              append: offset > 0,
              overwrite,
              caller,
              correlationId,
            });
            offset += slice.length;
            bytesTransferred = offset;
            chunks += 1;
          }
        }
      } finally {
        await handle.close();
      }

      const finalSha = rollingHash.digest("hex");
      if (bytesTransferred !== srcInfo.size) {
        throw makeBridgeError(
          "BYTE_COUNT_MISMATCH",
          `Source file changed during transfer: expected ${srcInfo.size} bytes, sent ${bytesTransferred}.`
        );
      }
      if (typeof lastWriteData?.size === "number" && lastWriteData.size !== srcInfo.size) {
        throw makeBridgeError(
          "BYTE_COUNT_MISMATCH",
          `Remote file size mismatch: expected ${srcInfo.size}, got ${lastWriteData.size}.`
        );
      }
      let sha256Verified = false;
      if (typeof lastWriteData?.sha256 === "string" && lastWriteData.sha256.trim()) {
        assertExpectedShaMatch(lastWriteData.sha256.trim(), finalSha, "Remote file");
        sha256Verified = true;
      }

      await recordAudit(true);
      const payload = {
        ok: true,
        action: "copy",
        bridge,
        sourceDevice: srcDeviceId,
        targetDevice: dstDeviceId,
        phoneLocation,
        source: srcPath,
        destination: destRelPath,
        size: srcInfo.size,
        bytesTransferred,
        chunks,
        chunkSize: effectiveChunkBytes,
        sha256: finalSha,
        sha256Verified,
      };
      return okResult(JSON.stringify(payload, null, 2), payload);
    }

    // 2. Phone -> Desktop
    if (source?.kind === "remote" && target?.kind === "local") {
      bridge = "phone_to_desktop";
      auth.requireCapability("ALLOW_WRITES", config.state.allowWrites, args.control_pin, authContext);

      const sourcePeer = source.peer;
      if (!sourcePeer.online) {
        const offlineStatus = sourcePeer.status === "reconnecting" ? "reconnecting" : "offline";
        await recordAudit(false, offlineStatus === "reconnecting" ? "PEER_RECONNECTING" : "PEER_OFFLINE");
        return buildPeerOfflineResult({ peer: sourcePeer, status: offlineStatus, actionLabel: "copy file from phone" });
      }

      const srcRelPath = validatePhoneRelativePath(args.path);
      const destPath = await config.resolveAllowedPath(args.destination, { mustExist: false });
      const destExists = await pathExists(destPath);
      if (destExists && !overwrite) {
        throw makeBridgeError("DESTINATION_EXISTS", `Destination "${destPath}" already exists. Set overwrite: true to replace it.`);
      }
      if (destExists && overwrite) {
        await assertNotProtectedRootOrHome(destPath, config, "copy overwrite destination");
      }

      const { expectedSize, remoteSha } = await statPhoneFileVerified({
        forwardPhoneTool,
        sourcePeer,
        phoneLocation,
        srcRelPath,
        caller,
        correlationId,
        expectedFileSha256: expectedFileSha,
      });

      const destDir = path.dirname(destPath);
      await mkdir(destDir, { recursive: true });
      const tmpPath = path.join(destDir, `.${path.basename(destPath)}.${randomBytes(6).toString("hex")}.lmcp.tmp`);
      const rollingHash = createHash("sha256");
      let offset = 0;
      let chunks = 0;
      let tmpHandle = null;

      try {
        tmpHandle = await open(tmpPath, "wx");
        while (true) {
          const { buf, truncated, nextOffset } = await readPhoneChunkVerified({
            forwardPhoneTool,
            sourcePeer,
            phoneLocation,
            srcRelPath,
            offset,
            chunkBytes: effectiveChunkBytes,
            caller,
            correlationId,
          });
          if (buf.length === 0 && truncated) {
            throw makeBridgeError("REMOTE_READ_STALLED", "Remote phone_files read returned 0 bytes while truncated=true.");
          }
          if (bytesTransferred + buf.length > MAX_CROSS_DEVICE_TRANSFER_BYTES) {
            throw makeBridgeError(
              "FILE_TOO_LARGE",
              `Downloaded file exceeds cross-device transfer limit (${MAX_CROSS_DEVICE_TRANSFER_BYTES} bytes).`
            );
          }
          if (buf.length > 0) {
            await tmpHandle.write(buf);
            rollingHash.update(buf);
            bytesTransferred += buf.length;
          }
          chunks += 1;
          offset = nextOffset > offset ? nextOffset : offset + buf.length;
          if (!truncated || (expectedSize !== null && bytesTransferred >= expectedSize)) {
            break;
          }
        }
        await tmpHandle.close();
        tmpHandle = null;

        const finalSha = rollingHash.digest("hex");
        if (expectedSize !== null && bytesTransferred !== expectedSize) {
          throw makeBridgeError(
            "BYTE_COUNT_MISMATCH",
            `Downloaded byte count mismatch: expected ${expectedSize}, got ${bytesTransferred}.`
          );
        }
        let sha256Verified = false;
        if (remoteSha) {
          assertExpectedShaMatch(finalSha, remoteSha, "Downloaded file");
          sha256Verified = true;
        }
        if (expectedFileSha) {
          assertExpectedShaMatch(finalSha, expectedFileSha, "Downloaded file");
          sha256Verified = true;
        }

        await atomicReplaceFile(tmpPath, destPath, overwrite);
        await recordAudit(true);
        const payload = {
          ok: true,
          action: "copy",
          bridge,
          sourceDevice: srcDeviceId,
          targetDevice: dstDeviceId,
          phoneLocation,
          source: srcRelPath,
          destination: destPath,
          size: bytesTransferred,
          bytesTransferred,
          chunks,
          chunkSize: effectiveChunkBytes,
          sha256: finalSha,
          sha256Verified,
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      } catch (err) {
        if (tmpHandle) {
          await tmpHandle.close().catch(() => {});
        }
        await rm(tmpPath, { force: true }).catch(() => {});
        throw err;
      }
    }

    // 3. Phone -> Phone
    if (source?.kind === "remote" && target?.kind === "remote") {
      bridge = "phone_to_phone";
      auth.requireControlAuth(args.control_pin, authContext);

      const sourcePeer = source.peer;
      const targetPeer = target.peer;
      if (!sourcePeer.online) {
        const offlineStatus = sourcePeer.status === "reconnecting" ? "reconnecting" : "offline";
        await recordAudit(false, offlineStatus === "reconnecting" ? "PEER_RECONNECTING" : "PEER_OFFLINE");
        return buildPeerOfflineResult({ peer: sourcePeer, status: offlineStatus, actionLabel: "copy file from phone" });
      }
      if (!targetPeer.online) {
        const offlineStatus = targetPeer.status === "reconnecting" ? "reconnecting" : "offline";
        await recordAudit(false, offlineStatus === "reconnecting" ? "PEER_RECONNECTING" : "PEER_OFFLINE");
        return buildPeerOfflineResult({ peer: targetPeer, status: offlineStatus, actionLabel: "copy file to phone" });
      }
      if (normalizePeerPermission(targetPeer) === "readonly") {
        await recordAudit(false, "PEER_PERMISSION_DENIED");
        return buildStructuredErrorResult(
          "PEER_PERMISSION_DENIED",
          `Target phone '${targetPeer.alias || targetPeer.deviceId}' is restricted to 'readonly' permissions.`,
          { permission: "readonly", deviceId: targetPeer.deviceId }
        );
      }

      const srcRelPath = validatePhoneRelativePath(args.path);
      const dstRelPath = validatePhoneRelativePath(args.destination);

      if (sourcePeer.deviceId === targetPeer.deviceId) {
        if (srcRelPath === dstRelPath) {
          throw makeBridgeError("SAME_PATH", `Refusing to copy phone file onto itself: "${srcRelPath}".`);
        }
        const rawCopy = await forwardPhoneTool(sourcePeer, {
          name: "phone_files",
          arguments: {
            action: "copy",
            location: phoneLocation,
            path: srcRelPath,
            destination: dstRelPath,
            overwrite,
          },
          caller,
          correlationId,
          timeoutMs: DEFAULT_CHUNK_TIMEOUT_MS,
        });
        const parsed = extractPhoneToolPayload(rawCopy);
        if (!parsed.ok) {
          throw makeBridgeError(parsed.errorCode || "REMOTE_COPY_FAILED", parsed.error || "Remote phone_files copy failed.");
        }
        bytesTransferred = typeof parsed.data.bytes_copied === "number"
          ? parsed.data.bytes_copied
          : typeof parsed.data.size === "number"
            ? parsed.data.size
            : 0;
        await recordAudit(true);
        const payload = {
          ok: true,
          action: "copy",
          bridge,
          sameDevice: true,
          sourceDevice: srcDeviceId,
          targetDevice: dstDeviceId,
          phoneLocation,
          source: srcRelPath,
          destination: dstRelPath,
          size: bytesTransferred,
          bytesTransferred,
          chunks: 0,
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      }

      const { expectedSize, remoteSha } = await statPhoneFileVerified({
        forwardPhoneTool,
        sourcePeer,
        phoneLocation,
        srcRelPath,
        caller,
        correlationId,
        expectedFileSha256: expectedFileSha,
      });

      const rollingHash = createHash("sha256");
      let offset = 0;
      let chunks = 0;
      let lastWriteData = null;

      while (true) {
        const { buf, truncated, nextOffset } = await readPhoneChunkVerified({
          forwardPhoneTool,
          sourcePeer,
          phoneLocation,
          srcRelPath,
          offset,
          chunkBytes: effectiveChunkBytes,
          caller,
          correlationId,
        });
        if (buf.length === 0 && truncated) {
          throw makeBridgeError("REMOTE_READ_STALLED", "Source phone_files read returned 0 bytes while truncated=true.");
        }
        if (bytesTransferred + buf.length > MAX_CROSS_DEVICE_TRANSFER_BYTES) {
          throw makeBridgeError(
            "FILE_TOO_LARGE",
            `Transferred file exceeds cross-device limit (${MAX_CROSS_DEVICE_TRANSFER_BYTES} bytes).`
          );
        }
        if (buf.length > 0 || chunks === 0) {
          rollingHash.update(buf);
          lastWriteData = await writeChunkVerified({
            forwardPhoneTool,
            targetPeer,
            phoneLocation,
            destRelPath: dstRelPath,
            chunkBuf: buf,
            append: chunks > 0,
            overwrite,
            caller,
            correlationId,
          });
          bytesTransferred += buf.length;
          chunks += 1;
        }
        offset = nextOffset > offset ? nextOffset : offset + buf.length;
        if (!truncated || (expectedSize !== null && bytesTransferred >= expectedSize)) {
          break;
        }
      }

      const finalSha = rollingHash.digest("hex");
      if (expectedSize !== null && bytesTransferred !== expectedSize) {
        throw makeBridgeError(
          "BYTE_COUNT_MISMATCH",
          `Phone-to-phone byte count mismatch: expected ${expectedSize}, got ${bytesTransferred}.`
        );
      }
      if (typeof lastWriteData?.size === "number" && lastWriteData.size !== bytesTransferred) {
        throw makeBridgeError(
          "BYTE_COUNT_MISMATCH",
          `Target phone file size mismatch: expected ${bytesTransferred}, got ${lastWriteData.size}.`
        );
      }
      let sha256Verified = false;
      if (remoteSha) {
        assertExpectedShaMatch(finalSha, remoteSha, "Source phone file");
        sha256Verified = true;
      }
      if (expectedFileSha) {
        assertExpectedShaMatch(finalSha, expectedFileSha, "Transferred file");
        sha256Verified = true;
      }
      if (typeof lastWriteData?.sha256 === "string" && lastWriteData.sha256.trim()) {
        assertExpectedShaMatch(lastWriteData.sha256.trim(), finalSha, "Target phone file");
        sha256Verified = true;
      }

      await recordAudit(true);
      const payload = {
        ok: true,
        action: "copy",
        bridge,
        sourceDevice: srcDeviceId,
        targetDevice: dstDeviceId,
        phoneLocation,
        source: srcRelPath,
        destination: dstRelPath,
        size: bytesTransferred,
        bytesTransferred,
        chunks,
        chunkSize: effectiveChunkBytes,
        sha256: finalSha,
        sha256Verified,
      };
      return okResult(JSON.stringify(payload, null, 2), payload);
    }

    throw makeBridgeError("UNSUPPORTED_CROSS_DEVICE_PAIR", "Cross-device phone bridge requires at least one mobile-node endpoint.");
  } catch (err) {
    const code = String(err?.code || "CROSS_DEVICE_TRANSFER_FAILED").trim();
    const message = err instanceof Error ? err.message : String(err);
    await recordAudit(false, code);
    return buildStructuredErrorResult(code, message, {
      bridge,
      sourceDevice: srcDeviceId,
      targetDevice: dstDeviceId,
      phoneLocation,
      bytesTransferred,
    });
  }
}
