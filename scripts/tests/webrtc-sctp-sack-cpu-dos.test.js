import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";

import { PPID_STRING, SctpAssociation } from "../../src/ui/webrtc/sctp.js";

function buildDataVal({ tsn, streamId = 0, streamSeq = 0, ppid = PPID_STRING, payload = Buffer.alloc(4) }) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const val = Buffer.alloc(12 + data.length);
  val.writeUInt32BE(tsn >>> 0, 0);
  val.writeUInt16BE(streamId & 0xffff, 4);
  val.writeUInt16BE(streamSeq & 0xffff, 6);
  val.writeUInt32BE(ppid >>> 0, 8);
  data.copy(val, 12);
  return val;
}

test("SCTP _handleSack processes maximal overlapping Gap Ack blocks in O((G+I) log G) without CPU freeze and still handles gap ACKs & fast retransmit", () => {
  const sent = [];
  const assoc = new SctpAssociation({
    sendPacket: (pkt) => sent.push(pkt),
  });
  assoc.state = "established";

  // 1. Stress test: 256 maximal Gap Ack blocks [1..65535] must finish in well under 50ms (was >500ms-12s!)
  const numGaps = 256;
  const evilSack = Buffer.alloc(12 + numGaps * 4);
  evilSack.writeUInt32BE(100, 0);
  evilSack.writeUInt32BE(262144, 4);
  evilSack.writeUInt16BE(numGaps, 8);
  for (let i = 0; i < numGaps; i += 1) {
    evilSack.writeUInt16BE(1, 12 + i * 4);
    evilSack.writeUInt16BE(65535, 14 + i * 4);
  }
  const t0 = performance.now();
  assoc._handleSack(evilSack);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `_handleSack took ${elapsedMs.toFixed(1)}ms; expected <50ms`);

  // 2. Functional accuracy: cumAck + gap Ack + 3x gap miss fast retransmit still work properly
  const mkItem = (tsn) => ({
    tsn,
    chunk: Buffer.alloc(16),
    bytes: 16,
    sentAt: Date.now() - 20,
    retransmitted: false,
    gapAcked: false,
    gapMisses: 0,
  });
  assoc.inflight.set(10, mkItem(10));
  assoc.inflight.set(11, mkItem(11)); // missing packet
  assoc.inflight.set(12, mkItem(12)); // gap-acked
  assoc.inflight.set(13, mkItem(13)); // gap-acked

  const validSack = Buffer.alloc(16);
  validSack.writeUInt32BE(10, 0); // cumAck=10
  validSack.writeUInt32BE(262144, 4);
  validSack.writeUInt16BE(1, 8); // 1 gap block
  validSack.writeUInt16BE(2, 12); // start offset 2 -> TSN 12
  validSack.writeUInt16BE(3, 14); // end offset 3 -> TSN 13

  assoc._handleSack(validSack);
  assert.equal(assoc.inflight.has(10), false, "TSN 10 must be removed by cumAck");
  assert.equal(assoc.inflight.get(12)?.gapAcked, true, "TSN 12 must be marked gapAcked");
  assert.equal(assoc.inflight.get(13)?.gapAcked, true, "TSN 13 must be marked gapAcked");
  assert.equal(assoc.inflight.get(11)?.gapMisses, 1, "TSN 11 must record first gap miss");

  const sentBefore = sent.length;
  assoc._handleSack(validSack);
  assoc._handleSack(validSack);
  assert.equal(assoc.inflight.get(11)?.retransmitted, true, "TSN 11 must fast-retransmit after 3 gap misses");
  assert.ok(sent.length > sentBefore, "fast retransmit must emit packet");
  assoc.close();
});

