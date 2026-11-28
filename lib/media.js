// Reads how long a video is, without extra tools: MP4/MOV store it in the "mvhd" box,
// WebM in the "Duration" element. Returns seconds, or null when it can't be told.
const fs = require('node:fs');

function readAt(fd, pos, len) {
  const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, pos);
  return buf.subarray(0, n);
}

// ---- MP4 / MOV: walk the top-level boxes to "moov", then find "mvhd" inside it ----
function mvhdSeconds(buf) {
  let p = 0;
  while (p + 8 <= buf.length) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let header = 8;
    if (size === 1) {
      if (p + 16 > buf.length) return null;
      size = Number(buf.readBigUInt64BE(p + 8));
      header = 16;
    } else if (size === 0) {
      size = buf.length - p;
    }
    if (type === 'mvhd') {
      const version = buf[p + header];
      const body = p + header + 4; // after version + flags
      let timescale;
      let duration;
      if (version === 1) {
        if (body + 28 > buf.length) return null;
        timescale = buf.readUInt32BE(body + 16);
        duration = Number(buf.readBigUInt64BE(body + 20));
      } else {
        if (body + 16 > buf.length) return null;
        timescale = buf.readUInt32BE(body + 8);
        duration = buf.readUInt32BE(body + 12);
      }
      if (!timescale || !duration || duration === 0xffffffff) return null; // unknown (e.g. fragmented files)
      return duration / timescale;
    }
    if (size < header) return null;
    p += size;
  }
  return null;
}

function mp4Seconds(fd, fileSize) {
  let pos = 0;
  for (let guard = 0; guard < 1000 && pos + 8 <= fileSize; guard++) {
    const head = readAt(fd, pos, 16);
    if (head.length < 8) return null;
    let size = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) {
      if (head.length < 16) return null;
      size = Number(head.readBigUInt64BE(8));
      header = 16;
    } else if (size === 0) {
      size = fileSize - pos;
    }
    if (size < header) return null;
    if (type === 'moov') return mvhdSeconds(readAt(fd, pos + header, Math.min(size - header, 8 * 1024 * 1024)));
    pos += size;
  }
  return null;
}

// ---- WebM: EBML "TimecodeScale" (2AD7B1) and "Duration" (4489) near the start of the file ----
function readVint(buf, pos) {
  const first = buf[pos];
  if (first === undefined || first === 0) return null;
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) return null;
  let value = first & (0xff >> len);
  for (let i = 1; i < len; i++) value = value * 256 + buf[pos + i];
  return { value, next: pos + len };
}

function webmSeconds(fd, fileSize) {
  const buf = readAt(fd, 0, Math.min(fileSize, 512 * 1024));
  let scale = 1e6; // nanoseconds per tick, the default
  const ts = buf.indexOf(Buffer.from([0x2a, 0xd7, 0xb1]));
  if (ts >= 0) {
    const v = readVint(buf, ts + 3);
    if (v && v.value >= 1 && v.value <= 6 && v.next + v.value <= buf.length) {
      let n = 0;
      for (let i = 0; i < v.value; i++) n = n * 256 + buf[v.next + i];
      if (n > 0) scale = n;
    }
  }
  const du = buf.indexOf(Buffer.from([0x44, 0x89]));
  if (du < 0) return null;
  const v = readVint(buf, du + 2);
  if (!v || v.next + v.value > buf.length) return null;
  const ticks = v.value === 4 ? buf.readFloatBE(v.next) : v.value === 8 ? buf.readDoubleBE(v.next) : NaN;
  return Number.isFinite(ticks) && ticks > 0 ? (ticks * scale) / 1e9 : null;
}

function videoSeconds(file, mimetype) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const seconds = mimetype === 'video/webm' ? webmSeconds(fd, size) : mp4Seconds(fd, size);
    return seconds && Number.isFinite(seconds) ? Math.round(seconds * 100) / 100 : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { videoSeconds };
