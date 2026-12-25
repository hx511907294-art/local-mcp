import assert from "node:assert/strict";
import test from "node:test";

import {
  DtlsClientSession,
  DtlsServerSession,
  HandshakeReassembler,
  generateSelfSignedDtlsCert,
} from "../../src/ui/webrtc/dtls.js";

function buildHandshakeFragment({ msgType, totalLen, msgSeq, fragOffset, fragData }) {
  const data = Buffer.isBuffer(fragData) ? fragData : Buffer.from(fragData || "");
  const out = Buffer.alloc(12 + data.length);
  out[0] = msgType;
  out[1] = (totalLen >>> 16) & 0xff;
  out[2] = (totalLen >>> 8) & 0xff;
  out[3] = totalLen & 0xff;
  out.writeUInt16BE(msgSeq, 4);
  out[6] = (fragOffset >>> 16) & 0xff;
  out[7] = (fragOffset >>> 8) & 0xff;
  out[8] = fragOffset & 0xff;
  out[9] = (data.length >>> 16) & 0xff;
  out[10] = (data.length >>> 8) & 0xff;
  out[11] = data.length & 0xff;
  data.copy(out, 12);
  return out;
}

function wrapDtlsEpoch0Handshake(payload) {
  const rec = Buffer.alloc(13 + payload.length);
  rec[0] = 22; // CONTENT_HANDSHAKE
  rec[1] = 0xfe;
  rec[2] = 0xfd;
  rec.writeUInt16BE(0, 3);
  rec.writeUInt16BE(payload.length, 11);
  payload.copy(rec, 13);
  return rec;
}

test("DTLS HandshakeReassembler blocks zero-length amplification, entry flooding, total byte exhaustion, and conflicting-slot reallocation", () => {
  const cert = generateSelfSignedDtlsCert();
  const server = new DtlsServerSession({ cert, sendPacket: () => {} });

  // 1. 1,000 zero-length 64 KiB fragment headers must allocate 0 bytes
  const zeroFrags = [];
  for (let seq = 0; seq < 1000; seq += 1) {
    zeroFrags.push(
      buildHandshakeFragment({
        msgType: 11,
        totalLen: 65536,
        msgSeq: seq,
        fragOffset: 0,
        fragData: Buffer.alloc(0),
      })
    );
  }
  server.handlePacket(wrapDtlsEpoch0Handshake(Buffer.concat(zeroFrags)));
  assert.equal(server.reassembler.entries.size, 0);
  assert.equal(server.reassembler.allocatedBytes, 0);

  // 2. Non-zero 1-byte fragments claiming 64 KiB across 500 msgSeqs must be strictly bounded by maxTotalBytes & maxEntries
  const oneByteFrags = [];
  for (let seq = 0; seq < 500; seq += 1) {
    oneByteFrags.push(
      buildHandshakeFragment({
        msgType: 11,
        totalLen: 65536,
        msgSeq: seq,
        fragOffset: 0,
        fragData: Buffer.from([0xaa]),
      })
    );
  }
  server.handlePacket(wrapDtlsEpoch0Handshake(Buffer.concat(oneByteFrags)));
  assert.ok(server.reassembler.entries.size <= 16, `entries exceeded cap: ${server.reassembler.entries.size}`);
  assert.ok(
    server.reassembler.allocatedBytes <= 256 * 1024,
    `allocatedBytes exceeded 256 KiB cap: ${server.reassembler.allocatedBytes}`
  );

  // 3. Conflicting totalLen/msgType for an existing msgSeq must NOT reallocate the existing entry buffer
  const firstEntry = server.reassembler.entries.get(0);
  assert.ok(firstEntry);
  const originalBuf = firstEntry.buf;
  server.handlePacket(
    wrapDtlsEpoch0Handshake(
      buildHandshakeFragment({
        msgType: 11,
        totalLen: 65535,
        msgSeq: 0,
        fragOffset: 0,
        fragData: Buffer.from([0xbb]),
      })
    )
  );
  assert.equal(server.reassembler.entries.get(0)?.buf, originalBuf);

  // 4. Small 100-byte fragments across 100 distinct msgSeqs are still capped at maxEntries=16
  server.reassembler.clear();
  const smallFrags = [];
  for (let seq = 0; seq < 100; seq += 1) {
    smallFrags.push(
      buildHandshakeFragment({
        msgType: 11,
        totalLen: 100,
        msgSeq: seq,
        fragOffset: 0,
        fragData: Buffer.from([0x01]),
      })
    );
  }
  server.handlePacket(wrapDtlsEpoch0Handshake(Buffer.concat(smallFrags)));
  assert.equal(server.reassembler.entries.size, 16);
  server.close();
});

test("HandshakeReassembler reassembles valid out-of-order overlapping fragments and full DTLS 1.2 handshake still succeeds", async () => {
  const reassembler = new HandshakeReassembler();
  const body = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
  const f2 = buildHandshakeFragment({
    msgType: 11,
    totalLen: body.length,
    msgSeq: 7,
    fragOffset: 15,
    fragData: body.subarray(15),
  });
  const f1 = buildHandshakeFragment({
    msgType: 11,
    totalLen: body.length,
    msgSeq: 7,
    fragOffset: 0,
    fragData: body.subarray(0, 20), // overlapping bytes 15..19
  });
  assert.equal(reassembler.push(f2).length, 0);
  assert.equal(reassembler.entries.size, 1);
  assert.ok(reassembler.allocatedBytes > 0);
  const done = reassembler.push(f1);
  assert.equal(done.length, 1);
  assert.deepEqual(done[0].body, body);
  assert.equal(reassembler.entries.size, 0);
  assert.equal(reassembler.allocatedBytes, 0);

  // End-to-end DTLS 1.2 client/server handshake + post-connect epoch-0 handshake rejection
  const serverCert = generateSelfSignedDtlsCert({ commonName: "srv" });
  const clientCert = generateSelfSignedDtlsCert({ commonName: "cli" });
  let serverConnected = false;
  let clientConnected = false;
  let client;
  const server = new DtlsServerSession({
    cert: serverCert,
    expectedRemoteFingerprint: clientCert.fingerprint,
    sendPacket: (pkt) => queueMicrotask(() => client.handlePacket(pkt)),
    onConnected: () => {
      serverConnected = true;
    },
  });
  client = new DtlsClientSession({
    cert: clientCert,
    expectedRemoteFingerprint: serverCert.fingerprint,
    sendPacket: (pkt) => queueMicrotask(() => server.handlePacket(pkt)),
    onConnected: () => {
      clientConnected = true;
    },
  });
  client.start();
  const deadline = Date.now() + 3000;
  while ((!serverConnected || !clientConnected) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(serverConnected, true);
  assert.equal(clientConnected, true);

  // Once connected, spoofed epoch-0 handshake fragments must be ignored without allocating reassembler buffers
  server.handlePacket(
    wrapDtlsEpoch0Handshake(
      buildHandshakeFragment({
        msgType: 11,
        totalLen: 4096,
        msgSeq: 99,
        fragOffset: 0,
        fragData: Buffer.from([0x55]),
      })
    )
  );
  assert.equal(server.reassembler.entries.size, 0);
  assert.equal(server.reassembler.allocatedBytes, 0);
  client.close();
  server.close();
});