test("SCTP association enforces global caps on receivedOutOfOrder, reassemblyByStream, and orderedPendingByStream", () => {
  const assoc = new SctpAssociation({ sendPacket: () => {} });
  assoc.state = "established";

  // Initialize peer TSN with in-order TSN=1
  assoc._handleData(0x03, buildDataVal({ tsn: 1, streamId: 0, streamSeq: 0, payload: Buffer.from("init") }));
  assert.equal(assoc.peerCumulativeTsn, 1);

  // 1. TSNs beyond +65535 window are dropped immediately
  assoc._handleData(0x03, buildDataVal({ tsn: 1 + 70000, streamId: 0, streamSeq: 1, payload: Buffer.from("far") }));
  assert.equal(assoc.receivedOutOfOrder.size, 0);

  // 2. Flood 6,000 out-of-order TSNs (skipping TSN=2) -> receivedOutOfOrder must stay <= 4096
  for (let i = 0; i < 6000; i += 1) {
    assoc._handleData(0x03, buildDataVal({ tsn: 3 + i, streamId: 0, streamSeq: 1, payload: Buffer.from("x") }));
  }
  assert.ok(
    assoc.receivedOutOfOrder.size <= 4096,
    `receivedOutOfOrder exceeded cap: ${assoc.receivedOutOfOrder.size}`
  );

  // 3. Flood fragmented chunks across 200 streams -> bounded by MAX_REASSEMBLY_STREAMS (64) & MAX_TOTAL_REASSEMBLY_BYTES (4 MiB)
  const assoc2 = new SctpAssociation({ sendPacket: () => {} });
  assoc2.state = "established";
  const bigChunk = Buffer.alloc(1024, 0x41);
  for (let sid = 0; sid < 200; sid += 1) {
    // Begin-only fragment (flags=0x02) on each stream
    assoc2._handleData(0x02, buildDataVal({ tsn: 10 + sid, streamId: sid, streamSeq: 0, payload: bigChunk }));
  }
  assert.ok(
    assoc2.reassemblyByStream.size <= 64,
    `reassemblyByStream exceeded global stream cap: ${assoc2.reassemblyByStream.size}`
  );
  assert.ok(
    assoc2.totalReassemblyBytes <= 4 * 1024 * 1024,
    `totalReassemblyBytes exceeded global byte cap: ${assoc2.totalReassemblyBytes}`
  );
  // TSNs beyond the 64th stream bucket must NOT be acknowledged into peerCumulativeTsn or receivedOutOfOrder
  assert.equal(
    assoc2.peerCumulativeTsn,
    10 + 63,
    "Fragments rejected by reassembly cap must not advance peerCumulativeTsn"
  );
  assert.equal(
    assoc2.receivedOutOfOrder.size,
    0,
    "Fragments rejected by reassembly cap must not be recorded in receivedOutOfOrder"
  );

  // 4. Flood ordered out-of-sequence messages across 200 streams -> bounded by MAX_ORDERED_PENDING_STREAMS (64)
  const assoc3 = new SctpAssociation({ sendPacket: () => {} });
  assoc3.state = "established";
  for (let sid = 0; sid < 200; sid += 1) {
    // Complete message (flags=0x03) with streamSeq=1 (skipping seq=0) on 200 streams
    assoc3._handleData(0x03, buildDataVal({ tsn: 100 + sid, streamId: sid, streamSeq: 1, payload: bigChunk }));
  }
  assert.ok(
    assoc3.orderedPendingByStream.size <= 64,
    `orderedPendingByStream exceeded global stream cap: ${assoc3.orderedPendingByStream.size}`
  );
  assert.ok(
    assoc3.totalOrderedPendingBytes <= 4 * 1024 * 1024,
    `totalOrderedPendingBytes exceeded global byte cap: ${assoc3.totalOrderedPendingBytes}`
  );
  assert.equal(
    assoc3.peerCumulativeTsn,
    100 + 63,
    "Ordered messages rejected by pending-stream cap must not advance peerCumulativeTsn"
  );
  assert.equal(
    assoc3.receivedOutOfOrder.size,
    0,
    "Ordered messages rejected by pending-stream cap must not be recorded in receivedOutOfOrder"
  );

  assoc.close();
  assoc2.close();
  assoc3.close();
  assert.equal(assoc2.totalReassemblyBytes, 0);
  assert.equal(assoc2.totalReassemblyChunks, 0);
  assert.equal(assoc3.totalOrderedPendingBytes, 0);
});

