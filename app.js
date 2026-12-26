/* ESP32 Video2H — Client-side MP4 / WebM / MOV / GIF to video_data.h converter */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // Worker helper (Promise-based queue, sequential ops)
  const worker = new Worker("worker.js");
  const pendingResolvers = {};
  worker.onmessage = (e) => {
    const { cmd } = e.data;
    if (cmd === "previewDone" && pendingResolvers.preview) {
      pendingResolvers.preview(e.data);
      pendingResolvers.preview = null;
    } else if (cmd === "encodeFrameDone" && pendingResolvers.encodeFrame) {
      pendingResolvers.encodeFrame(e.data.bytes);
      pendingResolvers.encodeFrame = null;
    } else if (cmd === "assembleDone" && pendingResolvers.assemble) {
      pendingResolvers.assemble(e.data);
      pendingResolvers.assemble = null;
    } else if (cmd === "checkJpegDone" && pendingResolvers.checkJpeg) {
      pendingResolvers.checkJpeg(e.data.result);
      pendingResolvers.checkJpeg = null;
    } else if (cmd === "diffDone" && pendingResolvers.diff) {
      pendingResolvers.diff(e.data.diff);
      pendingResolvers.diff = null;
    }
  };

  function runWorker(waitKey, msg, transfers) {
    return new Promise((resolve) => {
      pendingResolvers[waitKey] = resolve;
      worker.postMessage(msg, transfers || []);
    });
  }

  // State
  let registry = [];
  let activeDisplay = null;
  let sourceKind = null; // "video" | "gif"
  let videoEl = null;
  let videoUrl = null;
  let gifFrames = null; // Array<{ canvas, delayMs }>
  let gifDuration = 0;
  let sourceW = 0;
  let sourceH = 0;
  let sourceDuration = 0;
  let previewPlaying = false;
  let previewTimer = null;
  let previewRaf = null;
  let lastExportBlob = null;
  let lastBinBytes = 0;
  let exportCancelled = false;
  let isExporting = false;
  let oledTint = "white";
  let lastPreviewSeq = 0;

  const isFirefox = /Firefox\//i.test(navigator.userAgent);

  // Offscreen work canvas
  const workCanvas = document.createElement("canvas");
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  const previewCanvas = $("previewCanvas");
  const previewCtx = previewCanvas.getContext("2d", { willReadFrequently: true });

  // Encoding options per category
  const ENCODINGS = {
    mono_oled: [
      { value: "mono_msb", label: "1-bit Horizontal MSB (Adafruit GFX / SSD1306 / SH110X)" },
      { value: "mono_lsb", label: "1-bit Horizontal LSB / XBM (U8g2 drawXBMP)" },
      { value: "mono_vert", label: "1-bit Vertical Pages (Raw SSD1306/SH1106 GDDRAM)" }
    ],
    gray_color_oled: [
      { value: "gray4_dedup", label: "4-bit Packed Grayscale — Deduplicated (SSD1327/1322)" },
      { value: "mjpeg_dedup", label: "Baseline MJPEG — Deduplicated (Color OLED / JPEGDEC)" },
      { value: "rgb565", label: "Raw RGB565 (tiny loops only — huge flash!)" }
    ],
    color_tft: [
      { value: "mjpeg_dedup", label: "Baseline MJPEG — Deduplicated (JPEGDEC · drop-in love-me-not)" },
      { value: "rgb565", label: "Raw RGB565 (tiny icons/loops only — huge flash!)" }
    ],
    epaper: [
      { value: "mono_msb", label: "1-bit Horizontal MSB (GxEPD2 drawBitmap)" },
      { value: "mono_lsb", label: "1-bit Horizontal LSB / XBM (U8g2)" }
    ]
  };

  function getSelectedCategory() {
    const el = document.querySelector('input[name="category"]:checked');
    return el ? el.value : "color_tft";
  }

  function setSelectedCategory(cat) {
    const el = document.querySelector(`input[name="category"][value="${cat}"]`);
    if (el) el.checked = true;
  }

  function populateEncodings(cat, preferred) {
    const sel = $("encodingSelect");
    const list = ENCODINGS[cat] || ENCODINGS.color_tft;
    sel.innerHTML = "";
    for (const item of list) {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.label;
      sel.appendChild(opt);
    }
    if (preferred && list.some((x) => x.value === preferred)) sel.value = preferred;
    updateAdaptiveControls();
  }

  function populateDisplays(cat, preferredId) {
    const sel = $("displaySelect");
    sel.innerHTML = "";
    const filtered = registry.filter((d) => d.category === cat);
    const groups = new Map();
    for (const d of filtered) {
      const tier = d.tier || "Displays";
      if (!groups.has(tier)) groups.set(tier, []);
      groups.get(tier).push(d);
    }
    for (const [tier, items] of groups.entries()) {
      const og = document.createElement("optgroup");
      og.label = tier;
      for (const d of items) {
        const opt = document.createElement("option");
        opt.value = d.id;
        opt.textContent = d.label;
        og.appendChild(opt);
      }
      sel.appendChild(og);
    }
    if (filtered.length > 0) {
      const target = filtered.find((d) => d.id === preferredId) || filtered.find((d) => d.id === "ili9341_320x240") || filtered.find((d) => d.id === "sh1106_128x64") || filtered[0];
      sel.value = target.id;
      applyDisplay(target);
    }
  }

  function applyDisplay(d) {
    activeDisplay = d;
    $("outWidth").value = d.width;
    $("outHeight").value = d.height;
    const busSel = $("busSelect");
    busSel.innerHTML = "";
    const buses = d.buses && d.buses.length ? d.buses : ["spi", "i2c"];
    for (const b of buses) {
      const opt = document.createElement("option");
      opt.value = b;
      opt.textContent = b.toUpperCase();
      busSel.appendChild(opt);
    }
    busSel.value = buses[0];

    const recFps = (d.recommended_fps && d.recommended_fps[busSel.value]) || (d.category === "epaper" ? 1 : 30);
    $("fpsInput").value = Math.min(30, Math.max(0.5, recFps));
    $("fpsVal").textContent = $("fpsInput").value;
    updateFpsHint();

    $("bezelFrame").dataset.shape = d.shape || "rect";
    $("quirkNote").textContent = d.quirks ? `${d.controller}: ${d.quirks}` : `Controller: ${d.controller}`;
    $("previewDimLabel").textContent = `${d.width}×${d.height}`;

    if (d.category === "mono_oled") {
      $("monoInvert").checked = true;
      $("ditherSelect").value = "none";
      $("bgFill").value = "#ffffff";
    } else if (d.category === "epaper") {
      $("monoInvert").checked = false;
      $("ditherSelect").value = "fs";
      $("bgFill").value = "#ffffff";
    } else {
      $("bgFill").value = "#000000";
    }

    populateEncodings(d.category, d.default_encoding);
    resizeCanvases();
    schedulePreview();
  }

  function updateFpsHint() {
    const bus = $("busSelect").value || "spi";
    const rec = activeDisplay && activeDisplay.recommended_fps && activeDisplay.recommended_fps[bus];
    if (rec) $("fpsRecHint").textContent = `Rec (${bus.toUpperCase()}): ≤ ${rec} FPS`;
    else $("fpsRecHint").textContent = bus === "i2c" ? "Rec (I2C): ≤ 20 FPS" : "Rec (SPI): ≤ 30 FPS";
  }

  function updateAdaptiveControls() {
    const enc = $("encodingSelect").value;
    const isMono = enc.startsWith("mono_");
    const isGray = enc === "gray4_dedup";
    const isColor = enc === "mjpeg_dedup" || enc === "rgb565";

    $("colorControls").hidden = !isColor;
    $("monoControls").hidden = !(isMono || isGray);
    $("monoStyleWrap").hidden = !isMono;
    $("threshWrap").hidden = !isMono;
    $("rgbEndianWrap").hidden = enc !== "rgb565";
    $("oledTintRow").hidden = !isMono;
    $("jpegQuality").closest(".field").hidden = enc !== "mjpeg_dedup";
    $("enableSharpen").closest(".check-row").hidden = enc !== "mjpeg_dedup";
    $("ffWarning").hidden = !(enc === "mjpeg_dedup" && isFirefox && Number($("jpegQuality").value) >= 90);

    const fmtNames = {
      mjpeg_dedup: "MJPEG",
      mono_msb: "1-bit MSB",
      mono_lsb: "1-bit XBM",
      mono_vert: "1-bit Vert",
      gray4_dedup: "4-bit Gray",
      rgb565: "RGB565"
    };
    $("statFormat").textContent = fmtNames[enc] || enc;
    updateSnippetModal();
  }

  function resizeCanvases() {
    const w = clampInt($("outWidth").value, 16, 800, 320);
    const h = clampInt($("outHeight").value, 16, 600, 240);
    workCanvas.width = w;
    workCanvas.height = h;
    previewCanvas.width = w;
    previewCanvas.height = h;
    $("previewDimLabel").textContent = `${w}×${h}`;
  }

  function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function formatBytes(b) {
    if (b >= 1048576) return `${(b / 1048576).toFixed(2)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${b} B`;
  }

  // Draw aspect-ratio-preserving frame onto workCtx (NEVER stretches)
  function drawFitted(drawable, srcW, srcH, targetW, targetH, fitMode, bgFill) {
    workCtx.save();
    workCtx.fillStyle = bgFill;
    workCtx.fillRect(0, 0, targetW, targetH);
    workCtx.imageSmoothingEnabled = true;
    workCtx.imageSmoothingQuality = "high";

    const scale = fitMode === "crop"
      ? Math.max(targetW / srcW, targetH / srcH)
      : Math.min(targetW / srcW, targetH / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    const dx = (targetW - dw) / 2;
    const dy = (targetH - dh) / 2;
    workCtx.drawImage(drawable, 0, 0, srcW, srcH, dx, dy, dw, dh);
    workCtx.restore();
    return { dw: Math.round(dw), dh: Math.round(dh), dx: Math.round(dx), dy: Math.round(dy) };
  }

  function applySharpen(imgData, amount) {
    const { width: w, height: h, data: src } = imgData;
    const out = new Uint8ClampedArray(src);
    const k = amount;
    const c = 1 + 4 * k;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const val =
            src[i + ch] * c -
            (src[i - 4 + ch] + src[i + 4 + ch] + src[i - w * 4 + ch] + src[i + w * 4 + ch]) * k;
          out[i + ch] = val < 0 ? 0 : val > 255 ? 255 : val;
        }
      }
    }
    return new ImageData(out, w, h);
  }

  function showAlert(id, msg, kind) {
    const el = $(id);
    if (!msg) { el.hidden = true; return; }
    el.textContent = msg;
    el.className = "alert" + (kind ? ` alert-${kind}` : "");
    el.hidden = false;
  }

  function resetSource() {
    stopPreviewPlay();
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; }
    videoEl = null;
    gifFrames = null;
    sourceKind = null;
    sourceW = 0;
    sourceH = 0;
    sourceDuration = 0;
    lastExportBlob = null;
    $("btnDownloadAgain").disabled = true;
    $("btnConvert").disabled = true;
    $("btnPrevPlay").disabled = true;
    $("scrubRange").disabled = true;
    $("trimBox").hidden = true;
    showAlert("sourceError", "");
    showAlert("exportAlert", "");
  }

  async function loadGif(file) {
    const buf = await file.arrayBuffer();
    if ("ImageDecoder" in window) {
      try {
        const supported = await ImageDecoder.isTypeSupported("image/gif");
        if (supported) {
          const decoder = new ImageDecoder({ data: buf, type: "image/gif" });
          await decoder.tracks.ready;
          const track = decoder.tracks.selectedTrack;
          const count = Math.min(track.frameCount || 1, 900);
          const frames = [];
          let totalMs = 0;
          for (let i = 0; i < count; i++) {
            const res = await decoder.decode({ frameIndex: i });
            const vf = res.image;
            const c = document.createElement("canvas");
            c.width = vf.displayWidth;
            c.height = vf.displayHeight;
            c.getContext("2d").drawImage(vf, 0, 0);
            const delayMs = vf.duration ? Math.max(20, vf.duration / 1000) : 100;
            vf.close();
            frames.push({ canvas: c, delayMs, startMs: totalMs });
            totalMs += delayMs;
          }
          decoder.close();
          if (frames.length > 0) {
            return { frames, width: frames[0].canvas.width, height: frames[0].canvas.height, duration: totalMs / 1000 };
          }
        }
      } catch (_) {}
    }

    const mod = await import("https://esm.sh/gifuct-js@2.1.2");
    const gif = mod.parseGIF(buf);
    const rawFrames = mod.decompressFrames(gif, true);
    if (!rawFrames.length) throw new Error("No frames found inside GIF.");
    const gw = gif.lsd.width;
    const gh = gif.lsd.height;
    const comp = document.createElement("canvas");
    comp.width = gw; comp.height = gh;
    const compCtx = comp.getContext("2d");
    const patch = document.createElement("canvas");
    const patchCtx = patch.getContext("2d");
    const frames = [];
    let totalMs = 0;
    for (const f of rawFrames.slice(0, 900)) {
      if (f.disposalType === 2) compCtx.clearRect(f.dims.left, f.dims.top, f.dims.width, f.dims.height);
      patch.width = f.dims.width;
      patch.height = f.dims.height;
      const img = new ImageData(new Uint8ClampedArray(f.patch), f.dims.width, f.dims.height);
      patchCtx.putImageData(img, 0, 0);
      compCtx.drawImage(patch, f.dims.left, f.dims.top);
      const snap = document.createElement("canvas");
      snap.width = gw; snap.height = gh;
      snap.getContext("2d").drawImage(comp, 0, 0);
      const delayMs = Math.max(20, f.delay || 100);
      frames.push({ canvas: snap, delayMs, startMs: totalMs });
      totalMs += delayMs;
    }
    return { frames, width: gw, height: gh, duration: totalMs / 1000 };
  }

  function findGifFrameAt(sec) {
    if (!gifFrames || !gifFrames.length) return null;
    const ms = Math.max(0, sec * 1000);
    for (let i = gifFrames.length - 1; i >= 0; i--) {
      if (ms >= gifFrames[i].startMs) return gifFrames[i].canvas;
    }
    return gifFrames[0].canvas;
  }

  async function handleFile(file) {
    if (!file) return;
    resetSource();
    $("dropTitle").textContent = file.name;
    $("sourceMeta").textContent = "Loading…";

    const isGif = file.type === "image/gif" || /\.gif$/i.test(file.name);
    try {
      if (isGif) {
        const g = await loadGif(file);
        sourceKind = "gif";
        gifFrames = g.frames;
        gifDuration = g.duration;
        sourceW = g.width;
        sourceH = g.height;
        sourceDuration = Math.max(0.1, g.duration);
        $("sourceMeta").textContent = `${sourceW}×${sourceH} · ${g.frames.length} GIF frames · ${sourceDuration.toFixed(2)}s`;
      } else {
        const v = document.createElement("video");
        v.muted = true;
        v.playsInline = true;
        v.preload = "auto";
        videoUrl = URL.createObjectURL(file);
        v.src = videoUrl;
        await new Promise((resolve, reject) => {
          v.onloadedmetadata = () => resolve();
          v.onerror = () => reject(new Error("Browser could not decode this video codec (try H.264 MP4, WebM, MOV, or GIF)."));
        });
        videoEl = v;
        sourceKind = "video";
        sourceW = v.videoWidth;
        sourceH = v.videoHeight;
        sourceDuration = Math.max(0.1, v.duration || 0.1);
        $("sourceMeta").textContent = `${sourceW}×${sourceH} · ${sourceDuration.toFixed(2)}s`;
        await seekVideo(0);
      }

      const dur = Number(sourceDuration.toFixed(2));
      $("trimStart").max = dur;
      $("trimStart").value = 0;
      $("trimEnd").max = dur;
      $("trimEnd").value = Math.min(dur, 15).toFixed(1);
      if (dur <= 15) $("trimEnd").value = dur;
      $("trimStartVal").textContent = `${Number($("trimStart").value).toFixed(1)}s`;
      $("trimEndVal").textContent = `${Number($("trimEnd").value).toFixed(1)}s`;
      $("trimBox").hidden = false;

      $("scrubRange").min = 0;
      $("scrubRange").max = dur;
      $("scrubRange").value = 0;
      $("scrubRange").disabled = false;
      $("scrubTime").textContent = "0.0s";
      $("btnPrevPlay").disabled = false;
      $("btnConvert").disabled = false;

      if (dur > 20) {
        showAlert("sourceError", "Tip: this clip is longer than 20s — trim Start/End to 5–15s so it fits ESP32 flash nicely.", "warn");
      }
      $("previewNote").textContent = "Live preview of the exact processed pixels that go into video_data.h.";
      await renderPreviewAt(0);
    } catch (err) {
      $("sourceMeta").textContent = "Load failed";
      $("dropTitle").textContent = "Drop MP4 / WebM / MOV / GIF here";
      showAlert("sourceError", err.message || String(err), "error");
    }
  }

  function seekVideo(sec) {
    if (!videoEl) return Promise.resolve();
    const clamped = Math.max(0, Math.min(sourceDuration - 0.001, sec));
    if (Math.abs(videoEl.currentTime - clamped) < 0.002 && videoEl.readyState >= 2) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        videoEl.removeEventListener("seeked", done);
        resolve();
      };
      videoEl.addEventListener("seeked", done);
      videoEl.currentTime = clamped;
    });
  }

  function tintColors() {
    if (oledTint === "blue") return { on: [58, 160, 255], off: [3, 7, 15], top: null };
    if (oledTint === "cyan") return { on: [92, 242, 255], off: [3, 12, 14], top: null };
    if (oledTint === "yb") return { on: [58, 160, 255], off: [4, 7, 12], top: [255, 216, 59] };
    return { on: [248, 250, 252], off: [6, 7, 10], top: null };
  }

  async function renderPreviewAt(sec) {
    if (!sourceKind) return;
    const seq = ++lastPreviewSeq;
    const w = workCanvas.width;
    const h = workCanvas.height;
    const fitMode = $("fitMode").value;
    const bgFill = $("bgFill").value;
    const enc = $("encodingSelect").value;

    let fitInfo;
    if (sourceKind === "video") {
      await seekVideo(sec);
      if (seq !== lastPreviewSeq) return;
      fitInfo = drawFitted(videoEl, sourceW, sourceH, w, h, fitMode, bgFill);
    } else {
      const frame = findGifFrameAt(sec);
      if (!frame) return;
      fitInfo = drawFitted(frame, sourceW, sourceH, w, h, fitMode, bgFill);
    }
    if (fitInfo) {
      $("previewNote").textContent = fitMode === "crop"
        ? `No stretch · cropped to fill ${w}×${h} from ${sourceW}×${sourceH}.`
        : `No stretch · active image ${fitInfo.dw}×${fitInfo.dh} centered inside ${w}×${h} (from ${sourceW}×${sourceH}).`;
    }

    let imgData = workCtx.getImageData(0, 0, w, h);
    if (enc === "mjpeg_dedup" && $("enableSharpen").checked) {
      imgData = applySharpen(imgData, 0.2);
      workCtx.putImageData(imgData, 0, 0);
    }

    if (enc.startsWith("mono_") || enc === "gray4_dedup") {
      const copy = new Uint8Array(imgData.data);
      const res = await runWorker("preview", {
        cmd: "preview",
        payload: {
          rgba: copy.buffer,
          width: w,
          height: h,
          encoding: enc,
          thresh: Number($("monoThresh").value),
          invert: $("monoInvert").checked,
          dither: $("ditherSelect").value,
          endian: $("rgbEndian").value
        }
      }, [copy.buffer]);
      if (seq !== lastPreviewSeq) return;

      const out = previewCtx.createImageData(w, h);
      const d = out.data;
      if (res.bits) {
        const tc = tintColors();
        const yellowCutoff = Math.floor(h * 0.25);
        for (let y = 0; y < h; y++) {
          const onCol = tc.top && y < yellowCutoff ? tc.top : tc.on;
          for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const p = idx * 4;
            const c = res.bits[idx] ? onCol : tc.off;
            d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; d[p + 3] = 255;
          }
        }
      } else if (res.gray4) {
        const rowBytes = Math.ceil(w / 2);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const bi = y * rowBytes + (x >> 1);
            const q = (x & 1) === 0 ? (res.gray4[bi] >> 4) & 15 : res.gray4[bi] & 15;
            const v = q * 17;
            const p = (y * w + x) * 4;
            d[p] = v; d[p + 1] = v; d[p + 2] = v; d[p + 3] = 255;
          }
        }
      }
      previewCtx.putImageData(out, 0, 0);
    } else {
      previewCtx.drawImage(workCanvas, 0, 0);
    }
  }

  let previewDebounce = null;
  function schedulePreview() {
    clearTimeout(previewDebounce);
    previewDebounce = setTimeout(() => {
      if (sourceKind) renderPreviewAt(Number($("scrubRange").value));
    }, 60);
  }

  function stopPreviewPlay() {
    previewPlaying = false;
    clearTimeout(previewTimer);
    cancelAnimationFrame(previewRaf);
    $("btnPrevPlay").textContent = "Play";
  }

  function togglePreviewPlay() {
    if (!sourceKind) return;
    if (previewPlaying) { stopPreviewPlay(); return; }
    previewPlaying = true;
    $("btnPrevPlay").textContent = "Pause";
    const startT = Number($("trimStart").value);
    const endT = Math.max(startT + 0.1, Number($("trimEnd").value));
    let cur = Number($("scrubRange").value);
    if (cur < startT || cur >= endT) cur = startT;
    const fps = Math.max(0.5, Number($("fpsInput").value));
    const step = 1 / Math.min(fps, 15);

    const tick = async () => {
      if (!previewPlaying) return;
      $("scrubRange").value = cur.toFixed(2);
      $("scrubTime").textContent = `${cur.toFixed(1)}s`;
      await renderPreviewAt(cur);
      cur += step;
      if (cur > endT) cur = startT;
      previewTimer = setTimeout(tick, Math.max(40, step * 1000));
    };
    tick();
  }

  function canvasToJpegBytes(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) return reject(new Error("canvas.toBlob returned null"));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/jpeg", quality);
    });
  }

  async function convertAndExport() {
    if (!sourceKind || isExporting) return;
    stopPreviewPlay();
    isExporting = true;
    exportCancelled = false;
    $("btnConvert").disabled = true;
    $("btnCancel").hidden = false;
    $("exportProgressWrap").hidden = false;
    showAlert("exportAlert", "");

    const w = workCanvas.width;
    const h = workCanvas.height;
    const startSec = Number($("trimStart").value);
    const endSec = Math.max(startSec + 0.1, Number($("trimEnd").value));
    const duration = endSec - startSec;
    const fps = Math.max(0.5, Number($("fpsInput").value));
    const totalFrames = Math.max(1, Math.round(duration * fps));

    if (totalFrames > 900) {
      isExporting = false;
      $("btnConvert").disabled = false;
      $("btnCancel").hidden = true;
      $("exportProgressWrap").hidden = true;
      showAlert("exportAlert", `That's ${totalFrames} frames (limit is 900). Trim the clip or lower Output FPS first.`, "error");
      return;
    }

    const enc = $("encodingSelect").value;
    const fitMode = $("fitMode").value;
    const bgFill = $("bgFill").value;
    const enableDedup = $("enableDedup").checked;
    const dedupThresh = Number($("dedupThresh").value);
    const jpegQ = Number($("jpegQuality").value);
    const sharpen = $("enableSharpen").checked;
    const thresh = Number($("monoThresh").value);
    const invert = $("monoInvert").checked;
    const dither = $("ditherSelect").value;
    const endian = $("rgbEndian").value;
    const monoExportStyle = $("monoExportStyle").value;

    const uniqueBytesList = [];
    const frameMap = [];
    let lastRgba = null;
    let detectedSubsampling = null;

    try {
      for (let i = 0; i < totalFrames; i++) {
        if (exportCancelled) throw new Error("Export cancelled.");
        const t = Math.min(endSec, startSec + i / fps);
        $("exportProgressLabel").textContent = `Processing frame ${i + 1} / ${totalFrames} (${t.toFixed(2)}s)…`;
        $("exportProgress").value = Math.round(((i + 1) / totalFrames) * 90);

        if (sourceKind === "video") {
          await seekVideo(t);
          drawFitted(videoEl, sourceW, sourceH, w, h, fitMode, bgFill);
        } else {
          const gf = findGifFrameAt(t);
          drawFitted(gf, sourceW, sourceH, w, h, fitMode, bgFill);
        }

        let imgData = workCtx.getImageData(0, 0, w, h);
        if (enc === "mjpeg_dedup" && sharpen) {
          imgData = applySharpen(imgData, 0.2);
          workCtx.putImageData(imgData, 0, 0);
        }

        const currRgba = new Uint8Array(imgData.data);
        let isNew = true;
        if (enableDedup && lastRgba) {
          const diff = await runWorker("diff", { cmd: "diff", payload: { a: currRgba, b: lastRgba, mode: "rgb" } });
          if (diff <= dedupThresh) isNew = false;
        }

        if (isNew) {
          let bytes;
          if (enc === "mjpeg_dedup") {
            bytes = await canvasToJpegBytes(workCanvas, jpegQ / 100);
            const check = await runWorker("checkJpeg", { cmd: "checkJpeg", payload: { bytes } });
            if (!check.ok) throw new Error(`Frame ${i}: ${check.reason}`);
            if (!detectedSubsampling && check.subsampling) detectedSubsampling = check.subsampling;
            uniqueBytesList.push(bytes);
            lastRgba = currRgba;
          } else {
            const copy = new Uint8Array(currRgba);
            bytes = await runWorker("encodeFrame", {
              cmd: "encodeFrame",
              payload: { rgba: copy.buffer, width: w, height: h, encoding: enc, thresh, invert, dither, endian }
            }, [copy.buffer]);
            const prevBytes = uniqueBytesList.length ? uniqueBytesList[uniqueBytesList.length - 1] : null;
            let sameAsPrev = false;
            if (enableDedup && prevBytes && prevBytes.length === bytes.length) {
              sameAsPrev = true;
              for (let k = 0; k < bytes.length; k++) {
                if (prevBytes[k] !== bytes[k]) { sameAsPrev = false; break; }
              }
            }
            if (!sameAsPrev) {
              uniqueBytesList.push(bytes);
            }
            lastRgba = currRgba;
          }
        }
        frameMap.push(uniqueBytesList.length - 1);
      }

      $("exportProgressLabel").textContent = "Assembling video_data.h…";
      $("exportProgress").value = 95;

      const res = await runWorker("assemble", {
        cmd: "assemble",
        payload: {
          meta: {
            displayLabel: activeDisplay ? activeDisplay.label : "Custom",
            controller: activeDisplay ? activeDisplay.controller : "Custom",
            quirks: activeDisplay ? activeDisplay.quirks : "",
            width: w,
            height: h,
            fps,
            bus: $("busSelect").value,
            encoding: enc,
            monoExportStyle,
            jpegQ,
            thresh,
            invert,
            dither,
            endian,
            enableDedup,
            dedupThresh
          },
          uniqueBytesList,
          frameMap,
          jpegSubsampling: detectedSubsampling
        }
      });

      lastExportBlob = new Blob([res.text], { type: "text/x-chdr;charset=utf-8" });
      lastBinBytes = res.binaryBytes;
      $("statBin").textContent = formatBytes(res.binaryBytes);
      $("statText").textContent = formatBytes(res.textBytes);
      $("statFrames").textContent = `${res.totalFrames} → ${res.uniqueCount}`;
      if (enc === "mjpeg_dedup" && res.subsampling) {
        $("statFormat").textContent = `MJPEG (${res.subsampling})`;
      }

      updateFlashMeter(res.binaryBytes);
      $("btnDownloadAgain").disabled = false;
      triggerDownload(lastExportBlob, "video_data.h");
      $("exportProgress").value = 100;
      $("exportProgressLabel").textContent = "Done!";
      showAlert("exportAlert", `Exported video_data.h (${formatBytes(res.binaryBytes)} flash binary, ${res.totalFrames}→${res.uniqueCount} frames).`, "ok");
    } catch (err) {
      showAlert("exportAlert", err.message || String(err), "error");
    } finally {
      isExporting = false;
      $("btnConvert").disabled = !sourceKind;
      $("btnCancel").hidden = true;
    }
  }

  function updateFlashMeter(binaryBytes) {
    const appSlot = Number($("partitionSelect").value);
    const coreReserve = 420000;
    const available = Math.max(100000, appSlot - coreReserve);
    const pct = Math.min(100, Math.round((binaryBytes / available) * 100));
    $("flashMeter").value = pct;
    const ok = binaryBytes <= available;
    $("flashStatus").textContent = ok
      ? `✅ Fits comfortably (~${pct}% of usable ${formatBytes(available)} inside ${formatBytes(appSlot)} app slot).`
      : `⚠️ Too big (${formatBytes(binaryBytes)} > ~${formatBytes(available)} usable) — pick a larger partition, lower FPS/Quality, or trim.`;
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function getUsageSnippet() {
    const enc = $("encodingSelect").value;
    const style = $("monoExportStyle").value;
    if (enc === "mjpeg_dedup") {
      return `// 100% drop-in compatible with love-me-not-esp32-tft.ino!
// Requires: Adafruit_GFX + Adafruit_ILI9341 (or your TFT lib) + JPEGDEC (v1.8.2+)
#include <JPEGDEC.h>
#include "video_data.h"

JPEGDEC jpeg;

int JPEGDraw(JPEGDRAW *pDraw) {
  tft.setAddrWindow(pDraw->x, pDraw->y, pDraw->iWidth, pDraw->iHeight);
  tft.writePixels(pDraw->pPixels, (uint32_t)pDraw->iWidth * pDraw->iHeight);
  return 1;
}

void loop() {
  uint32_t t0 = millis();
  uint16_t last = 0xFFFF;
  for (uint16_t i = 0; i < VIDEO_TIMELINE_LEN; i++) {
    uint16_t u = pgm_read_word(&FRAME_MAP[i]);
    if (u != last) {
      uint32_t off = pgm_read_dword(&FRAME_OFFSETS[u]);
      uint32_t len = pgm_read_dword(&FRAME_LENGTHS[u]);
      if (jpeg.openFLASH((uint8_t *)(VIDEO_DATA + off), len, JPEGDraw)) {
        jpeg.setPixelType(RGB565_LITTLE_ENDIAN);
        tft.startWrite();
        jpeg.decode(0, 0, 0);
        tft.endWrite();
        jpeg.close();
      }
      last = u;
    }
    int32_t waitMs = (int32_t)(t0 + ((uint32_t)(i + 1) * 1000UL) / VIDEO_FPS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`;
    }

    if (enc === "mono_lsb") {
      return style === "plain_array"
        ? `// U8g2 + plain epd_bitmap_allArray[] (LSB-first XBM)
#include <U8g2lib.h>
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  for (uint16_t i = 0; i < epd_bitmap_allArray_LEN; i++) {
    u8g2.clearBuffer();
    u8g2.drawXBMP(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, epd_bitmap_allArray[i]);
    u8g2.sendBuffer();
    int32_t waitMs = (int32_t)(t0 + ((uint32_t)(i + 1) * 1000UL) / VIDEO_FPS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`
        : `// U8g2 + deduplicated FRAME_MAP[] (LSB-first XBM)
#include <U8g2lib.h>
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  uint16_t last = 0xFFFF;
  for (uint16_t i = 0; i < VIDEO_TIMELINE_LEN; i++) {
    uint16_t u = pgm_read_word(&FRAME_MAP[i]);
    if (u != last) {
      uint32_t off = pgm_read_dword(&FRAME_OFFSETS[u]);
      u8g2.clearBuffer();
      u8g2.drawXBMP(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, VIDEO_DATA + off);
      u8g2.sendBuffer();
      last = u;
    }
    int32_t waitMs = (int32_t)(t0 + ((uint32_t)(i + 1) * 1000UL) / VIDEO_FPS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`;
    }

    if (enc === "mono_msb" || enc === "mono_vert") {
      return style === "plain_array"
        ? `// Adafruit_SSD1306 / Adafruit_SH110X / GxEPD2 + plain array (MSB-first)
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  for (uint16_t i = 0; i < epd_bitmap_allArray_LEN; i++) {
    display.clearDisplay();
    display.drawBitmap(0, 0, epd_bitmap_allArray[i], VIDEO_WIDTH, VIDEO_HEIGHT, 1);
    display.display();
    int32_t waitMs = (int32_t)(t0 + ((uint32_t)(i + 1) * 1000UL) / VIDEO_FPS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`
        : `// Adafruit_SSD1306 / Adafruit_SH110X / GxEPD2 + deduplicated FRAME_MAP[]
// (For mono_vert, copy FRAME_LENGTHS[u] bytes straight to your raw OLED buffer!)
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  uint16_t last = 0xFFFF;
  for (uint16_t i = 0; i < VIDEO_TIMELINE_LEN; i++) {
    uint16_t u = pgm_read_word(&FRAME_MAP[i]);
    if (u != last) {
      uint32_t off = pgm_read_dword(&FRAME_OFFSETS[u]);
      display.clearDisplay();
      display.drawBitmap(0, 0, VIDEO_DATA + off, VIDEO_WIDTH, VIDEO_HEIGHT, 1);
      display.display();
      last = u;
    }
    int32_t waitMs = (int32_t)(t0 + ((uint32_t)(i + 1) * 1000UL) / VIDEO_FPS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`;
    }

    return `// See the header comment at the top of your exported video_data.h
// for exact VIDEO_WIDTH, VIDEO_HEIGHT, VIDEO_FPS, FRAME_MAP, FRAME_OFFSETS & VIDEO_DATA!`;
  }

  function updateSnippetModal() {
    $("snippetCode").textContent = getUsageSnippet();
  }

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(getUsageSnippet());
      showAlert("exportAlert", "Copied matching C++ usage snippet to clipboard.", "ok");
    } catch (_) {
      $("snippetDialog").showModal();
    }
  }

  function applyQuickPreset(name) {
    const cat = getSelectedCategory();
    if (name === "gif") {
      $("fpsInput").value = cat === "mono_oled" ? 15 : 20;
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.2;
      if (cat === "color_tft") { $("jpegQuality").value = 82; $("enableSharpen").checked = false; }
      else { $("monoThresh").value = 140; $("ditherSelect").value = "none"; }
    } else if (name === "lyric") {
      $("fpsInput").value = cat === "mono_oled" ? 20 : 30;
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.3;
      if (cat === "color_tft") { $("jpegQuality").value = 89; $("enableSharpen").checked = false; }
      else { $("monoInvert").checked = true; $("monoThresh").value = 145; $("ditherSelect").value = "none"; }
    } else if (name === "anime") {
      $("fpsInput").value = 15;
      $("enableDedup").checked = false;
      $("dedupThresh").value = 0;
      if (cat === "color_tft") { $("jpegQuality").value = 75; $("enableSharpen").checked = true; }
      else { $("monoInvert").checked = false; $("ditherSelect").value = "fs"; }
    } else if (name === "tiny") {
      $("fpsInput").value = cat === "mono_oled" ? 12 : 10;
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.8;
      if (cat === "color_tft") { $("jpegQuality").value = 60; $("outWidth").value = 240; $("outHeight").value = 180; resizeCanvases(); }
      else { $("ditherSelect").value = "none"; }
      $("partitionSelect").value = "1310720";
    }
    $("fpsVal").textContent = $("fpsInput").value;
    $("dedupVal").textContent = $("dedupThresh").value;
    $("jpegQVal").textContent = $("jpegQuality").value;
    $("monoThreshVal").textContent = $("monoThresh").value;
    updateAdaptiveControls();
    schedulePreview();
  }

  function wireDialogLightDismiss() {
    for (const dialog of document.querySelectorAll("dialog")) {
      dialog.addEventListener("close", () => { dialog.returnValue = ""; });
    }
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener("pointerdown", (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener("pointerup", (e) => { if (pressedOutside && outside(e, dialog)) dialog.close(); });
      }
    }
  }

  function wireEvents() {
    const dz = $("dropzone");
    $("fileInput").addEventListener("change", (e) => handleFile(e.target.files[0]));
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("is-drag"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("is-drag"); }));
    dz.addEventListener("drop", (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });

    $("trimStart").addEventListener("input", () => {
      const s = Number($("trimStart").value);
      const e = Number($("trimEnd").value);
      if (s >= e) $("trimEnd").value = Math.min(sourceDuration, s + 0.1).toFixed(1);
      $("trimStartVal").textContent = `${s.toFixed(1)}s`;
      $("trimEndVal").textContent = `${Number($("trimEnd").value).toFixed(1)}s`;
      $("scrubRange").value = s;
      $("scrubTime").textContent = `${s.toFixed(1)}s`;
      schedulePreview();
    });

    $("trimEnd").addEventListener("input", () => {
      const s = Number($("trimStart").value);
      const e = Number($("trimEnd").value);
      if (e <= s) $("trimStart").value = Math.max(0, e - 0.1).toFixed(1);
      $("trimStartVal").textContent = `${Number($("trimStart").value).toFixed(1)}s`;
      $("trimEndVal").textContent = `${e.toFixed(1)}s`;
      $("scrubRange").value = e;
      $("scrubTime").textContent = `${e.toFixed(1)}s`;
      schedulePreview();
    });

    document.querySelectorAll(".chip[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyQuickPreset(btn.dataset.preset));
    });

    document.querySelectorAll('input[name="category"]').forEach((radio) => {
      radio.addEventListener("change", () => populateDisplays(getSelectedCategory()));
    });

    $("displaySelect").addEventListener("change", () => {
      const found = registry.find((d) => d.id === $("displaySelect").value);
      if (found) applyDisplay(found);
    });

    $("busSelect").addEventListener("change", () => {
      updateFpsHint();
      if (activeDisplay && activeDisplay.recommended_fps && activeDisplay.recommended_fps[$("busSelect").value]) {
        $("fpsInput").value = activeDisplay.recommended_fps[$("busSelect").value];
        $("fpsVal").textContent = $("fpsInput").value;
      }
    });

    ["outWidth", "outHeight"].forEach((id) => $(id).addEventListener("input", () => { resizeCanvases(); schedulePreview(); }));
    ["fitMode", "bgFill", "ditherSelect", "monoInvert", "enableSharpen"].forEach((id) => $(id).addEventListener("change", schedulePreview));
    $("encodingSelect").addEventListener("change", () => { updateAdaptiveControls(); schedulePreview(); });
    $("monoExportStyle").addEventListener("change", updateSnippetModal);

    $("fpsInput").addEventListener("input", () => { $("fpsVal").textContent = $("fpsInput").value; });
    $("dedupThresh").addEventListener("input", () => { $("dedupVal").textContent = $("dedupThresh").value; });
    $("jpegQuality").addEventListener("input", () => {
      $("jpegQVal").textContent = $("jpegQuality").value;
      updateAdaptiveControls();
    });
    $("monoThresh").addEventListener("input", () => {
      $("monoThreshVal").textContent = $("monoThresh").value;
      schedulePreview();
    });

    $("scrubRange").addEventListener("input", () => {
      stopPreviewPlay();
      const v = Number($("scrubRange").value);
      $("scrubTime").textContent = `${v.toFixed(1)}s`;
      schedulePreview();
    });

    $("btnPrevPlay").addEventListener("click", togglePreviewPlay);

    document.querySelectorAll(".tint-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tint-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        oledTint = btn.dataset.tint;
        schedulePreview();
      });
    });

    $("partitionSelect").addEventListener("change", () => {
      if (lastExportBlob && lastBinBytes > 0) updateFlashMeter(lastBinBytes);
    });

    $("btnConvert").addEventListener("click", convertAndExport);
    $("btnCancel").addEventListener("click", () => { exportCancelled = true; });
    $("btnDownloadAgain").addEventListener("click", () => { if (lastExportBlob) triggerDownload(lastExportBlob, "video_data.h"); });
    $("btnCopySnippet").addEventListener("click", copySnippet);
    $("btnOpenSnippet").addEventListener("click", () => { updateSnippetModal(); $("snippetDialog").showModal(); });
    $("btnModalCopy").addEventListener("click", copySnippet);
    $("btnOpenSearch").addEventListener("click", () => $("customDialog").showModal());

    $("btnSearchGh").addEventListener("click", async () => {
      const q = $("icSearchInput").value.trim();
      const box = $("ghSearchResults");
      if (!q) return;
      box.textContent = "Searching GitHub…";
      try {
        const items = await window.DisplayRegistry.searchGitHubDisplays(q);
        box.innerHTML = "";
        if (!items.length) {
          box.textContent = "No matching Arduino/ESP32 repos found.";
          return;
        }
        for (const it of items) {
          const a = document.createElement("a");
          a.href = it.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `${it.name} (★ ${it.stars}) — ${it.description}`;
          box.appendChild(a);
        }
      } catch (err) {
        box.textContent = err.message || String(err);
      }
    });

    $("btnApplyCustom").addEventListener("click", () => {
      const name = $("custName").value.trim() || "Custom Panel";
      const w = clampInt($("custW").value, 16, 800, 160);
      const h = clampInt($("custH").value, 16, 600, 160);
      const cat = $("custCat").value;
      const shape = $("custShape").value;
      const custom = {
        id: `custom_${Date.now()}`,
        category: cat,
        tier: "Custom",
        label: `${name} (${w}×${h})`,
        controller: name,
        width: w,
        height: h,
        aspect: `${w}:${h}`,
        shape,
        default_encoding: cat === "mono_oled" || cat === "epaper" ? "mono_msb" : cat === "gray_color_oled" ? "gray4_dedup" : "mjpeg_dedup",
        buses: cat === "mono_oled" ? ["i2c", "spi"] : ["spi"],
        recommended_fps: { i2c: 15, spi: 30 },
        quirks: "Custom panel — double-check your display driver's CGRAM offsets and rotation.",
        libraries: []
      };
      registry.push(custom);
      setSelectedCategory(cat);
      populateDisplays(cat, custom.id);
      updateSubmitLink(custom);
      $("customDialog").close();
    });

    ["custName", "custW", "custH", "custCat", "custShape"].forEach((id) => {
      $(id).addEventListener("input", () => {
        updateSubmitLink({
          label: $("custName").value.trim() || "New Display",
          width: $("custW").value,
          height: $("custH").value,
          category: $("custCat").value,
          shape: $("custShape").value
        });
      });
    });

    wireDialogLightDismiss();
  }

  function updateSubmitLink(d) {
    const title = encodeURIComponent(`Add display: ${d.label} (${d.width}x${d.height})`);
    const body = encodeURIComponent(
      `\`\`\`json\n${JSON.stringify({
        id: `${(d.label || "custom").toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${d.width}x${d.height}`,
        category: d.category,
        label: `${d.label} (${d.width}×${d.height})`,
        controller: d.label,
        width: Number(d.width),
        height: Number(d.height),
        shape: d.shape
      }, null, 2)}\n\`\`\``
    );
    $("btnSubmitIssue").href = `https://github.com/Pokemonarmy360/esp32-video2h/issues/new?title=${title}&body=${body}`;
  }

  async function init() {
    wireEvents();
    const res = await window.DisplayRegistry.loadRegistry();
    registry = res.data.displays.slice();
    const badge = $("registryBadge");
    badge.textContent = res.label;
    badge.classList.add(res.status === "online" ? "is-online" : "is-offline");
    populateDisplays("color_tft", "ili9341_320x240");
    updateSubmitLink({ label: "GC9D01", width: 160, height: 160, category: "color_tft", shape: "rect" });
  }

  init();
})();
