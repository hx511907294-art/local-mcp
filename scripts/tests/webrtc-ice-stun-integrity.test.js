import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  IceAgent,
  STUN_BINDING_REQUEST,
  STUN_BINDING_RESPONSE,
  STUN_MAGIC_COOKIE,
  buildIceBindingRequest,
  buildIceBindingSuccess,
  buildStunMessage,
  parseStunMessage,
} from "../../src/ui/webrtc/stun-ice.js";

function encodeAttr(type, valBuf) {
  const padLen = (4 - (valBuf.length % 4)) % 4;
  const out = Buffer.alloc(4 + valBuf.length + padLen);
  out.writeUInt16BE(type, 0);
  out.writeUInt16BE(valBuf.length, 2);
  valBuf.copy(out, 4);
  return out;
}

test("IceAgent requires STUN MESSAGE-INTEGRITY, exact remoteUfrag, and ignores attributes after MESSAGE-INTEGRITY", (t) => {
  let activityHits = 0;
  const agent = new IceAgent({
    localUfrag: "locUfrag",
    localPwd: "locPwd123456789012345678",
    remoteUfrag: "remUfrag",
    remotePwd: "remPwd123456789012345678",
    enableStun: false,
    enableIpv6: false,
    onActivity: () => { activityHits += 1; },
  });
  t.after(() => agent.close({ immediate: true }));

  const sent = [];
  const fakeSocket = {
    send(buf, port, address) {
      sent.push({ buf: Buffer.from(buf), port, address });
    },
  };

  // 1. Unauthenticated STUN Binding Request with valid USERNAME + USE-CANDIDATE (no MESSAGE-INTEGRITY)
  const unauthPkt = buildStunMessage({
    type: STUN_BINDING_REQUEST,
    transactionId: randomBytes(12),
    attributes: [
      encodeAttr(0x0006, Buffer.from("locUfrag:remUfrag", "utf8")),
      encodeAttr(0x0025, Buffer.alloc(0)), // USE-CANDIDATE
    ],
    integrityKey: "",
    includeFingerprint: true,
  });
  agent._handleUdpPacket(unauthPkt, { address: "203.0.113.66", port: 31337 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint, null, "Unauthenticated STUN request must not hijack selectedEndpoint");
  assert.equal(agent.remoteCandidates.size, 0, "Unauthenticated STUN request must not insert prflx candidate");
  assert.equal(sent.length, 0, "Unauthenticated STUN request must not trigger UDP reflection");
  assert.equal(activityHits, 0);

  // 2. Wrong HMAC password must be rejected
  const wrongPwdReq = buildIceBindingRequest({
    remoteUfrag: "locUfrag",
    localUfrag: "remUfrag",
    remotePwd: "wrongPwd1234567890123456",
    useCandidate: true,
  });
  agent._handleUdpPacket(wrongPwdReq.packet, { address: "203.0.113.67", port: 31338 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint, null);
  assert.equal(sent.length, 0);

  // 3. Mismatched remoteUfrag (even if signed with localPwd) must be rejected
  const wrongUfragReq = buildIceBindingRequest({
    remoteUfrag: "locUfrag",
    localUfrag: "spoofedUfrag",
    remotePwd: "locPwd123456789012345678",
    useCandidate: true,
  });
  agent._handleUdpPacket(wrongUfragReq.packet, { address: "203.0.113.68", port: 31339 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint, null);
  assert.equal(sent.length, 0);

  // 4. Attribute smuggling: valid MESSAGE-INTEGRITY without USE-CANDIDATE, followed by unauthenticated USE-CANDIDATE
  const signedNoUse = buildStunMessage({
    type: STUN_BINDING_REQUEST,
    transactionId: randomBytes(12),
    attributes: [encodeAttr(0x0006, Buffer.from("locUfrag:remUfrag", "utf8"))],
    integrityKey: "locPwd123456789012345678",
    includeFingerprint: false,
  });
  const smuggledAttr = encodeAttr(0x0025, Buffer.alloc(0)); // trailing USE-CANDIDATE after MESSAGE-INTEGRITY
  const smuggledPkt = Buffer.concat([signedNoUse, smuggledAttr]);
  smuggledPkt.writeUInt16BE(smuggledPkt.length - 20, 2);
  const parsedSmuggled = parseStunMessage(smuggledPkt);
  assert.ok(parsedSmuggled);
  assert.equal(parsedSmuggled.hasUseCandidate, false, "Trailing attributes after MESSAGE-INTEGRITY must be ignored per RFC 5389 §15.4");
  agent._handleUdpPacket(smuggledPkt, { address: "198.51.100.10", port: 41000 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint?.address, "198.51.100.10");
  assert.equal(agent.selectedEndpoint?.nominated, false, "Smuggled USE-CANDIDATE must not nominate endpoint");

  // 5. Legitimate authenticated STUN Binding Request with USE-CANDIDATE succeeds and nominates
  const validReq = buildIceBindingRequest({
    remoteUfrag: "locUfrag",
    localUfrag: "remUfrag",
    remotePwd: "locPwd123456789012345678",
    useCandidate: true,
  });
  agent._handleUdpPacket(validReq.packet, { address: "198.51.100.20", port: 42000 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint?.address, "198.51.100.20");
  assert.equal(agent.selectedEndpoint?.port, 42000);
  assert.equal(agent.selectedEndpoint?.nominated, true);
  assert.ok(sent.length >= 1, "Valid authenticated STUN request must receive binding success response");
  assert.ok(activityHits >= 1);
});

test("IceAgent authenticates STUN Binding Responses for outgoing ICE checks without deleting pending checks on spoofed packets", (t) => {
  const agent = new IceAgent({
    localUfrag: "locUfrag",
    localPwd: "locPwd123456789012345678",
    remoteUfrag: "remUfrag",
    remotePwd: "remPwd123456789012345678",
    enableStun: false,
    enableIpv6: false,
  });
  t.after(() => agent.close({ immediate: true }));

  const fakeSocket = { send() {} };
  agent.remoteCandidates.set("4:198.51.100.55:50000", {
    key: "4:198.51.100.55:50000",
    ip: "198.51.100.55",
    port: 50000,
    family: 4,
    type: "host",
    attempts: 1,
    succeeded: false,
    lastSentAt: Date.now(),
  });
  const txnId = randomBytes(12);
  const txnKey = txnId.toString("hex");
  agent.outgoingChecks.set(txnKey, {
    entryKey: "4:198.51.100.55:50000",
    sentAt: Date.now(),
  });

  // Unauthenticated STUN Binding Response (no MESSAGE-INTEGRITY)
  const spoofedResp = buildStunMessage({
    type: STUN_BINDING_RESPONSE,
    transactionId: txnId,
    attributes: [],
    integrityKey: "",
    includeFingerprint: true,
  });
  agent._handleUdpPacket(spoofedResp, { address: "203.0.113.99", port: 9999 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint, null, "Unauthenticated STUN response must not select endpoint");
  assert.equal(agent.outgoingChecks.has(txnKey), true, "Spoofed STUN response must not erase pending outgoing check");

  // Wrong-key STUN Binding Response
  const wrongKeyResp = buildIceBindingSuccess({
    transactionId: txnId,
    remoteAddress: "198.51.100.55",
    remotePort: 50000,
    localPwd: "wrongPwd1234567890123456",
  });
  agent._handleUdpPacket(wrongKeyResp, { address: "198.51.100.55", port: 50000 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint, null);
  assert.equal(agent.outgoingChecks.has(txnKey), true);

  // Legitimate authenticated response using remotePwd succeeds
  const validResp = buildIceBindingSuccess({
    transactionId: txnId,
    remoteAddress: "198.51.100.55",
    remotePort: 50000,
    localPwd: "remPwd123456789012345678",
  });
  agent._handleUdpPacket(validResp, { address: "198.51.100.55", port: 50000 }, 4, fakeSocket);
  assert.equal(agent.selectedEndpoint?.address, "198.51.100.55");
  assert.equal(agent.selectedEndpoint?.port, 50000);
  assert.equal(agent.outgoingChecks.has(txnKey), false);
});

test("IceAgent caps remoteCandidates across addRemoteCandidate, authenticated prflx requests, and adjacent port probes", (t) => {
  const agent = new IceAgent({
    localUfrag: "locUfrag",
    localPwd: "locPwd123456789012345678",
    remoteUfrag: "remUfrag",
    remotePwd: "remPwd123456789012345678",
    enableStun: false,
    enableIpv6: false,
  });
  t.after(() => agent.close({ immediate: true }));

  const fakeSocket = { send() {} };

  // Flood via addRemoteCandidate (120 distinct endpoints)
  for (let i = 0; i < 120; i += 1) {
    agent.addRemoteCandidate({
      ip: "198.51.100.10",
      port: 20000 + i,
      protocol: "udp",
      type: "host",
    });
  }
  assert.ok(agent.remoteCandidates.size <= 64, `Expected remoteCandidates capped at 64, got ${agent.remoteCandidates.size}`);

  // Adjacent port probes must also respect the cap
  agent._enqueueAdjacentPortProbes("198.51.100.20", 30000);
  assert.ok(agent.remoteCandidates.size <= 64);

  // Authenticated prflx floods from distinct ports must also respect the cap
  for (let i = 0; i < 40; i += 1) {
    const req = buildIceBindingRequest({
      remoteUfrag: "locUfrag",
      localUfrag: "remUfrag",
      remotePwd: "locPwd123456789012345678",
      useCandidate: false,
    });
    agent._handleUdpPacket(req.packet, { address: "198.51.100.30", port: 40000 + i }, 4, fakeSocket);
  }
  assert.ok(agent.remoteCandidates.size <= 64, `Expected remoteCandidates still <= 64 after prflx flood, got ${agent.remoteCandidates.size}`);
  assert.equal(STUN_MAGIC_COOKIE, 0x2112a442);
});
