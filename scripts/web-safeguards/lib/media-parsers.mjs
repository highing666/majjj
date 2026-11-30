import fs from "node:fs";

export function readPngIhdrDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    buf.length < 24 ||
    !buf.subarray(0, 8).equals(sig) ||
    buf.subarray(12, 16).toString("ascii") !== "IHDR"
  ) {
    throw new Error("invalid PNG header / missing IHDR");
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

export function readWebpDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  if (
    buf.length < 21 ||
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("invalid WebP container header");
  }
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = buf.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (payload + chunkSize > buf.length) {
      break;
    }
    if (fourcc === "VP8X" && chunkSize >= 10) {
      const width =
        1 + (buf[payload + 4] | (buf[payload + 5] << 8) | (buf[payload + 6] << 16));
      const height =
        1 + (buf[payload + 7] | (buf[payload + 8] << 8) | (buf[payload + 9] << 16));
      return { width, height };
    }
    if (
      fourcc === "VP8 " &&
      chunkSize >= 10 &&
      buf[payload + 3] === 0x9d &&
      buf[payload + 4] === 0x01 &&
      buf[payload + 5] === 0x2a
    ) {
      return {
        width: buf.readUInt16LE(payload + 6) & 0x3fff,
        height: buf.readUInt16LE(payload + 8) & 0x3fff,
      };
    }
    if (fourcc === "VP8L" && chunkSize >= 5 && buf[payload] === 0x2f) {
      const bits = buf.readUInt32LE(payload + 1);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    offset = payload + chunkSize + (chunkSize & 1);
  }
  throw new Error("invalid WebP bitstream / missing VP8/VP8L/VP8X dimensions");
}

export function findMp4Box(buf, start, end, targetType) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end) {
      break;
    }
    if (type === targetType) {
      return { offset: pos + headerSize, end: pos + size };
    }
    if (type === "moov") {
      const nested = findMp4Box(buf, pos + headerSize, pos + size, targetType);
      if (nested) return nested;
    }
    pos += size;
  }
  return null;
}

export function readM4aDurationSecondsFromBuffer(buf) {
  const mvhd = findMp4Box(buf, 0, buf.length, "mvhd");
  if (!mvhd) {
    throw new Error("missing MP4 mvhd box");
  }
  const version = buf.readUInt8(mvhd.offset);
  let timescale;
  let duration;
  if (version === 1) {
    if (mvhd.offset + 32 > mvhd.end) throw new Error("truncated mvhd v1 box");
    timescale = buf.readUInt32BE(mvhd.offset + 20);
    duration = Number(buf.readBigUInt64BE(mvhd.offset + 24));
  } else {
    if (mvhd.offset + 20 > mvhd.end) throw new Error("truncated mvhd v0 box");
    timescale = buf.readUInt32BE(mvhd.offset + 12);
    duration = buf.readUInt32BE(mvhd.offset + 16);
  }
  if (!timescale || timescale <= 0) {
    throw new Error(`invalid mvhd timescale: ${timescale}`);
  }
  return duration / timescale;
}

export function readM4aDurationSeconds(filePath) {
  return readM4aDurationSecondsFromBuffer(fs.readFileSync(filePath));
}
