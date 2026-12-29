/* Web Worker: deduplication, monochrome dithering, bit packing, JPEG sanity checks & video_data.h assembly */
const BAYER_4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5]
];

function hexByteTable() {
  const t = new Array(256);
  for (let i = 0; i < 256; i++) t[i] = "0x" + i.toString(16).padStart(2, "0");
  return t;
}
const HEX = hexByteTable();

function toGray(rgba, w, h, invert) {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    let lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    if (invert) lum = 255 - lum;
    g[i] = lum;
  }
  return g;
}

function binarize(rgba, w, h, thresh, invert, dither) {
  const g = toGray(rgba, w, h, invert);
  const out = new Uint8Array(w * h);
  if (dither === "bayer") {
    const bias = (thresh - 128) * 0.7;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const limit = (BAYER_4[y & 3][x & 3] + 0.5) * 16;
        out[idx] = g[idx] + bias > limit ? 1 : 0;
      }
    }
  } else if (dither === "fs") {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const oldVal = g[idx];
        const newVal = oldVal >= thresh ? 255 : 0;
        out[idx] = newVal ? 1 : 0;
        const err = oldVal - newVal;
        if (x + 1 < w) g[idx + 1] += err * (7 / 16);
        if (y + 1 < h) {
          if (x > 0) g[idx + w - 1] += err * (3 / 16);
          g[idx + w] += err * (5 / 16);
          if (x + 1 < w) g[idx + w + 1] += err * (1 / 16);
        }
      }
    }
  } else {
    for (let i = 0; i < w * h; i++) out[i] = g[i] >= thresh ? 1 : 0;
  }
  return out;
}

function packMono(bits, w, h, mode) {
  if (mode === "mono_vert") {
    const pages = Math.ceil(h / 8);
    const buf = new Uint8Array(pages * w);
    for (let p = 0; p < pages; p++) {
      for (let x = 0; x < w; x++) {
        let b = 0;
        for (let bit = 0; bit < 8; bit++) {
          const y = p * 8 + bit;
          if (y < h && bits[y * w + x]) b |= 1 << bit;
        }
        buf[p * w + x] = b;
      }
    }
    return buf;
  }

  const rowBytes = Math.ceil(w / 8);
  const buf = new Uint8Array(rowBytes * h);
  const isLsb = mode === "mono_lsb";
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (bits[y * w + x]) {
        const bi = y * rowBytes + (x >> 3);
        const shift = isLsb ? x & 7 : 7 - (x & 7);
        buf[bi] |= 1 << shift;
      }
    }
  }
  return buf;
}

function packGray4(rgba, w, h, invert) {
  const rowBytes = Math.ceil(w / 2);
  const buf = new Uint8Array(rowBytes * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      let lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
      if (invert) lum = 255 - lum;
      const q = Math.max(0, Math.min(15, Math.round(lum / 17)));
      const bi = y * rowBytes + (x >> 1);
      if ((x & 1) === 0) buf[bi] |= q << 4;
      else buf[bi] |= q;
    }
  }
  return buf;
}

function packRgb565(rgba, w, h, endian) {
  const buf = new Uint8Array(w * h * 2);
  const isLe = endian === "le";
  for (let i = 0, p = 0, o = 0; i < w * h; i++, p += 4, o += 2) {
    const r = rgba[p] >> 3;
    const g = rgba[p + 1] >> 2;
    const b = rgba[p + 2] >> 3;
    const v = (r << 11) | (g << 5) | b;
    if (isLe) {
      buf[o] = v & 0xff;
      buf[o + 1] = (v >> 8) & 0xff;
    } else {
      buf[o] = (v >> 8) & 0xff;
      buf[o + 1] = v & 0xff;
    }
  }
  return buf;
}

function meanAbsDiffRgb(a, b) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    count += 3;
  }
  return count ? sum / count : 0;
}

function meanAbsDiffBytes(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return a.length ? sum / a.length : 0;
}

function inspectJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { ok: false, reason: "Missing JPEG SOI marker (FF D8)" };
  }
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return { ok: false, reason: "Missing JPEG EOI marker (FF D9)" };
  }
  let subsampling = "unknown";
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda) break; // SOS
    if (marker === 0xc2) {
      return { ok: false, reason: "Progressive JPEG (FF C2) not supported by JPEGDEC" };
    }
    const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xc0 && segLen >= 11 && i + 2 + segLen <= bytes.length) {
      const comps = bytes[i + 9];
      if (comps >= 1) {
        const hv = bytes[i + 11]; // Y sampling factor
        if (hv === 0x22) subsampling = "4:2:0";
        else if (hv === 0x21) subsampling = "4:2:2";
        else if (hv === 0x11) subsampling = "4:4:4";
      }
    }
    i += 2 + segLen;
  }
  return { ok: true, subsampling };
}

function pushHexRows(chunks, bytes, perLine, indent) {
  for (let i = 0; i < bytes.length; i += perLine) {
    const end = Math.min(i + perLine, bytes.length);
    let line = indent;
    for (let j = i; j < end; j++) line += HEX[bytes[j]] + ",";
    chunks.push(line + "\n");
  }
}

