import { concatBytes, putU16BE } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// MPEG-TS：文件尾追加私有 PID（0x1F01）的 PES 包（private_stream_1），不改 PAT/PMT，
// 播放器按未引用 PID 忽略，自家读取器按 PID 扫描。
export const VDLM_TS_PID = 0x1f01;
const PACKET_SIZE = 188;

function packetPid(bytes, off) {
  return ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
}

function buildPackets(envelope) {
  const pes = new Uint8Array(9 + envelope.length);
  pes[0] = 0;
  pes[1] = 0;
  pes[2] = 1;
  pes[3] = 0xbd; // PES start code + private_stream_1
  putU16BE(pes, 4, 0); // PES_packet_length 未限定
  pes[6] = 0x80;
  pes[7] = 0;
  pes[8] = 0;
  pes.set(envelope, 9);
  const packets = [];
  let off = 0;
  let cc = 0;
  while (off < pes.length) {
    const chunk = pes.subarray(off, Math.min(off + 184, pes.length));
    const pkt = new Uint8Array(PACKET_SIZE).fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (off === 0 ? 0x40 : 0) | ((VDLM_TS_PID >> 8) & 0x1f);
    pkt[2] = VDLM_TS_PID & 0xff;
    pkt[3] = 0x10 | (cc & 0x0f);
    pkt.set(chunk, 4);
    packets.push(pkt);
    off += chunk.length;
    cc = (cc + 1) & 0x0f;
  }
  return concatBytes(packets);
}

export function tsTrailing(envelope) {
  return buildPackets(envelope);
}

export function tsRead(bytes) {
  const groups = [];
  let current = null;
  for (let off = 0; off + PACKET_SIZE <= bytes.length; off += PACKET_SIZE) {
    if (bytes[off] !== 0x47) continue;
    if (packetPid(bytes, off) !== VDLM_TS_PID) continue;
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const afc = (bytes[off + 3] >> 4) & 3;
    if (afc === 2) continue;
    let p = off + 4;
    if (afc === 3) p += 1 + bytes[off + 4];
    if (p >= off + PACKET_SIZE) continue;
    const payload = bytes.subarray(p, off + PACKET_SIZE);
    if (pusi) {
      current = [payload];
      groups.push(current);
    } else if (current) {
      current.push(payload);
    }
  }
  for (let i = groups.length - 1; i >= 0; i--) {
    const data = concatBytes(groups[i]);
    const isPes = data.length >= 9 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0xbd;
    const hit = tryDecodeEnvelope(isPes ? data.subarray(9) : data);
    if (hit) return hit;
  }
  return null;
}

export function tsWrite(bytes, envelope) {
  const kept = [];
  for (let off = 0; off + PACKET_SIZE <= bytes.length; off += PACKET_SIZE) {
    if (bytes[off] === 0x47 && packetPid(bytes, off) === VDLM_TS_PID) continue;
    kept.push(bytes.subarray(off, off + PACKET_SIZE));
  }
  kept.push(buildPackets(envelope));
  return concatBytes(kept);
}