test("SCTP rejects 0-byte non-complete fragments, enforces reassembly chunk count caps, aborts on reassembled ordered-pending overflow, and purges stale buckets on FORWARD-TSN", () => {
  // 1. 0-byte non-complete fragments (flags=0x02 / 0x00) are rejected before accepting TSN or triggering SACK
  const sent1 = [];
  const assoc1 = new SctpAssociation({ sendPacket: (pkt) => sent1.push(pkt) });
  assoc1.state = "established";
  assert.equal(assoc1._handleData(0x03, buildDataVal({ tsn: 1, streamId: 0, streamSeq: 0, payload: Buffer.from("ok") })), true);
  assert.equal(assoc1._handleData(0x02, buildDataVal({ tsn: 2, streamId: 0, streamSeq: 1, payload: Buffer.alloc(0) })), false);
  assert.equal(assoc1._handleData(0x00, buildDataVal({ tsn: 2, streamId: 0, streamSeq: 1, payload: Buffer.alloc(0) })), false);
  assert.equal(assoc1.peerCumulativeTsn, 1, "Rejected 0-byte fragment must not advance peerCumulativeTsn");
  assert.equal(assoc1.reassemblyByStream.size, 0);
  assert.equal(assoc1.totalReassemblyChunks, 0);

  // 2. 1-byte ordered fragments are capped at MAX_REASSEMBLY_CHUNKS_PER_STREAM (2048) and MAX_TOTAL_REASSEMBLY_CHUNKS (4096)
  //    and must complete in O(N) without O(N^2)/O(N^3) CPU freeze
  const tFrag0 = performance.now();
  for (let i = 0; i < 2500; i += 1) {
    assoc1._handleData(0x02, buildDataVal({ tsn: 2 + i, streamId: 1, streamSeq: 0, payload: Buffer.from("a") }));
  }
  assert.equal(assoc1.reassemblyByStream.get(1)?.chunksByTsn.size, 2048);
  assert.equal(assoc1.totalReassemblyChunks, 2048);
  assert.equal(assoc1.peerCumulativeTsn, 1 + 2048, "Excess 1-byte fragments beyond per-stream chunk cap must not be ACKed");

  // Stream 2 can accept another 2048 chunks to hit global cap 4096; stream 3 must then be rejected
  for (let i = 0; i < 2048; i += 1) {
    assert.equal(
      assoc1._handleData(0x02, buildDataVal({ tsn: 2050 + i, streamId: 2, streamSeq: 0, payload: Buffer.from("b") })),
      true
    );
  }
  const fragElapsedMs = performance.now() - tFrag0;
  assert.ok(fragElapsedMs < 200, `4096 1-byte fragments took ${fragElapsedMs.toFixed(1)}ms; expected <200ms`);
  assert.equal(assoc1.totalReassemblyChunks, 4096);
  assert.equal(
    assoc1._handleData(0x02, buildDataVal({ tsn: 4098, streamId: 3, streamSeq: 0, payload: Buffer.from("c") })),
    false,
    "Global reassembly chunk cap (4096) must reject additional fragments"
  );
  assert.equal(assoc1.peerCumulativeTsn, 4097);

  // 3. CHUNK_FORWARD_TSN purges stale reassembly fragments and reclaims stream/chunk/byte quotas
  const fwdVal = Buffer.alloc(4);
  fwdVal.writeUInt32BE(4098, 0);
  assoc1._handleForwardTsn(fwdVal);
  assert.equal(assoc1.reassemblyByStream.size, 0, "FORWARD-TSN must remove emptied stale reassembly buckets");
  assert.equal(assoc1.totalReassemblyBytes, 0, "FORWARD-TSN must reclaim totalReassemblyBytes");
  assert.equal(assoc1.totalReassemblyChunks, 0, "FORWARD-TSN must reclaim totalReassemblyChunks");

  // 4. Reassembled ordered message overflowing orderedPendingByStream aborts association (CHUNK_ABORT) instead of deadlocking
  const sent2 = [];
  let closeReason = "";
  const assoc2 = new SctpAssociation({
    sendPacket: (pkt) => sent2.push(pkt),
    onClose: (reason) => { closeReason = reason; },
  });
  assoc2.state = "established";
  // Fill all 64 orderedPendingByStream buckets (streams 0..63 with seq=1 skipping seq=0)
  for (let sid = 0; sid < 64; sid += 1) {
    assert.equal(
      assoc2._handleData(0x03, buildDataVal({ tsn: 10 + sid, streamId: sid, streamSeq: 1, payload: Buffer.from("p") })),
      true
    );
  }
  assert.equal(assoc2.orderedPendingByStream.size, 64);
  // Complete a 2-fragment ordered message on stream 64 with seq=1 (skipping seq=0) -> triggers overflow abort
  assert.equal(assoc2._handleData(0x02, buildDataVal({ tsn: 74, streamId: 64, streamSeq: 1, payload: Buffer.from("part1") })), true);
  assert.equal(assoc2._handleData(0x01, buildDataVal({ tsn: 75, streamId: 64, streamSeq: 1, payload: Buffer.from("part2") })), true);
  assert.equal(assoc2.closed, true, "Overflow on acknowledged reassembled ordered message must close association");
  assert.equal(closeReason, "sctp_receive_overflow");
  assert.ok(
    sent2.some((pkt) => pkt.length >= 16 && pkt[12] === 6),
    "sctp_receive_overflow close must emit CHUNK_ABORT (type 6)"
  );

  assoc1.close();
  assoc2.close();
});