function pushNumRows(chunks, arr, perLine, indent) {
  for (let i = 0; i < arr.length; i += perLine) {
    const end = Math.min(i + perLine, arr.length);
    chunks.push(indent + arr.slice(i, end).join(",") + ",\n");
  }
}

function formatNameLabel(encoding, endian) {
  if (encoding === "mjpeg_dedup") return "Baseline MJPEG — Deduplicated (JPEGDEC)";
  if (encoding === "mono_msb") return "1-bit Horizontal MSB-First (Adafruit drawBitmap)";
  if (encoding === "mono_lsb") return "1-bit Horizontal LSB-First / XBM (U8g2 drawXBMP)";
  if (encoding === "mono_vert") return "1-bit Vertical Page-Addressed (SSD1306/SH1106 GDDRAM)";
  if (encoding === "gray4_dedup") return "4-bit Packed Grayscale (2 px/byte, high nibble first)";
  if (encoding === "rgb565") return `Raw RGB565 (${endian === "le" ? "Little-Endian" : "Big-Endian"})`;
  return encoding;
}

self.onmessage = function (e) {
  const { cmd, reqId, payload } = e.data;
  try {

  if (cmd === "preview") {
    const { rgba, width, height, encoding, thresh, invert, dither } = payload;
    const u8 = new Uint8Array(rgba);
    if (encoding === "mono_msb" || encoding === "mono_lsb" || encoding === "mono_vert") {
      const bits = binarize(u8, width, height, thresh, invert, dither);
      self.postMessage({ cmd: "previewDone", reqId, width, height, bits }, [bits.buffer]);
    } else if (encoding === "gray4_dedup") {
      const g = packGray4(u8, width, height, invert);
      self.postMessage({ cmd: "previewDone", reqId, width, height, gray4: g }, [g.buffer]);
    } else {
      self.postMessage({ cmd: "previewDone", reqId, width, height, passthrough: true });
    }
    return;
  }

  if (cmd === "assemble") {
    const {
      meta, // displayLabel, controller, quirks, width, height, fps, bus, encoding, monoExportStyle, jpegQ, thresh, invert, dither, endian, enableDedup, dedupThresh
      uniqueBytesList, // Array<Uint8Array>
      frameMap, // Array<number>
      jpegSubsampling
    } = payload;

    const totalFrames = frameMap.length;
    const uniqueCount = uniqueBytesList.length;
    const offsets = [];
    const lengths = [];
    let totalBytes = 0;

    for (let i = 0; i < uniqueCount; i++) {
      offsets.push(totalBytes);
      lengths.push(uniqueBytesList[i].length);
      totalBytes += uniqueBytesList[i].length;
    }

    const durationSec = (totalFrames / meta.fps).toFixed(2);
    const fmtLabel = formatNameLabel(meta.encoding, meta.endian);
    const isMonoPlain =
      (meta.encoding === "mono_msb" || meta.encoding === "mono_lsb" || meta.encoding === "mono_vert") &&
      meta.monoExportStyle === "plain_array";

    const headerLines = [
      "#pragma once\n",
      "#include <Arduino.h>\n\n",
      `// Generated by Video2CPP / ESP32 Video2H (https://pokemonarmy360.github.io/esp32-video2h/)\n`,
      ...(meta.boardLabel ? [`// Board     : ${meta.boardLabel}${meta.boardMem ? " (" + meta.boardMem + ")" : ""}\n`] : []),
      `// Display   : ${meta.displayLabel} (${meta.controller})\n`,
      `// Resolution: ${meta.width}x${meta.height} @ ${meta.fps} FPS (${durationSec}s, bus hint: ${meta.bus.toUpperCase()})\n`,
      `// Encoding  : ${fmtLabel}\n`,
    ];

    if (meta.encoding === "mjpeg_dedup") {
      headerLines.push(`// Settings  : JPEG q=${meta.jpegQ}${jpegSubsampling ? " (" + jpegSubsampling + ")" : ""}, dedup=${meta.enableDedup ? meta.dedupThresh : "off"}\n`);
    } else if (meta.encoding.startsWith("mono_")) {
      headerLines.push(`// Settings  : thresh=${meta.thresh}, invert=${meta.invert ? "ON" : "OFF"}, dither=${meta.dither}, dedup=${meta.enableDedup ? meta.dedupThresh : "off"}\n`);
    } else if (meta.encoding === "gray4_dedup") {
      headerLines.push(`// Settings  : 16 shades, invert=${meta.invert ? "ON" : "OFF"}, dedup=${meta.enableDedup ? meta.dedupThresh : "off"}\n`);
    }

    headerLines.push(`// Timeline  : ${totalFrames} frames -> ${uniqueCount} unique (${totalBytes.toLocaleString("en-US")} bytes / ${(totalBytes / 1048576).toFixed(2)} MB flash)\n`);
    if (meta.quirks) {
      headerLines.push(`// NOTE      : ${meta.quirks}\n`);
    }
    headerLines.push("\n");

    const safeFps = Math.max(1, Math.round(meta.fps));
    const frameMs = Math.max(1, Math.round(1000 / Math.max(0.1, meta.fps)));
    headerLines.push(`const uint16_t VIDEO_WIDTH        = ${meta.width};\n`);
    headerLines.push(`const uint16_t VIDEO_HEIGHT       = ${meta.height};\n`);
    headerLines.push(`const uint16_t VIDEO_FPS          = ${safeFps};\n`);
    headerLines.push(`const uint32_t VIDEO_FRAME_MS     = ${frameMs}; // exact frame interval (${meta.fps} FPS)\n`);

    const chunks = [headerLines.join("")];

    if (isMonoPlain) {
      // Classic image2cpp-style epd_bitmap_allArray[] for drop-in OLED sketches
      chunks.push(`const uint16_t epd_bitmap_allArray_LEN = ${totalFrames};\n\n`);
      const names = [];
      for (let i = 0; i < totalFrames; i++) {
        const ui = frameMap[i];
        const fname = `epd_bitmap_${String(i).padStart(4, "0")}`;
        names.push(fname);
        chunks.push(`const unsigned char ${fname}[] PROGMEM = {\n`);
        pushHexRows(chunks, uniqueBytesList[ui], 16, "  ");
        chunks.push("};\n\n");
      }
      chunks.push(`const unsigned char* const epd_bitmap_allArray[epd_bitmap_allArray_LEN] PROGMEM = {\n`);
      for (let i = 0; i < names.length; i += 8) {
        chunks.push("  " + names.slice(i, i + 8).join(", ") + ",\n");
      }
      chunks.push("};\n");
      const text = chunks.join("");
      const plainBytes = totalFrames * (uniqueBytesList[0]?.length || 0);
      self.postMessage({
        cmd: "assembleDone",
        reqId,
        text,
        binaryBytes: plainBytes,
        textBytes: text.length,
        totalFrames,
        uniqueCount: totalFrames,
        subsampling: null
      });
      return;
    }

    // Standard compact deduplicated format (100% compatible with love-me-not-esp32-tft.ino!)
    chunks.push(`const uint16_t VIDEO_UNIQUE_COUNT = ${uniqueCount};\n`);
    chunks.push(`const uint16_t VIDEO_TIMELINE_LEN = ${totalFrames};\n\n`);

    chunks.push("const uint16_t FRAME_MAP[VIDEO_TIMELINE_LEN] PROGMEM = {\n");
    pushNumRows(chunks, frameMap, 20, "  ");
    chunks.push("};\n\n");

    chunks.push("const uint32_t FRAME_OFFSETS[VIDEO_UNIQUE_COUNT] PROGMEM = {\n");
    pushNumRows(chunks, offsets, 12, "  ");
    chunks.push("};\n\n");

    chunks.push("const uint32_t FRAME_LENGTHS[VIDEO_UNIQUE_COUNT] PROGMEM = {\n");
    pushNumRows(chunks, lengths, 12, "  ");
    chunks.push("};\n\n");

    chunks.push(`const uint8_t VIDEO_DATA[${totalBytes}] PROGMEM = {\n`);
    let combined = new Uint8Array(totalBytes);
    let pos = 0;
    for (let i = 0; i < uniqueCount; i++) {
      combined.set(uniqueBytesList[i], pos);
      pos += uniqueBytesList[i].length;
    }
    pushHexRows(chunks, combined, 32, "");
    chunks.push("};\n");

    const text = chunks.join("");
    self.postMessage({
      cmd: "assembleDone",
      reqId,
      text,
      binaryBytes: totalBytes,
      textBytes: text.length,
      totalFrames,
      uniqueCount,
      subsampling: jpegSubsampling || null
    });
    return;
  }

  if (cmd === "encodeFrame") {
    const { rgba, width, height, encoding, thresh, invert, dither, endian } = payload;
    const u8 = new Uint8Array(rgba);
    let bytes;
    if (encoding === "mono_msb" || encoding === "mono_lsb" || encoding === "mono_vert") {
      bytes = packMono(binarize(u8, width, height, thresh, invert, dither), width, height, encoding);
    } else if (encoding === "gray4_dedup") {
      bytes = packGray4(u8, width, height, invert);
    } else if (encoding === "rgb565") {
      bytes = packRgb565(u8, width, height, endian);
    }
    self.postMessage({ cmd: "encodeFrameDone", reqId, bytes }, [bytes.buffer]);
    return;
  }

  if (cmd === "checkJpeg") {
    const bytes = new Uint8Array(payload.bytes);
    self.postMessage({ cmd: "checkJpegDone", reqId, result: inspectJpeg(bytes) });
    return;
  }

  if (cmd === "diff") {
    const a = new Uint8Array(payload.a);
    const b = new Uint8Array(payload.b);
    const diff = payload.mode === "bytes" ? meanAbsDiffBytes(a, b) : meanAbsDiffRgb(a, b);
    self.postMessage({ cmd: "diffDone", reqId, diff });
  }
  } catch (err) {
    self.postMessage({ cmd: "error", reqId, message: err && err.message ? err.message : String(err) });
  }
};
