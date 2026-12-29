/* ESP32 Video2H v2.0 — Client-side MP4 / WebM / MOV / GIF to video_data.h converter
 * Includes board flash/RAM budgeting, linked flash-capped trim window, and live JPEG frame sampling.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // Worker helper (request-ID keyed Promise map so overlapping calls never deadlock)
  const worker = new Worker("worker.js?v=2.0.1");
  let nextReqId = 1;
  const pendingRequests = new Map();

  function rejectAllPending(err) {
    for (const [id, entry] of pendingRequests.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      pendingRequests.delete(id);
    }
  }

  worker.onmessage = (e) => {
    const data = e.data || {};
    const entry = data.reqId != null ? pendingRequests.get(data.reqId) : null;
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingRequests.delete(data.reqId);
    if (data.cmd === "error") {
      entry.reject(new Error(data.message || "Worker error"));
    } else if (data.cmd === "previewDone") {
      entry.resolve(data);
    } else if (data.cmd === "encodeFrameDone") {
      entry.resolve(data.bytes);
    } else if (data.cmd === "assembleDone") {
      entry.resolve(data);
    } else if (data.cmd === "checkJpegDone") {
      entry.resolve(data.result);
    } else if (data.cmd === "diffDone") {
      entry.resolve(data.diff);
    } else {
      entry.reject(new Error(`Unexpected worker response: ${data.cmd}`));
    }
  };

  worker.onerror = (err) => {
    rejectAllPending(new Error(err.message || "Background worker crashed"));
  };

  worker.onmessageerror = () => {
    rejectAllPending(new Error("Background worker message error"));
  };

  function runWorker(_waitKey, msg, transfers, timeoutMs) {
    const reqId = nextReqId++;
    const limit = timeoutMs || (msg.cmd === "assemble" ? 45000 : 12000);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(reqId);
        reject(new Error(`Worker timed out on ${msg.cmd}`));
      }, limit);
      pendingRequests.set(reqId, { resolve, reject, timer });
      try {
        worker.postMessage({ ...msg, reqId }, transfers || []);
      } catch (err) {
        clearTimeout(timer);
        pendingRequests.delete(reqId);
        reject(err);
      }
    });
  }

  function meanAbsDiffRgbLocal(a, b) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < a.length; i += 4) {
      sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      count += 3;
    }
    return count ? sum / count : 0;
  }

  // State
  let displayRegistry = [];
  let boardRegistry = [];
  let activeDisplay = null;
  let activeBoard = null;
  let activeBoardFamily = "All";
  let sourceKind = null; // "video" | "gif"
  let videoEl = null;
  let videoUrl = null;
  let gifFrames = null;
  let sourceW = 0;
  let sourceH = 0;
  let sourceDuration = 0;
  let previewPlaying = false;
  let previewTimer = null;
  let lastExportBlob = null;
  let lastBinBytes = 0;
  let lastExportFrames = null;
  let exportCancelled = false;
  let isExporting = false;
  let oledTint = "white";
  let lastPreviewSeq = 0;
  let previewInFlight = false;
  let previewQueuedSec = null;
  let lastSeekToken = 0;
  let lastProbeSeq = 0;
  let probedJpegBytes = null;
  let probeTimer = null;
  let resizeDebounce = null;
  let customMemoryEdited = false;
  let preferredWindowLen = 10;

  const isFirefox = /Firefox\//i.test(navigator.userAgent);

  // Offscreen work canvas
  const workCanvas = document.createElement("canvas");
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  const probeCanvas = document.createElement("canvas");
  const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
  const previewCanvas = $("previewCanvas");
  const previewCtx = previewCanvas.getContext("2d", { willReadFrequently: true });

  const ENCODINGS = {
    mono_oled: [
      { value: "mono_msb", label: "1-bit Horizontal MSB (Adafruit GFX / SSD1306 / SH110X)" },
      { value: "mono_lsb", label: "1-bit Horizontal LSB / XBM (U8g2 drawXBMP)" },
      { value: "mono_vert", label: "1-bit Vertical Pages (Raw SSD1306/SH1106 GDDRAM)" }
    ],
    gray_color_oled: [
      { value: "gray4_dedup", label: "4-bit Packed Grayscale — Deduplicated (SSD1327/1322)" },
      { value: "mjpeg_dedup", label: "Baseline MJPEG — Deduplicated (Color OLED / JPEGDEC)" },
      { value: "rgb565", label: "Raw RGB565 (tiny loops only — large flash)" }
    ],
    color_tft: [
      { value: "mjpeg_dedup", label: "Baseline MJPEG — Deduplicated (JPEGDEC)" },
      { value: "rgb565", label: "Raw RGB565 (tiny icons/loops only — large flash)" }
    ],
    epaper: [
      { value: "mono_msb", label: "1-bit Horizontal MSB (GxEPD2 drawBitmap)" },
      { value: "mono_lsb", label: "1-bit Horizontal LSB / XBM (U8g2)" }
    ]
  };

  function syncSliderCss(el) {
    if (!el) return;
    el.style.setProperty("--attr-min", el.min || "0");
    el.style.setProperty("--attr-max", el.max || "100");
    el.style.setProperty("--control-value", el.value || "0");
  }

  function formatBytes(b) {
    if (b >= 1048576) return `${(b / 1048576).toFixed(2)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(b >= 10240 ? 0 : 1)} KB`;
    return `${Math.round(b)} B`;
  }

  function formatShortBytes(b) {
    if (b === 0) return "0 B";
    if (b >= 1048576) return `${(b / 1048576).toFixed(b % 1048576 === 0 ? 0 : 1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${Math.round(b)} B`;
  }

  function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function getSelectedCategory() {
    const el = document.querySelector('input[name="category"]:checked');
    return el ? el.value : "color_tft";
  }

  function setSelectedCategory(cat) {
    const el = document.querySelector(`input[name="category"][value="${cat}"]`);
    if (el) el.checked = true;
  }

  // ===================== BOARD & MEMORY ENGINE =====================
  function defaultPartitionsForFlash(flashBytes, arch) {
    if (arch === "avr") {
      const boot = flashBytes >= 262144 ? 8192 : flashBytes >= 49152 ? 0 : 2048;
      return [{ id: "avr_auto", label: `${formatShortBytes(flashBytes - boot)} usable (after bootloader)`, app_bytes: Math.max(4096, flashBytes - boot) }];
    }
    if (arch === "esp8266") {
      const cap = Math.min(flashBytes, 1048576);
      return [
        { id: "8266_1m", label: `${formatShortBytes(flashBytes)} (~${formatShortBytes(cap)} sketch XIP cap)`, app_bytes: cap },
        { id: "8266_750k", label: "With 256 KB FS (~760 KB sketch)", app_bytes: Math.min(cap, 761856) }
      ];
    }
    if (arch === "esp32") {
      if (flashBytes <= 2097152) {
        return [{ id: "esp32_2m", label: "Minimal 2M (~1.0 MB app)", app_bytes: 1048576 }];
      }
      if (flashBytes <= 4194304) {
        return [
          { id: "default_4m", label: "Default 4MB (1.25 MB app · 1.5 MB SPIFFS)", app_bytes: 1310720 },
          { id: "min_spiffs_4m", label: "Min SPIFFS (1.875 MB app · 190 KB FS)", app_bytes: 1966080 },
          { id: "no_ota_4m", label: "No OTA (2.0 MB app · 1.9 MB SPIFFS)", app_bytes: 2097152 },
          { id: "huge_app_4m", label: "Huge APP (3.0 MB app · 900 KB SPIFFS)", app_bytes: 3145728 },
          { id: "max_app_4m", label: "Max APP 4MB (3.875 MB app · no FS)", app_bytes: 4063232 }
        ];
      }
      if (flashBytes <= 8388608) {
        return [
          { id: "large_spiffs_8m", label: "Large SPIFFS 8MB (1.25 MB app · 5.4 MB FS)", app_bytes: 1310720 },
          { id: "default_8m", label: "Default 8MB (3.19 MB app · 1.5 MB FS)", app_bytes: 3342336 },
          { id: "custom_8m_6m", label: "Custom 8MB (6.5 MB app)", app_bytes: 6815744 },
          { id: "max_app_8m", label: "Max APP 8MB (7.875 MB app · no FS)", app_bytes: 8257536 }
        ];
      }
      if (flashBytes <= 16777216) {
        return [
          { id: "app3m_fat9m_16m", label: "16M FATFS (3.0 MB app · 9.9 MB FAT)", app_bytes: 3145728 },
          { id: "large_spiffs_16m", label: "Large SPIFFS 16MB (4.5 MB app · 6.9 MB FS)", app_bytes: 4718592 },
          { id: "default_16m", label: "Default 16MB (6.25 MB app · 3.4 MB FS)", app_bytes: 6553600 },
          { id: "custom_16m_14m", label: "Custom 16MB (14.5 MB app)", app_bytes: 15204352 },
          { id: "custom_16m_xip", label: "Max XIP 16MB (15.5 MB app)", app_bytes: 16252928 }
        ];
      }
      return [
        { id: "safe_3m_32m", label: "3.0 MB app (safe default · Arduino IDE)", app_bytes: 3145728 },
        { id: "large_lfs_32m", label: "Large LittleFS 32MB (4.5 MB app · 22.9 MB FS)", app_bytes: 4718592 },
        { id: "default_32m", label: "Default 32MB (12.5 MB app · 6.75 MB FS)", app_bytes: 13107200 },
        { id: "custom_32m_xip", label: "Custom 32MB (15.5 MB app · XIP safe)", app_bytes: 16252928 }
      ];
    }
    if (arch === "rp2040") {
      const list = [{ id: "rp_full", label: `${formatShortBytes(flashBytes)} (No FS)`, app_bytes: flashBytes }];
      if (flashBytes >= 2097152) {
        list.push({ id: "rp_half", label: `${formatShortBytes(flashBytes / 2)} app / ${formatShortBytes(flashBytes / 2)} FS`, app_bytes: Math.floor(flashBytes / 2) });
      }
      return list;
    }
    return [{ id: "generic_full", label: `${formatShortBytes(flashBytes)} program flash`, app_bytes: flashBytes }];
  }

  function coreReserveFor(board, enc) {
    if (board && board.core_reserve_bytes) {
      if (board.arch === "esp32") {
        return enc === "mjpeg_dedup" ? board.core_reserve_bytes : Math.min(board.core_reserve_bytes, 320000);
      }
      return board.core_reserve_bytes;
    }
    if (board.arch === "avr") return 14336;
    if (board.arch === "esp8266") return 320000;
    if (board.arch === "esp32") return enc === "mjpeg_dedup" ? 420000 : 320000;
    if (board.arch === "rp2040") return 220000;
    return 48000;
  }

  function setSelectClosest(sel, targetVal) {
    const valStr = String(targetVal);
    if ([...sel.options].some((o) => o.value === valStr)) {
      sel.value = valStr;
      return;
    }
    const opt = document.createElement("option");
    opt.value = valStr;
    opt.textContent = formatShortBytes(targetVal);
    sel.appendChild(opt);
    sel.value = valStr;
  }

  function populateBoards(family, preferredId) {
    const sel = $("boardSelect");
    sel.innerHTML = "";
    const list = family === "All"
      ? boardRegistry
      : boardRegistry.filter((b) => b.family === family);

    const groups = new Map();
    for (const b of list) {
      const grp = b.is_common ? "Common / Lowest-Spec" : b.family;
      if (!groups.has(grp)) groups.set(grp, []);
      groups.get(grp).push(b);
    }
    for (const [grp, items] of groups.entries()) {
      const og = document.createElement("optgroup");
      og.label = grp;
      for (const b of items) {
        const opt = document.createElement("option");
        opt.value = b.id;
        opt.textContent = b.label;
        og.appendChild(opt);
      }
      sel.appendChild(og);
    }

    if (list.length > 0) {
      const target = list.find((b) => b.id === preferredId)
        || list.find((b) => b.id === "common_esp32")
        || list[0];
      sel.value = target.id;
      applyBoard(target, false);
    }
  }

  function flashStepsForBoard(board, validFlash) {
    const maxFlash = Math.max(...validFlash);
    if (board.is_custom) return validFlash;
    const archSteps = {
      esp32: [2097152, 4194304, 8388608, 16777216, 33554432],
      esp8266: [524288, 1048576, 2097152, 4194304, 8388608, 16777216],
      avr: [16384, 32768, 65536, 131072, 262144],
      rp2040: [2097152, 4194304, 8388608, 16777216],
      stm32: [32768, 65536, 131072, 262144, 524288, 1048576, 2097152]
    };
    const steps = (archSteps[board.arch] || [16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152, 4194304, 8388608, 16777216, 33554432])
      .filter((v) => v <= maxFlash);
    return Array.from(new Set([...steps, ...validFlash])).sort((a, b) => a - b);
  }

  function psramStepsForBoard(board, validPsram) {
    const maxPsram = Math.max(0, ...validPsram);
    if (board.is_custom) return validPsram;
    if (maxPsram === 0) return [0];
    const steps = [0, 2097152, 4194304, 8388608, 16777216, 33554432].filter((v) => v <= maxPsram);
    return Array.from(new Set([...steps, ...validPsram])).sort((a, b) => a - b);
  }

  function populateBoardPartitions(board, preferLargest, activeFlashOverride) {
    const sel = $("boardPartitionSelect");
    const activeFlash = activeFlashOverride || getActiveFlashBytes() || board.flash_bytes;
    sel.innerHTML = "";
    const hasMatchingCustom = activeFlash === board.flash_bytes
      && Array.isArray(board.partitions)
      && board.partitions.length > 0;
    const rawParts = hasMatchingCustom
      ? board.partitions.slice()
      : defaultPartitionsForFlash(activeFlash, board.arch);
    // Always offer a safe 3.0 MB app starting budget on >=16 MB ESP32 boards
    if (board.arch === "esp32" && activeFlash >= 16777216 && !rawParts.some((p) => p.app_bytes === 3145728)) {
      rawParts.unshift({ id: "safe_3m_esp32", label: "3.0 MB app (safe default · Arduino IDE)", app_bytes: 3145728 });
    }
    const parts = rawParts.filter((p) => p.app_bytes <= activeFlash);
    const safeParts = parts.length ? parts : defaultPartitionsForFlash(activeFlash, board.arch);
    for (const p of safeParts) {
      const opt = document.createElement("option");
      opt.value = String(p.app_bytes);
      opt.textContent = p.label;
      sel.appendChild(opt);
    }
    if (preferLargest) {
      sel.selectedIndex = safeParts.length - 1;
    } else if (board.arch === "esp32") {
      // Default safely to ~3 MB app (Huge APP / Default 8MB / 16M FATFS / 3 MB safe) instead of 6–12 MB
      const safeIdx = safeParts.findIndex((p) =>
        p.id === "safe_3m_32m"
        || p.id === "safe_3m_esp32"
        || p.id === "app3m_fat9m_16m"
        || p.id === "huge_app_4m"
        || p.id === "default_8m"
      );
      sel.selectedIndex = safeIdx >= 0 ? safeIdx : 0;
    } else {
      sel.selectedIndex = 0;
    }
  }

  function populateSpecSelect(sel, validValues, selectedVal, emptyLabel, maxHint) {
    sel.innerHTML = "";
    const uniq = Array.from(new Set(validValues)).sort((a, b) => a - b);
    for (const v of uniq) {
      const opt = document.createElement("option");
      opt.value = String(v);
      opt.textContent = v === 0 ? emptyLabel : formatShortBytes(v);
      sel.appendChild(opt);
    }
    const target = uniq.includes(selectedVal) ? selectedVal : uniq[uniq.length - 1];
    sel.value = String(target);
    sel.disabled = uniq.length <= 1;
    sel.title = uniq.length <= 1
      ? "Fixed hardware spec for this board"
      : (maxHint ? `Capped at ${maxHint} max — lower values are safe for smaller budgets` : "Only valid variants up to hardware max are enabled");
  }

  function applyBoard(board, userInitiated) {
    activeBoard = board;
    customMemoryEdited = false;

    const vf = Array.isArray(board.valid_flash_bytes) && board.valid_flash_bytes.length ? board.valid_flash_bytes : [board.flash_bytes];
    const vs = Array.isArray(board.valid_sram_bytes) && board.valid_sram_bytes.length ? board.valid_sram_bytes : [board.sram_bytes];
    const vp = Array.isArray(board.valid_psram_bytes) && board.valid_psram_bytes.length ? board.valid_psram_bytes : [board.psram_bytes || 0];

    const flashOpts = flashStepsForBoard(board, vf);
    const psramOpts = psramStepsForBoard(board, vp);
    const maxFlash = Math.max(...vf);
    const maxPsram = Math.max(0, ...vp);

    populateSpecSelect($("boardFlashSelect"), flashOpts, board.flash_bytes, "None", formatShortBytes(maxFlash));
    populateSpecSelect($("boardSramSelect"), vs, board.sram_bytes, "None (Flash only)");
    populateSpecSelect($("boardPsramSelect"), psramOpts, board.psram_bytes || 0, "None", maxPsram > 0 ? formatShortBytes(maxPsram) : null);
    populateBoardPartitions(board, false, board.flash_bytes);

    const tag = $("boardSpecLockTag");
    if (board.is_custom) {
      tag.textContent = "Custom";
      tag.className = "spec-tag mono is-custom";
    } else if (flashOpts.length === 1 && vs.length === 1 && psramOpts.length === 1) {
      tag.textContent = "Locked";
      tag.className = "spec-tag mono is-locked";
    } else {
      tag.textContent = `Max ${formatShortBytes(maxFlash)}`;
      tag.className = "spec-tag mono is-locked";
    }

    const flashText = formatShortBytes(getActiveFlashBytes());
    const ramVal = getActiveSramBytes();
    const psramVal = getActivePsramBytes();
    const ramText = ramVal > 0 ? formatShortBytes(ramVal) : "Flash-only";
    const psramText = psramVal > 0 ? ` + ${formatShortBytes(psramVal)} PSRAM` : "";
    $("boardNote").textContent = `${board.mcu} · ${flashText} flash · ${ramText} RAM${psramText}. ${board.notes || ""}`;

    if (board.arch === "esp32" && board.flash_bytes >= 33554432) {
      $("boardFooterTip").innerHTML = 'Arduino IDE: on N32R8 boards select <code>Flash Size: "32MB (256Mb)"</code> — lowercase <code>32Mb</code> is only 4 MB';
    } else if (board.arch === "avr") {
      $("boardFooterTip").textContent = "AVR tip: use U8g2 page-buffer mode (128 B SRAM) instead of Adafruit_SSD1306 full framebuffer on 2 KB boards";
    } else if (board.arch === "esp8266") {
      $("boardFooterTip").textContent = "ESP8266 note: PROGMEM sketch + array space caps near 1 MB even on 4 MB modules";
    } else {
      $("boardFooterTip").textContent = `${board.mcu}: keep partition scheme large enough for both sketch code and video_data.h`;
    }

    if (userInitiated) {
      cancelJpegProbe();
      // Cap FPS to board recommendation smoothly without destroying user's display choice
      const maxFps = getBoardMaxFps();
      if (maxFps > 0 && Number($("fpsInput").value) > maxFps) {
        $("fpsInput").value = maxFps;
        $("fpsVal").textContent = maxFps;
        syncSliderCss($("fpsInput"));
      }
      scheduleJpegProbe();
    }
    updateBudgetUI({ reason: "board" });
    updateSnippetModal();
  }

  function getActiveFlashBytes() {
    return Number($("boardFlashSelect").value) || (activeBoard ? activeBoard.flash_bytes : 4194304);
  }

  function getActiveSramBytes() {
    return Number($("boardSramSelect").value) || 0;
  }

  function getActivePsramBytes() {
    return Number($("boardPsramSelect").value) || 0;
  }

  function getActiveAppSlot() {
    return Number($("boardPartitionSelect").value) || getActiveFlashBytes();
  }

  function getUsableFlashBytes() {
    const enc = $("encodingSelect").value;
    const appSlot = getActiveAppSlot();
    const reserve = coreReserveFor(activeBoard || { arch: "esp32" }, enc);
    return Math.max(0, appSlot - reserve);
  }

  function estimateBytesPerFrame() {
    const w = workCanvas.width || clampInt($("outWidth").value, 16, 800, 320);
    const h = workCanvas.height || clampInt($("outHeight").value, 16, 600, 240);
    const enc = $("encodingSelect").value;

    if (enc === "mono_vert") return Math.ceil(h / 8) * w;
    if (enc === "mono_msb" || enc === "mono_lsb") return Math.ceil(w / 8) * h;
    if (enc === "gray4_dedup") return Math.ceil(w / 2) * h;
    if (enc === "rgb565") return w * h * 2;

    // MJPEG: prefer live 3-frame sample when clip is loaded
    if (probedJpegBytes && probedJpegBytes.w === w && probedJpegBytes.h === h && probedJpegBytes.q === Number($("jpegQuality").value) && probedJpegBytes.sharpen === $("enableSharpen").checked) {
      return probedJpegBytes.bytes;
    }
    // Realistic fallback formula calibrated to canvas JPEG output
    const q = Number($("jpegQuality").value);
    const pixels = w * h;
    const bpp = 0.045 + Math.pow(q / 100, 3.2) * 0.24;
    return Math.max(800, Math.round(pixels * bpp));
  }

  function getBoardMaxFps() {
    const bus = $("busSelect").value || "spi";
    const enc = $("encodingSelect").value;
    const dRec = (activeDisplay && activeDisplay.recommended_fps && activeDisplay.recommended_fps[bus]) || (bus === "i2c" ? 20 : 30);
    const w = clampInt($("outWidth").value, 16, 800, 320);
    const h = clampInt($("outHeight").value, 16, 600, 240);

    if (!activeBoard) return dRec;
    if (enc === "mjpeg_dedup") {
      if (!activeBoard.mjpeg_capable) return 0;
      const base = activeBoard.mjpeg_max_fps || 20;
      const scale = Math.min(1.2, Math.sqrt((320 * 240) / Math.max(1, w * h)));
      const busCap = bus === "i2c" ? Math.min(dRec, 6) : dRec;
      return Math.max(1, Math.min(30, Math.round(Math.min(busCap, base * scale))));
    }

    // Monochrome / grayscale / RGB565 bus bandwidth cap
    const bytesPerFrame = estimateBytesPerFrame();
    const busBytesPerSec = bus === "i2c"
      ? ((activeBoard.i2c_khz || 400) * 1000) / 11 // I2C framing + SSD1306 cmd overhead
      : ((activeBoard.spi_mhz || 20) * 1000000) / 10; // SPI + CS/DC overhead
    const bwFps = Math.floor(busBytesPerSec / Math.max(1, bytesPerFrame));
    const boardCap = activeBoard.mono_max_fps || 30;
    return Math.max(0.5, Math.min(30, Math.min(dRec, boardCap, Math.max(1, bwFps))));
  }

  function computeBoardBudget() {
    const enc = $("encodingSelect").value;
    const w = clampInt($("outWidth").value, 16, 800, 320);
    const h = clampInt($("outHeight").value, 16, 600, 240);
    const fps = Math.max(0.5, Number($("fpsInput").value));
    const appSlot = getActiveAppSlot();
    const reserve = coreReserveFor(activeBoard || { arch: "esp32" }, enc);
    const usableBytes = Math.max(0, appSlot - reserve);
    const perFrame = estimateBytesPerFrame();
    const maxFrames = Math.floor(usableBytes / Math.max(1, perFrame));
    const rawMaxSec = maxFrames / fps;
    const maxClipSec = sourceDuration > 0 ? Math.min(sourceDuration, rawMaxSec) : rawMaxSec;
    const maxFps = getBoardMaxFps();
    const sram = getActiveSramBytes();
    const psram = getActivePsramBytes();

    // RAM check for single framebuffer / decode buffer
    const fbBytes = enc === "mjpeg_dedup"
      ? 16384 // JPEGDEC MCU decode working RAM
      : (enc === "rgb565" ? w * h * 2 : perFrame);
    const ramWarn = sram === 0
      ? (enc === "mjpeg_dedup" ? "error" : "warn")
      : (enc === "mjpeg_dedup" && sram + psram < 32768 ? "error"
        : (enc.startsWith("mono_") && sram <= 2048 && fbBytes >= 1024 ? "warn"
          : (fbBytes > sram * 0.75 && psram === 0 ? "warn" : "ok")));

    const mjpegUnsupported = enc === "mjpeg_dedup" && activeBoard && !activeBoard.mjpeg_capable;
    const flashTooTiny = maxFrames < 1;

    return {
      appSlot,
      reserve,
      usableBytes,
      perFrame,
      maxFrames,
      rawMaxSec,
      maxClipSec,
      maxFps,
      fbBytes,
      sram,
      psram,
      ramWarn,
      mjpegUnsupported,
      flashTooTiny,
      fpsOverBoard: maxFps > 0 && fps > maxFps,
      isProbed: Boolean(probedJpegBytes && enc === "mjpeg_dedup" && probedJpegBytes.w === w && probedJpegBytes.h === h && probedJpegBytes.q === Number($("jpegQuality").value) && probedJpegBytes.sharpen === $("enableSharpen").checked)
    };
  }

  // ===================== LINKED TIMELINE BUDGET =====================
  function enforceTrimBudget(opts = {}) {
    if (!sourceKind || sourceDuration <= 0) return;
    const { changedHandle = null } = opts;
    const budget = computeBoardBudget();
    const startEl = $("trimStart");
    const endEl = $("trimEnd");
    const dur = Number(sourceDuration.toFixed(2));
    const minLen = 0.1;
    const allowedMax = Math.max(minLen, budget.rawMaxSec);

    let s = Number(startEl.value);
    let e = Number(endEl.value);

    if (changedHandle === "start") {
      // Shift window along from new Start using remembered window length (capped by budget & clip end)
      s = Math.max(0, Math.min(dur - minLen, s));
      const targetLen = Math.min(Math.max(minLen, preferredWindowLen), allowedMax);
      e = Math.min(dur, s + targetLen);
      if (e - s < minLen) s = Math.max(0, e - minLen);
    } else if (changedHandle === "end") {
      // End freely shrinks down, hard-caps at Start + allowedMax, and remembers chosen length
      const maxEnd = Math.min(dur, s + allowedMax);
      e = Math.max(Math.min(dur, s + minLen), Math.min(maxEnd, e));
      preferredWindowLen = Math.max(minLen, e - s);
    } else if (changedHandle === "fill") {
      const maxEnd = Math.min(dur, s + allowedMax);
      e = maxEnd;
      preferredWindowLen = Math.max(minLen, e - s);
    } else {
      // Budget / FPS / Board / Display changed
      s = Math.max(0, Math.min(dur - minLen, s));
      const maxEnd = Math.min(dur, s + allowedMax);
      if (e > maxEnd) e = maxEnd;
      if (e <= s) e = Math.min(dur, s + Math.min(minLen, allowedMax));
    }

    startEl.max = dur;
    endEl.max = dur;
    startEl.value = s.toFixed(1);
    endEl.value = e.toFixed(1);
    syncSliderCss(startEl);
    syncSliderCss(endEl);

    const winLen = Math.max(0, e - s);
    $("trimStartVal").textContent = `${s.toFixed(1)}s`;
    $("trimEndVal").textContent = `${e.toFixed(1)}s`;
    $("timelineMidLabel").textContent = `${(dur / 2).toFixed(1)}s`;
    $("timelineEndLabel").textContent = `${dur.toFixed(1)}s`;

    // Update dual-zone visual timeline bar
    const budgetEnd = Math.min(dur, s + Math.max(0, budget.rawMaxSec));
    const selLeftPct = (s / dur) * 100;
    const selWidthPct = Math.max(0, ((e - s) / dur) * 100);
    const budWidthPct = Math.max(0, ((budgetEnd - s) / dur) * 100);

    const budEl = $("timelineBudget");
    const selEl = $("timelineSelected");
    budEl.style.insetInlineStart = `${selLeftPct.toFixed(2)}%`;
    budEl.style.inlineSize = `${Math.min(100 - selLeftPct, budWidthPct).toFixed(2)}%`;
    selEl.style.insetInlineStart = `${selLeftPct.toFixed(2)}%`;
    selEl.style.inlineSize = `${Math.min(100 - selLeftPct, selWidthPct).toFixed(2)}%`;

    if (budget.flashTooTiny) {
      $("trimSummary").textContent = `${winLen.toFixed(1)}s · cannot fit 1 frame`;
      $("trimCapNote").textContent = "Reduce resolution, switch to Mono OLED, or use Auto-fit";
    } else if (budget.rawMaxSec < dur) {
      $("trimSummary").textContent = `${winLen.toFixed(1)}s window · max ${budget.rawMaxSec.toFixed(1)}s`;
      $("trimCapNote").textContent = `Capped at ${budget.rawMaxSec.toFixed(1)}s (${budget.maxFrames} frames) at ${$("fpsInput").value} FPS`;
    } else {
      $("trimSummary").textContent = `${winLen.toFixed(1)}s window · full clip fits`;
      $("trimCapNote").textContent = `Up to ${budget.rawMaxSec.toFixed(1)}s fits in ${formatBytes(budget.usableBytes)} usable flash`;
    }

    $("btnFillBudget").hidden = budget.flashTooTiny || e >= budgetEnd - 0.05;

    // Keep preview scrubber inside the active flash-capped trim window
    const scrubEl = $("scrubRange");
    if (scrubEl && !scrubEl.disabled && Number(scrubEl.value) > e) {
      scrubEl.value = e.toFixed(1);
      syncSliderCss(scrubEl);
      $("scrubTime").textContent = `${e.toFixed(1)}s`;
    }
  }

  function renderFpsTradeoff(budget) {
    const wrap = $("fpsTradeoff");
    if (!wrap) return;
    wrap.innerHTML = "";
    if (!sourceKind || budget.flashTooTiny) return;
    const curFps = Number($("fpsInput").value);
    const maxFps = Math.max(1, budget.maxFps || 30);
    const candidates = budget.mjpegUnsupported
      ? []
      : [30, 20, 15, 10, 5, 2, 1].filter((f) => f <= maxFps || f === 1);
    const picks = candidates.slice(0, 4);
    if (!picks.length) return;

    const lbl = document.createElement("span");
    lbl.className = "chip-label";
    lbl.textContent = "FPS vs max";
    wrap.appendChild(lbl);

    for (const f of picks) {
      const sec = Math.min(sourceDuration, budget.maxFrames / f);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip mono" + (Math.abs(curFps - f) < 0.01 ? " is-active" : "");
      btn.textContent = `${f} FPS · ${sec.toFixed(sec >= 10 ? 0 : 1)}s`;
      btn.addEventListener("click", () => {
        $("fpsInput").value = f;
        $("fpsVal").textContent = f;
        syncSliderCss($("fpsInput"));
        updateBudgetUI({ reason: "fps" });
      });
      wrap.appendChild(btn);
    }
  }

  function updateBudgetUI(opts = {}) {
    const b = computeBoardBudget();
    const enc = $("encodingSelect").value;
    const boardFlash = formatShortBytes(getActiveFlashBytes());
    const appText = formatShortBytes(b.appSlot);
    $("budgetSlotBadge").textContent = `${boardFlash} · ${appText} app`;
    $("usableBudgetReadout").textContent = `${formatBytes(b.usableBytes)} usable`;

    const maxFpsLabel = b.mjpegUnsupported
      ? "MJPEG unsupported"
      : `Board max: ${b.maxFps} FPS`;
    $("fpsRecHint").textContent = maxFpsLabel;

    // Enforce trim cap when clip loaded
    if (sourceKind) enforceTrimBudget(opts);
    renderFpsTradeoff(b);

    // Update compatibility row
    const dot = $("boardCompatDot");
    const txt = $("boardCompatText");
    const fitBtn = $("btnAutoFit");
    dot.className = "compat-dot";

    if (b.mjpegUnsupported) {
      dot.classList.add("is-err");
      txt.textContent = `${activeBoard.mcu} cannot decode MJPEG — switch to 1-bit Mono OLED`;
      fitBtn.hidden = false;
    } else if (b.flashTooTiny) {
      dot.classList.add("is-err");
      txt.textContent = `1 frame needs ${formatBytes(b.perFrame)} but only ${formatBytes(b.usableBytes)} flash is usable`;
      fitBtn.hidden = false;
    } else if (b.ramWarn === "error") {
      dot.classList.add("is-err");
      txt.textContent = `Insufficient RAM for ${enc} decoding on this board`;
      fitBtn.hidden = false;
    } else if (b.fpsOverBoard) {
      dot.classList.add("is-warn");
      txt.textContent = `${$("fpsInput").value} FPS exceeds board/bus limit (~${b.maxFps} FPS max)`;
      fitBtn.hidden = false;
    } else if (b.ramWarn === "warn") {
      dot.classList.add("is-warn");
      txt.textContent = b.sram <= 2048
        ? `Tight SRAM (${formatShortBytes(b.sram)}) — use U8g2 page buffer, not full framebuffer`
        : `High RAM usage (~${formatBytes(b.fbBytes)} buffer on ${formatShortBytes(b.sram)} SRAM)`;
      fitBtn.hidden = true;
    } else {
      dot.classList.add("is-ok");
      const maxStr = b.rawMaxSec >= 60 ? `${(b.rawMaxSec / 60).toFixed(1)} min` : `${b.rawMaxSec.toFixed(1)}s`;
      txt.textContent = `Compatible · fits up to ${b.maxFrames} frames (${maxStr} at ${$("fpsInput").value} FPS)`;
      fitBtn.hidden = true;
    }

    // Update right-hand readouts (live estimate OR last actual export)
    const fmtNames = {
      mjpeg_dedup: "MJPEG",
      mono_msb: "1-bit MSB",
      mono_lsb: "1-bit XBM",
      mono_vert: "1-bit Vert",
      gray4_dedup: "4-bit Gray",
      rgb565: "RGB565"
    };
    $("statFormat").textContent = fmtNames[enc] || enc;
    $("statPerFrame").textContent = `Per frame: ~${formatBytes(b.perFrame)}${b.isProbed ? " (sampled)" : ""}`;
    $("statMaxDur").textContent = b.flashTooTiny
      ? "0.0s"
      : (b.rawMaxSec >= 60 ? `${(b.rawMaxSec / 60).toFixed(1)}m` : `${b.rawMaxSec.toFixed(1)}s`);

    if (lastExportBlob && lastBinBytes > 0 && opts.reason === "export") {
      $("statBinLabel").textContent = "Flash binary";
      updateFlashMeter(lastBinBytes, b);
    } else {
      $("statBinLabel").textContent = "Est. binary";
      if (sourceKind) {
        const s = Number($("trimStart").value);
        const e = Number($("trimEnd").value);
        const fps = Math.max(0.5, Number($("fpsInput").value));
        const plannedFrames = Math.max(1, Math.round(Math.max(0.1, e - s) * fps));
        const estBytes = plannedFrames * b.perFrame;
        $("statBin").textContent = formatBytes(estBytes);
        $("statText").textContent = formatBytes(estBytes * 5.2);
        $("statFrames").textContent = `${plannedFrames} / ${b.maxFrames}`;
        updateFlashMeter(estBytes, b);
      } else {
        $("statBin").textContent = "—";
        $("statText").textContent = "—";
        $("statFrames").textContent = `— / ${b.maxFrames}`;
        $("flashMeter").value = 0;
        $("flashStatus").className = "meter-caption";
        $("flashStatus").textContent = `${formatBytes(b.usableBytes)} usable inside ${formatBytes(b.appSlot)} app slot (after ~${formatBytes(b.reserve)} code reserve)`;
      }
    }
  }

  function updateFlashMeter(binaryBytes, budgetObj) {
    const b = budgetObj || computeBoardBudget();
    const usable = Math.max(1, b.usableBytes);
    const pct = Math.min(100, Math.round((binaryBytes / usable) * 100));
    $("flashMeter").value = pct;
    const status = $("flashStatus");
    if (b.flashTooTiny || binaryBytes > b.usableBytes) {
      status.className = "meter-caption is-err";
      status.textContent = `Over budget: ${formatBytes(binaryBytes)} exceeds ${formatBytes(b.usableBytes)} usable flash — lower FPS, quality, or trim`;
    } else if (pct >= 85) {
      status.className = "meter-caption is-warn";
      status.textContent = `Tight fit: ${pct}% of ${formatBytes(b.usableBytes)} usable flash (${formatBytes(b.usableBytes - binaryBytes)} left)`;
    } else {
      status.className = "meter-caption is-ok";
      status.textContent = `Fits: ${pct}% of ${formatBytes(b.usableBytes)} usable flash (${formatBytes(b.usableBytes - binaryBytes)} left)`;
    }
  }

  // Sample 3 real frames from the loaded clip to get accurate MJPEG byte estimate
  function cancelJpegProbe() {
    clearTimeout(probeTimer);
    lastProbeSeq++;
  }

  function scheduleJpegProbe() {
    cancelJpegProbe();
    if (!sourceKind || previewPlaying || isExporting || $("encodingSelect").value !== "mjpeg_dedup") return;
    probeTimer = setTimeout(() => { probeMjpegFrameBytes(); }, 220);
  }

  async function probeMjpegFrameBytes() {
    if (!sourceKind || isExporting || previewPlaying || $("encodingSelect").value !== "mjpeg_dedup") return;
    const seq = ++lastProbeSeq;
    const restoreTime = Number($("scrubRange").value);
    const w = workCanvas.width;
    const h = workCanvas.height;
    const q = Number($("jpegQuality").value);
    const sharpen = $("enableSharpen").checked;
    const fitMode = $("fitMode").value;
    const bgFill = $("bgFill").value;
    probeCanvas.width = w;
    probeCanvas.height = h;

    const times = [
      sourceDuration * 0.1,
      sourceDuration * 0.5,
      sourceDuration * 0.85
    ];
    let total = 0;
    let count = 0;

    for (const t of times) {
      if (seq !== lastProbeSeq || isExporting || previewPlaying || $("encodingSelect").value !== "mjpeg_dedup") return;
      if (sourceKind === "video") {
        await seekVideo(t);
        if (seq !== lastProbeSeq || previewPlaying || isExporting || $("encodingSelect").value !== "mjpeg_dedup") return;
        drawToCtx(probeCtx, videoEl, sourceW, sourceH, w, h, fitMode, bgFill);
      } else {
        const gf = findGifFrameAt(t);
        if (!gf) continue;
        drawToCtx(probeCtx, gf, sourceW, sourceH, w, h, fitMode, bgFill);
      }
      if (sharpen) {
        probeCtx.putImageData(applySharpen(probeCtx.getImageData(0, 0, w, h), 0.2), 0, 0);
      }
      const bytes = await canvasToJpegBytes(probeCanvas, q / 100);
      total += bytes.length;
      count++;
    }

    if (seq === lastProbeSeq && count > 0) {
      probedJpegBytes = { w, h, q, sharpen, bytes: Math.round(total / count) };
      // Restore preview to current scrubber timestamp if video was moved
      if (sourceKind === "video" && !previewPlaying && !isExporting && $("encodingSelect").value === "mjpeg_dedup") {
        await renderPreviewAt(restoreTime);
      }
      updateBudgetUI({ reason: "probe" });
    }
  }

  function autoFitForBoard() {
    if (!activeBoard) return;
    cancelJpegProbe();
    // Pick largest partition slot for the currently selected flash variant
    populateBoardPartitions(activeBoard, true, getActiveFlashBytes());

    if (!activeBoard.mjpeg_capable) {
      const keepEpaper = activeDisplay && activeDisplay.category === "epaper";
      if (keepEpaper) {
        setSelectedCategory("epaper");
        $("encodingSelect").value = activeBoard.sram_bytes <= 2048 ? "mono_lsb" : "mono_msb";
        $("enableDedup").checked = true;
        $("dedupThresh").value = 0.5;
        $("fpsInput").value = 1;
      } else {
        setSelectedCategory("mono_oled");
        const targetPanel = activeBoard.flash_bytes <= 16384 ? "ssd1306_64x48" : "ssd1306_128x64";
        populateDisplays("mono_oled", targetPanel);
        $("encodingSelect").value = activeBoard.sram_bytes <= 2048 ? "mono_lsb" : "mono_msb";
        $("ditherSelect").value = "none";
        $("enableDedup").checked = true;
        $("dedupThresh").value = 0.5;
        $("fpsInput").value = Math.min(12, activeBoard.mono_max_fps || 12);
      }
    } else {
      const recRes = activeBoard.recommended_res || [240, 180];
      $("outWidth").value = recRes[0];
      $("outHeight").value = recRes[1];
      resizeCanvases();
      const maxFps = Math.max(1, getBoardMaxFps());
      $("fpsInput").value = Math.min(maxFps, getUsableFlashBytes() < 1500000 ? 15 : 24);
      if ($("encodingSelect").value === "mjpeg_dedup" && getUsableFlashBytes() < 1500000) {
        $("jpegQuality").value = 72;
        $("jpegQVal").textContent = "72";
      }
    }

    $("fpsVal").textContent = $("fpsInput").value;
    $("dedupVal").textContent = $("dedupThresh").value;
    syncSliderCss($("fpsInput"));
    syncSliderCss($("dedupThresh"));
    syncSliderCss($("jpegQuality"));
    updateAdaptiveControls();
    scheduleJpegProbe();
    updateBudgetUI({ reason: "autofit" });
    schedulePreview();
    showAlert("exportAlert", `Applied compatible settings for ${activeBoard.label}`, "ok");
  }

  // ===================== DISPLAY & ENCODING =====================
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
    const filtered = displayRegistry.filter((d) => d.category === cat);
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
      const target = filtered.find((d) => d.id === preferredId)
        || filtered.find((d) => d.id === "ili9341_320x240")
        || filtered.find((d) => d.id === "sh1106_128x64")
        || filtered[0];
      sel.value = target.id;
      applyDisplay(target);
    }
  }

  function applyDisplay(d) {
    cancelJpegProbe();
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

    // Resize and switch encoding FIRST so getBoardMaxFps() reads the new panel/encoding
    resizeCanvases();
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

    const recFps = (d.recommended_fps && d.recommended_fps[busSel.value]) || (d.category === "epaper" ? 1 : 24);
    const boardMax = getBoardMaxFps() || recFps;
    $("fpsInput").value = Math.min(30, Math.max(0.5, Math.min(recFps, boardMax)));
    $("fpsVal").textContent = $("fpsInput").value;
    syncSliderCss($("fpsInput"));

    $("bezelFrame").dataset.shape = d.shape || "rect";
    $("quirkNote").textContent = d.quirks ? `${d.controller}: ${d.quirks}` : `Controller: ${d.controller}`;
    $("previewDimLabel").textContent = `${d.width}×${d.height}`;

    scheduleJpegProbe();
    updateBudgetUI({ reason: "display" });
    schedulePreview(true);
  }

  function updateAdaptiveControls() {
    const enc = $("encodingSelect").value;
    const isMono = enc.startsWith("mono_");
    const isGray = enc === "gray4_dedup";
    const isColor = enc === "mjpeg_dedup" || enc === "rgb565";
    const isEpaper = activeDisplay && activeDisplay.category === "epaper";

    $("colorControls").hidden = !isColor;
    $("monoControls").hidden = !(isMono || isGray);
    $("monoStyleWrap").hidden = !isMono;
    $("threshWrap").hidden = !isMono;
    $("rgbEndianWrap").hidden = enc !== "rgb565";
    $("oledTintRow").hidden = !isMono || isEpaper;
    const invHint = $("monoInvertHint");
    if (invHint) {
      invHint.textContent = isEpaper
        ? "— keep OFF for dark ink on white paper (GxEPD2)"
        : "— recommended on OLED for light backgrounds";
    }
    $("jpegQuality").closest(".field").hidden = enc !== "mjpeg_dedup";
    $("enableSharpen").closest(".check-row").hidden = enc !== "mjpeg_dedup";
    $("ffWarning").hidden = !(enc === "mjpeg_dedup" && isFirefox && Number($("jpegQuality").value) >= 90);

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

  function drawToCtx(ctx, drawable, sW, sH, targetW, targetH, fitMode, bgFill) {
    ctx.save();
    ctx.fillStyle = bgFill;
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const scale = fitMode === "crop"
      ? Math.max(targetW / sW, targetH / sH)
      : Math.min(targetW / sW, targetH / sH);
    const dw = sW * scale;
    const dh = sH * scale;
    const dx = (targetW - dw) / 2;
    const dy = (targetH - dh) / 2;
    ctx.drawImage(drawable, 0, 0, sW, sH, dx, dy, dw, dh);
    ctx.restore();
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
          const val = src[i + ch] * c - (src[i - 4 + ch] + src[i + 4 + ch] + src[i - w * 4 + ch] + src[i + w * 4 + ch]) * k;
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
    cancelJpegProbe();
    stopPreviewPlay();
    if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = null; }
    videoEl = null;
    gifFrames = null;
    sourceKind = null;
    sourceW = 0;
    sourceH = 0;
    sourceDuration = 0;
    probedJpegBytes = null;
    lastExportBlob = null;
    lastBinBytes = 0;
    lastExportFrames = null;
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
    if (!rawFrames.length) throw new Error("No frames found inside GIF");
    const gw = gif.lsd.width;
    const gh = gif.lsd.height;
    const comp = document.createElement("canvas");
    comp.width = gw; comp.height = gh;
    const compCtx = comp.getContext("2d");
    const patch = document.createElement("canvas");
    const patchCtx = patch.getContext("2d");
    const frames = [];
    let totalMs = 0;
    let prevDisposal = 0;
    let prevDims = null;
    let restoreSnap = null;
    for (const f of rawFrames.slice(0, 900)) {
      if (prevDisposal === 2 && prevDims) {
        compCtx.clearRect(prevDims.left, prevDims.top, prevDims.width, prevDims.height);
      } else if (prevDisposal === 3 && restoreSnap) {
        compCtx.putImageData(restoreSnap, 0, 0);
      }
      if (f.disposalType === 3) {
        restoreSnap = compCtx.getImageData(0, 0, gw, gh);
      }
      patch.width = f.dims.width;
      patch.height = f.dims.height;
      patchCtx.putImageData(new ImageData(new Uint8ClampedArray(f.patch), f.dims.width, f.dims.height), 0, 0);
      compCtx.drawImage(patch, f.dims.left, f.dims.top);
      const snap = document.createElement("canvas");
      snap.width = gw; snap.height = gh;
      snap.getContext("2d").drawImage(comp, 0, 0);
      const delayMs = Math.max(20, f.delay || 100);
      frames.push({ canvas: snap, delayMs, startMs: totalMs });
      totalMs += delayMs;
      prevDisposal = f.disposalType || 0;
      prevDims = f.dims;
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
          v.onerror = () => reject(new Error("Browser could not decode this video codec (try H.264 MP4, WebM, MOV, or GIF)"));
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
      preferredWindowLen = dur;
      $("trimStart").max = dur;
      $("trimStart").value = 0;
      $("trimEnd").max = dur;
      $("trimEnd").value = dur;
      $("trimBox").hidden = false;

      $("scrubRange").min = 0;
      $("scrubRange").max = dur;
      $("scrubRange").value = 0;
      syncSliderCss($("scrubRange"));
      $("scrubRange").disabled = false;
      $("scrubTime").textContent = "0.0s";
      $("btnPrevPlay").disabled = false;
      $("btnConvert").disabled = false;

      updateBudgetUI({ reason: "load" });
      await renderPreviewAt(0);
      scheduleJpegProbe();
    } catch (err) {
      $("sourceMeta").textContent = "Load failed";
      $("dropTitle").textContent = "Drop MP4 / WebM / MOV / GIF here";
      showAlert("sourceError", err.message || String(err), "error");
    }
  }

  function seekVideo(sec) {
    if (!videoEl) return Promise.resolve();
    const el = videoEl;
    const clamped = Math.max(0, Math.min(Math.max(0, sourceDuration - 0.001), sec));
    if (Math.abs(el.currentTime - clamped) < 0.002 && el.readyState >= 2) {
      return Promise.resolve();
    }
    const token = ++lastSeekToken;
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        el.removeEventListener("seeked", onDone);
        el.removeEventListener("error", onDone);
        el.removeEventListener("abort", onDone);
        resolve();
      };
      const onDone = () => {
        if (token === lastSeekToken || settled) cleanup();
      };
      const timer = setTimeout(cleanup, 3000);
      el.addEventListener("seeked", onDone);
      el.addEventListener("error", cleanup, { once: true });
      el.addEventListener("abort", cleanup, { once: true });
      try {
        el.currentTime = clamped;
      } catch (_) {
        cleanup();
      }
    });
  }

  function tintColors() {
    if (activeDisplay && activeDisplay.category === "epaper") {
      // bit=1 represents light paper, bit=0 represents dark ink (GxEPD2 invert=false default)
      return { on: [236, 234, 226], off: [24, 26, 29], top: null };
    }
    if (oledTint === "blue") return { on: [58, 160, 255], off: [3, 7, 15], top: null };
    if (oledTint === "cyan") return { on: [92, 242, 255], off: [3, 12, 14], top: null };
    if (oledTint === "yb") return { on: [58, 160, 255], off: [4, 7, 12], top: [255, 216, 59] };
    return { on: [248, 250, 252], off: [6, 7, 10], top: null };
  }

  async function renderPreviewAt(sec) {
    if (!sourceKind) return;
    if (previewInFlight) {
      previewQueuedSec = sec;
      return;
    }
    previewInFlight = true;
    let targetSec = sec;
    try {
      while (targetSec != null && sourceKind) {
        previewQueuedSec = null;
        const seq = ++lastPreviewSeq;
        const w = workCanvas.width;
        const h = workCanvas.height;
        const fitMode = $("fitMode").value;
        const bgFill = $("bgFill").value;
        const enc = $("encodingSelect").value;
        const wantSharpen = enc === "mjpeg_dedup" && $("enableSharpen").checked;

        let fitInfo;
        if (sourceKind === "video") {
          await seekVideo(targetSec);
          if (seq !== lastPreviewSeq) { targetSec = previewQueuedSec; continue; }
          fitInfo = drawToCtx(workCtx, videoEl, sourceW, sourceH, w, h, fitMode, bgFill);
        } else {
          const frame = findGifFrameAt(targetSec);
          if (!frame) break;
          fitInfo = drawToCtx(workCtx, frame, sourceW, sourceH, w, h, fitMode, bgFill);
        }
        if (fitInfo) {
          $("previewNote").textContent = fitMode === "crop"
            ? `No stretch · cropped to fill ${w}×${h} from ${sourceW}×${sourceH}`
            : `No stretch · active image ${fitInfo.dw}×${fitInfo.dh} centered inside ${w}×${h}`;
        }

        if (wantSharpen) {
          const sharpened = applySharpen(workCtx.getImageData(0, 0, w, h), 0.2);
          workCtx.putImageData(sharpened, 0, 0);
        }

        if (enc.startsWith("mono_") || enc === "gray4_dedup") {
          const imgData = workCtx.getImageData(0, 0, w, h);
          const copy = new Uint8Array(imgData.data);
          let res;
          try {
            res = await runWorker("preview", {
              cmd: "preview",
              payload: {
                rgba: copy.buffer,
                width: w,
                height: h,
                encoding: enc,
                thresh: Number($("monoThresh").value),
                invert: $("monoInvert").checked,
                dither: $("ditherSelect").value
              }
            }, [copy.buffer], 6000);
          } catch (err) {
            console.warn("Preview worker error:", err);
            targetSec = previewQueuedSec;
            continue;
          }
          if (seq !== lastPreviewSeq || res.width !== w || res.height !== h) {
            targetSec = previewQueuedSec;
            continue;
          }

          const out = previewCtx.createImageData(w, h);
          const d = out.data;
          if (res.bits && res.bits.length === w * h) {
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
          // Direct canvas blit avoids GPU->CPU readback on color TFT preview
          previewCtx.drawImage(workCanvas, 0, 0);
        }

        targetSec = previewQueuedSec;
      }
    } finally {
      previewInFlight = false;
    }
  }

  let previewDebounce = null;
  function schedulePreview(immediate) {
    clearTimeout(previewDebounce);
    if (!sourceKind) return;
    if (immediate) {
      renderPreviewAt(Number($("scrubRange").value));
      return;
    }
    previewDebounce = setTimeout(() => {
      if (sourceKind) renderPreviewAt(Number($("scrubRange").value));
    }, 24);
  }

  function stopPreviewPlay() {
    previewPlaying = false;
    clearTimeout(previewTimer);
    $("btnPrevPlay").textContent = "Play";
  }

  function togglePreviewPlay() {
    if (!sourceKind) return;
    if (previewPlaying) { stopPreviewPlay(); return; }
    cancelJpegProbe();
    previewPlaying = true;
    $("btnPrevPlay").textContent = "Pause";
    const startT = Number($("trimStart").value);
    const endT = Math.max(startT + 0.1, Number($("trimEnd").value));
    let cur = Number($("scrubRange").value);
    if (cur < startT || cur >= endT) cur = startT;

    const tick = async () => {
      if (!previewPlaying || !sourceKind) return;
      const t0 = performance.now();
      const fps = Math.max(0.5, Math.min(20, Number($("fpsInput").value)));
      const step = 1 / fps;
      const liveStart = Number($("trimStart").value);
      const liveEnd = Math.max(liveStart + 0.1, Number($("trimEnd").value));
      $("scrubRange").value = cur.toFixed(2);
      syncSliderCss($("scrubRange"));
      $("scrubTime").textContent = `${cur.toFixed(1)}s`;
      await renderPreviewAt(cur);
      if (!previewPlaying) return;
      cur += step;
      if (cur > liveEnd) cur = liveStart;
      const elapsed = performance.now() - t0;
      const delay = Math.max(16, step * 1000 - elapsed);
      previewTimer = setTimeout(tick, delay);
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

  // ===================== EXPORT PIPELINE =====================
  async function convertAndExport() {
    if (!sourceKind || isExporting) return;
    if (activeBoard && !activeBoard.is_custom) {
      const f = getActiveFlashBytes(), s = getActiveSramBytes(), p = getActivePsramBytes();
      const vf = activeBoard.valid_flash_bytes || [activeBoard.flash_bytes];
      const vs = activeBoard.valid_sram_bytes || [activeBoard.sram_bytes];
      const vp = activeBoard.valid_psram_bytes || [activeBoard.psram_bytes || 0];
      const maxFlash = Math.max(...vf);
      const maxPsram = Math.max(0, ...vp);
      if (f > maxFlash || !vs.includes(s) || p > maxPsram) {
        showAlert("exportAlert", `Blocked: selected memory exceeds hardware max (${formatShortBytes(maxFlash)} flash / ${maxPsram > 0 ? formatShortBytes(maxPsram) + " PSRAM" : "no PSRAM"})`, "error");
        return;
      }
    }

    cancelJpegProbe();
    stopPreviewPlay();
    const budgetCheck = computeBoardBudget();
    if (budgetCheck.mjpegUnsupported) {
      showAlert("exportAlert", `Blocked: ${activeBoard.mcu} cannot decode MJPEG — click Auto-fit or switch to 1-bit Mono OLED`, "error");
      return;
    }
    if (budgetCheck.flashTooTiny) {
      showAlert("exportAlert", "Blocked: 1 frame exceeds usable flash on this board — lower resolution or click Auto-fit", "error");
      return;
    }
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

    if (totalFrames > 1800) {
      isExporting = false;
      $("btnConvert").disabled = false;
      $("btnCancel").hidden = true;
      $("exportProgressWrap").hidden = true;
      showAlert("exportAlert", `That is ${totalFrames} frames (safety limit is 1,800). Trim the clip or lower Output FPS first`, "error");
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
        if (exportCancelled) throw new Error("Export cancelled");
        const t = Math.min(endSec, startSec + i / fps);
        $("exportProgressLabel").textContent = `Processing frame ${i + 1} / ${totalFrames} (${t.toFixed(2)}s)`;
        $("exportProgress").value = Math.round(((i + 1) / totalFrames) * 90);

        if (sourceKind === "video") {
          await seekVideo(t);
          drawToCtx(workCtx, videoEl, sourceW, sourceH, w, h, fitMode, bgFill);
        } else {
          drawToCtx(workCtx, findGifFrameAt(t), sourceW, sourceH, w, h, fitMode, bgFill);
        }

        let imgData = workCtx.getImageData(0, 0, w, h);
        if (enc === "mjpeg_dedup" && sharpen) {
          imgData = applySharpen(imgData, 0.2);
          workCtx.putImageData(imgData, 0, 0);
        }

        const currRgba = new Uint8Array(imgData.data);
        let isNew = true;
        if (enableDedup && lastRgba) {
          const diff = meanAbsDiffRgbLocal(currRgba, lastRgba);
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
            if (!sameAsPrev) uniqueBytesList.push(bytes);
            lastRgba = currRgba;
          }
        }
        frameMap.push(uniqueBytesList.length - 1);
      }

      $("exportProgressLabel").textContent = "Assembling video_data.h";
      $("exportProgress").value = 95;

      const boardMem = `${formatShortBytes(getActiveFlashBytes())} flash / ${getActiveSramBytes() > 0 ? formatShortBytes(getActiveSramBytes()) : "0"} SRAM${getActivePsramBytes() > 0 ? " + " + formatShortBytes(getActivePsramBytes()) + " PSRAM" : ""}`;
      const res = await runWorker("assemble", {
        cmd: "assemble",
        payload: {
          meta: {
            boardLabel: activeBoard ? activeBoard.label : "Custom board",
            boardMem,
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
      lastExportFrames = `${res.totalFrames} → ${res.uniqueCount}`;
      $("statBinLabel").textContent = "Flash binary";
      $("statBin").textContent = formatBytes(res.binaryBytes);
      $("statText").textContent = formatBytes(res.textBytes);
      $("statFrames").textContent = lastExportFrames;
      if (enc === "mjpeg_dedup" && res.subsampling) {
        $("statFormat").textContent = `MJPEG (${res.subsampling})`;
      }

      updateFlashMeter(res.binaryBytes);
      $("btnDownloadAgain").disabled = false;
      triggerDownload(lastExportBlob, "video_data.h");
      $("exportProgress").value = 100;
      $("exportProgressLabel").textContent = "Done";
      showAlert("exportAlert", `Exported video_data.h (${formatBytes(res.binaryBytes)} binary, ${res.totalFrames} to ${res.uniqueCount} unique frames)`, "ok");
    } catch (err) {
      showAlert("exportAlert", err.message || String(err), "error");
    } finally {
      isExporting = false;
      $("btnConvert").disabled = !sourceKind;
      $("btnCancel").hidden = true;
    }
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
      return `// Drop-in compatible with JPEGDEC (v1.8.2+) on ESP32 / RP2040 / Teensy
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
    int32_t waitMs = (int32_t)(t0 + (uint32_t)(i + 1) * VIDEO_FRAME_MS - millis());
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
    u8g2.firstPage();
    do {
      u8g2.drawXBMP(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, epd_bitmap_allArray[i]);
    } while (u8g2.nextPage());
    int32_t waitMs = (int32_t)(t0 + (uint32_t)(i + 1) * VIDEO_FRAME_MS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`
        : `// U8g2 + deduplicated FRAME_MAP[] (LSB-first XBM, page-buffer safe for AVR)
#include <U8g2lib.h>
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  uint16_t last = 0xFFFF;
  for (uint16_t i = 0; i < VIDEO_TIMELINE_LEN; i++) {
    uint16_t u = pgm_read_word(&FRAME_MAP[i]);
    if (u != last) {
      uint32_t off = pgm_read_dword(&FRAME_OFFSETS[u]);
      u8g2.firstPage();
      do {
        u8g2.drawXBMP(0, 0, VIDEO_WIDTH, VIDEO_HEIGHT, VIDEO_DATA + off);
      } while (u8g2.nextPage());
      last = u;
    }
    int32_t waitMs = (int32_t)(t0 + (uint32_t)(i + 1) * VIDEO_FRAME_MS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`;
    }

    if (enc === "mono_msb" || enc === "mono_vert") {
      const isEp = activeDisplay && activeDisplay.category === "epaper";
      const fgNote = isEp ? "GxEPD_WHITE /* background=GxEPD_BLACK, or invert=ON + GxEPD_BLACK */" : "1";
      return style === "plain_array"
        ? `// Adafruit_SSD1306 / Adafruit_SH110X / GxEPD2 + plain array (MSB-first)
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  for (uint16_t i = 0; i < epd_bitmap_allArray_LEN; i++) {
    display.clearDisplay();
    display.drawBitmap(0, 0, epd_bitmap_allArray[i], VIDEO_WIDTH, VIDEO_HEIGHT, ${fgNote});
    display.display();
    int32_t waitMs = (int32_t)(t0 + (uint32_t)(i + 1) * VIDEO_FRAME_MS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`
        : `// Adafruit_SSD1306 / Adafruit_SH110X / GxEPD2 + deduplicated FRAME_MAP[]
#include "video_data.h"

void loop() {
  uint32_t t0 = millis();
  uint16_t last = 0xFFFF;
  for (uint16_t i = 0; i < VIDEO_TIMELINE_LEN; i++) {
    uint16_t u = pgm_read_word(&FRAME_MAP[i]);
    if (u != last) {
      uint32_t off = pgm_read_dword(&FRAME_OFFSETS[u]);
      display.clearDisplay();
      display.drawBitmap(0, 0, VIDEO_DATA + off, VIDEO_WIDTH, VIDEO_HEIGHT, ${fgNote});
      display.display();
      last = u;
    }
    int32_t waitMs = (int32_t)(t0 + (uint32_t)(i + 1) * VIDEO_FRAME_MS - millis());
    if (waitMs > 0) delay(waitMs);
  }
}`;
    }

    return `// See the header comment at the top of your exported video_data.h
// for exact VIDEO_WIDTH, VIDEO_HEIGHT, VIDEO_FPS, FRAME_MAP, FRAME_OFFSETS, and VIDEO_DATA`;
  }

  function updateSnippetModal() {
    $("snippetCode").textContent = getUsageSnippet();
  }

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(getUsageSnippet());
      showAlert("exportAlert", "Copied matching C++ usage snippet to clipboard", "ok");
    } catch (_) {
      $("snippetDialog").showModal();
    }
  }

  function applyQuickPreset(name) {
    const enc = $("encodingSelect").value;
    const isMjpeg = enc === "mjpeg_dedup";
    const isMono = enc.startsWith("mono_");
    const isEpaper = activeDisplay && activeDisplay.category === "epaper";
    if (name === "gif") {
      $("fpsInput").value = isEpaper ? 1 : (isMono ? 15 : 20);
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.2;
      if (isMjpeg) { $("jpegQuality").value = 82; $("enableSharpen").checked = false; }
      else if (isMono) { $("monoThresh").value = 140; $("ditherSelect").value = "none"; }
    } else if (name === "lyric") {
      $("fpsInput").value = isEpaper ? 1 : (isMono ? 20 : 30);
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.3;
      if (isMjpeg) { $("jpegQuality").value = 89; $("enableSharpen").checked = false; }
      else if (isMono) { $("monoInvert").checked = !isEpaper; $("monoThresh").value = 145; $("ditherSelect").value = "none"; }
    } else if (name === "anime") {
      $("fpsInput").value = isEpaper ? 1 : 15;
      $("enableDedup").checked = false;
      $("dedupThresh").value = 0;
      if (isMjpeg) { $("jpegQuality").value = 75; $("enableSharpen").checked = true; }
      else if (isMono) { $("monoInvert").checked = false; $("ditherSelect").value = "fs"; }
    } else if (name === "tiny") {
      $("fpsInput").value = isEpaper ? 0.5 : (isMono ? 12 : 10);
      $("enableDedup").checked = true;
      $("dedupThresh").value = 0.8;
      if (isMjpeg) {
        $("jpegQuality").value = 60;
        $("outWidth").value = 240;
        $("outHeight").value = 180;
        resizeCanvases();
      } else if (isMono) {
        $("ditherSelect").value = "none";
      }
    }
    $("fpsVal").textContent = $("fpsInput").value;
    $("dedupVal").textContent = $("dedupThresh").value;
    $("jpegQVal").textContent = $("jpegQuality").value;
    $("monoThreshVal").textContent = $("monoThresh").value;
    ["fpsInput", "dedupThresh", "jpegQuality", "monoThresh"].forEach((id) => syncSliderCss($(id)));
    updateAdaptiveControls();
    scheduleJpegProbe();
    updateBudgetUI({ reason: "preset" });
    schedulePreview(true);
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

    // Linked Start / End sliders
    $("trimStart").addEventListener("input", () => {
      enforceTrimBudget({ changedHandle: "start" });
      const s = Number($("trimStart").value);
      $("scrubRange").value = s;
      syncSliderCss($("scrubRange"));
      $("scrubTime").textContent = `${s.toFixed(1)}s`;
      updateBudgetUI({ reason: "start" });
      schedulePreview();
    });

    $("trimEnd").addEventListener("input", () => {
      enforceTrimBudget({ changedHandle: "end" });
      const e = Number($("trimEnd").value);
      $("scrubRange").value = e;
      syncSliderCss($("scrubRange"));
      $("scrubTime").textContent = `${e.toFixed(1)}s`;
      updateBudgetUI({ reason: "end" });
      schedulePreview();
    });

    $("btnFillBudget").addEventListener("click", () => {
      if (!sourceKind) return;
      enforceTrimBudget({ changedHandle: "fill" });
      updateBudgetUI({ reason: "fill" });
    });

    document.querySelectorAll(".chip[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyQuickPreset(btn.dataset.preset));
    });

    // Board family filter tabs
    document.querySelectorAll("#boardFamilyRow [data-family]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeBoardFamily = btn.dataset.family;
        document.querySelectorAll("#boardFamilyRow [data-family]").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        populateBoards(activeBoardFamily, activeBoard ? activeBoard.id : null);
      });
    });

    $("boardSelect").addEventListener("change", () => {
      const found = boardRegistry.find((b) => b.id === $("boardSelect").value);
      if (found) applyBoard(found, true);
    });

    // Valid variant or custom board Flash / SRAM / PSRAM selection
    ["boardFlashSelect", "boardSramSelect", "boardPsramSelect"].forEach((id) => {
      $(id).addEventListener("change", () => {
        if (!activeBoard) return;
        customMemoryEdited = Boolean(activeBoard.is_custom);
        const flash = getActiveFlashBytes();
        const sram = getActiveSramBytes();
        const psram = getActivePsramBytes();
        if (id === "boardFlashSelect") {
          populateBoardPartitions(activeBoard, false, flash);
        }
        const flashText = formatShortBytes(flash);
        const ramText = sram > 0 ? formatShortBytes(sram) : "Flash-only";
        const psramText = psram > 0 ? ` + ${formatShortBytes(psram)} PSRAM` : "";
        $("boardNote").textContent = activeBoard.is_custom
          ? `Custom memory · ${flashText} flash · ${ramText} RAM${psramText}`
          : `${activeBoard.mcu} · ${flashText} flash · ${ramText} RAM${psramText}. ${activeBoard.notes || ""}`;
        const maxFps = getBoardMaxFps();
        if (maxFps > 0 && Number($("fpsInput").value) > maxFps) {
          $("fpsInput").value = maxFps;
          $("fpsVal").textContent = maxFps;
          syncSliderCss($("fpsInput"));
        }
        scheduleJpegProbe();
        updateBudgetUI({ reason: "memory" });
      });
    });

    $("boardPartitionSelect").addEventListener("change", () => updateBudgetUI({ reason: "partition" }));
    $("btnAutoFit").addEventListener("click", autoFitForBoard);

    document.querySelectorAll('input[name="category"]').forEach((radio) => {
      radio.addEventListener("change", () => populateDisplays(getSelectedCategory()));
    });

    $("displaySelect").addEventListener("change", () => {
      const found = displayRegistry.find((d) => d.id === $("displaySelect").value);
      if (found) applyDisplay(found);
    });

    $("busSelect").addEventListener("change", () => {
      const maxFps = getBoardMaxFps();
      if (maxFps > 0 && Number($("fpsInput").value) > maxFps) {
        $("fpsInput").value = maxFps;
        $("fpsVal").textContent = maxFps;
        syncSliderCss($("fpsInput"));
      }
      updateBudgetUI({ reason: "bus" });
    });

    ["outWidth", "outHeight"].forEach((id) => {
      $(id).addEventListener("input", () => {
        clearTimeout(resizeDebounce);
        resizeDebounce = setTimeout(() => {
          resizeCanvases();
          scheduleJpegProbe();
          updateBudgetUI({ reason: "res" });
          schedulePreview(true);
        }, 180);
      });
      $(id).addEventListener("change", () => {
        clearTimeout(resizeDebounce);
        const isW = id === "outWidth";
        const clamped = clampInt($(id).value, 16, isW ? 800 : 600, isW ? 320 : 240);
        $(id).value = clamped;
        resizeCanvases();
        scheduleJpegProbe();
        updateBudgetUI({ reason: "res" });
        schedulePreview(true);
      });
    });

    ["fitMode", "bgFill", "ditherSelect", "monoInvert", "enableSharpen"].forEach((id) => $(id).addEventListener("change", () => {
      scheduleJpegProbe();
      updateBudgetUI({ reason: "opt" });
      schedulePreview(true);
    }));

    $("encodingSelect").addEventListener("change", () => {
      cancelJpegProbe();
      updateAdaptiveControls();
      scheduleJpegProbe();
      updateBudgetUI({ reason: "enc" });
      schedulePreview(true);
    });
    $("monoExportStyle").addEventListener("change", () => {
      updateSnippetModal();
      updateBudgetUI({ reason: "style" });
    });

    $("fpsInput").addEventListener("input", () => {
      $("fpsVal").textContent = $("fpsInput").value;
      updateBudgetUI({ reason: "fps" });
    });
    $("dedupThresh").addEventListener("input", () => {
      $("dedupVal").textContent = $("dedupThresh").value;
      updateBudgetUI({ reason: "dedup" });
    });
    $("jpegQuality").addEventListener("input", () => {
      $("jpegQVal").textContent = $("jpegQuality").value;
      updateAdaptiveControls();
      scheduleJpegProbe();
      updateBudgetUI({ reason: "quality" });
    });
    $("monoThresh").addEventListener("input", () => {
      $("monoThreshVal").textContent = $("monoThresh").value;
      updateBudgetUI({ reason: "thresh" });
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

    $("btnConvert").addEventListener("click", convertAndExport);
    $("btnCancel").addEventListener("click", () => { exportCancelled = true; });
    $("btnDownloadAgain").addEventListener("click", () => { if (lastExportBlob) triggerDownload(lastExportBlob, "video_data.h"); });
    $("btnCopySnippet").addEventListener("click", copySnippet);
    $("btnOpenSnippet").addEventListener("click", () => { updateSnippetModal(); $("snippetDialog").showModal(); });
    $("btnModalCopy").addEventListener("click", copySnippet);
    $("btnOpenSearch").addEventListener("click", () => $("customDialog").showModal());
    $("btnOpenBoardSearch").addEventListener("click", () => $("boardDialog").showModal());
    $("btnSyncRegistry").addEventListener("click", async () => {
      const badge = $("registryBadge");
      badge.textContent = "Syncing…";
      const [dispRes, boardRes] = await Promise.all([
        window.DisplayRegistry.loadRegistry(),
        window.BoardRegistry.loadRegistry()
      ]);
      displayRegistry = dispRes.data.displays.slice();
      boardRegistry = boardRes.data.boards.slice();
      badge.textContent = `${displayRegistry.length} panels · ${boardRegistry.length} boards`;
      badge.classList.toggle("is-online", dispRes.status === "online" && boardRes.status === "online");
      badge.classList.toggle("is-offline", !(dispRes.status === "online" && boardRes.status === "online"));
      populateBoards(activeBoardFamily, activeBoard ? activeBoard.id : "common_esp32");
      showAlert("exportAlert", `Synced ${displayRegistry.length} panels and ${boardRegistry.length} boards`, "ok");
    });

    // Display GitHub search
    $("btnSearchGh").addEventListener("click", async () => {
      const q = $("icSearchInput").value.trim();
      const box = $("ghSearchResults");
      if (!q) return;
      box.textContent = "Searching GitHub…";
      try {
        const items = await window.DisplayRegistry.searchGitHubDisplays(q);
        box.innerHTML = "";
        if (!items.length) { box.textContent = "No matching Arduino/ESP32 display repos found"; return; }
        for (const it of items) {
          const a = document.createElement("a");
          a.href = it.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `${it.name} (${it.stars} stars) — ${it.description}`;
          box.appendChild(a);
        }
      } catch (err) {
        box.textContent = err.message || String(err);
      }
    });

    // Board GitHub search
    $("btnSearchBoardsGh").addEventListener("click", async () => {
      const q = $("boardSearchInput").value.trim();
      const box = $("ghBoardResults");
      if (!q) return;
      box.textContent = "Searching GitHub…";
      try {
        const items = await window.BoardRegistry.searchGitHubBoards(q);
        box.innerHTML = "";
        if (!items.length) { box.textContent = "No matching board repos found"; return; }
        for (const it of items) {
          const a = document.createElement("a");
          a.href = it.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = `${it.name} (${it.stars} stars) — ${it.description}`;
          box.appendChild(a);
        }
      } catch (err) {
        box.textContent = err.message || String(err);
      }
    });

    // Apply custom display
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
        quirks: "Custom panel — double-check your display driver offsets and rotation",
        libraries: []
      };
      displayRegistry.push(custom);
      setSelectedCategory(cat);
      populateDisplays(cat, custom.id);
      updateSubmitDisplayLink(custom);
      $("customDialog").close();
    });

    // Apply custom board (unlocked full range)
    $("btnApplyCustomBoard").addEventListener("click", () => {
      const name = $("custBoardName").value.trim() || "Custom Board";
      const arch = $("custBoardArch").value;
      const flashBytes = clampInt($("custBoardFlashKB").value, 16, 131072, 4096) * 1024;
      const sramBytes = clampInt($("custBoardSramKB").value, 0, 16384, 512) * 1024;
      const psramBytes = clampInt($("custBoardPsramMB").value, 0, 64, 0) * 1048576;
      const mjpegCapable = arch === "esp32" || arch === "esp8266" || arch === "rp2040" || arch === "teensy";
      const board = {
        id: `custom_board_${Date.now()}`,
        family: "More",
        is_custom: true,
        lock_specs: false,
        valid_flash_bytes: [16384, 32768, 65536, 131072, 262144, 524288, 1048576, 2097152, 4194304, 8388608, 16777216, 33554432, 67108864, flashBytes],
        valid_sram_bytes: [0, 1024, 2048, 8192, 20480, 32768, 81920, 131072, 270336, 327680, 393216, 409600, 524288, 532480, 786432, 1048576, sramBytes],
        valid_psram_bytes: [0, 2097152, 4194304, 8388608, 16777216, 33554432, psramBytes],
        label: name,
        mcu: name,
        arch,
        flash_bytes: flashBytes,
        sram_bytes: sramBytes,
        psram_bytes: psramBytes,
        bootloader_bytes: arch === "avr" ? 2048 : 0,
        core_reserve_bytes: arch === "avr" ? 14336 : arch === "esp8266" ? 320000 : arch === "esp32" ? 420000 : arch === "rp2040" ? 220000 : 48000,
        spi_mhz: arch === "avr" ? 8 : arch === "esp32" ? 40 : 24,
        i2c_khz: 400,
        mjpeg_capable: mjpegCapable,
        mjpeg_max_fps: arch === "teensy" ? 30 : arch === "esp32" ? 24 : arch === "rp2040" ? 18 : arch === "esp8266" ? 10 : 0,
        mono_max_fps: arch === "avr" ? 15 : 30,
        recommended_cat: mjpegCapable && flashBytes >= 1048576 ? "color_tft" : "mono_oled",
        recommended_res: mjpegCapable && flashBytes >= 1048576 ? [240, 240] : [128, 64],
        partitions: defaultPartitionsForFlash(flashBytes, arch),
        notes: "Custom unlocked board definition"
      };
      boardRegistry.push(board);
      activeBoardFamily = "All";
      document.querySelectorAll("#boardFamilyRow [data-family]").forEach((b) => {
        const active = b.dataset.family === "All";
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      populateBoards("All", board.id);
      updateSubmitBoardLink(board);
      $("boardDialog").close();
    });

    ["custName", "custW", "custH", "custCat", "custShape"].forEach((id) => {
      $(id).addEventListener("input", () => {
        updateSubmitDisplayLink({
          label: $("custName").value.trim() || "New Display",
          width: $("custW").value,
          height: $("custH").value,
          category: $("custCat").value,
          shape: $("custShape").value
        });
      });
    });

    ["custBoardName", "custBoardArch", "custBoardFlashKB", "custBoardSramKB", "custBoardPsramMB"].forEach((id) => {
      $(id).addEventListener("input", () => {
        updateSubmitBoardLink({
          label: $("custBoardName").value.trim() || "New Board",
          arch: $("custBoardArch").value,
          flash_bytes: Number($("custBoardFlashKB").value) * 1024,
          sram_bytes: Number($("custBoardSramKB").value) * 1024,
          psram_bytes: Number($("custBoardPsramMB").value) * 1048576
        });
      });
    });

    wireDialogLightDismiss();
  }

  function updateSubmitDisplayLink(d) {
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

  function updateSubmitBoardLink(b) {
    const title = encodeURIComponent(`Add board: ${b.label}`);
    const body = encodeURIComponent(
      `\`\`\`json\n${JSON.stringify({
        id: (b.label || "custom_board").toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        family: "More",
        label: b.label,
        arch: b.arch,
        flash_bytes: b.flash_bytes,
        sram_bytes: b.sram_bytes,
        psram_bytes: b.psram_bytes
      }, null, 2)}\n\`\`\``
    );
    $("btnSubmitBoardIssue").href = `https://github.com/Pokemonarmy360/esp32-video2h/issues/new?title=${title}&body=${body}`;
  }

  async function init() {
    wireEvents();
    const [dispRes, boardRes] = await Promise.all([
      window.DisplayRegistry.loadRegistry(),
      window.BoardRegistry.loadRegistry()
    ]);
    displayRegistry = dispRes.data.displays.slice();
    boardRegistry = boardRes.data.boards.slice();

    const badge = $("registryBadge");
    badge.textContent = `${displayRegistry.length} panels · ${boardRegistry.length} boards`;
    const allOnline = dispRes.status === "online" && boardRes.status === "online";
    badge.classList.add(allOnline ? "is-online" : "is-offline");

    populateBoards("All", "common_esp32");
    populateDisplays("color_tft", "ili9341_320x240");
    updateBudgetUI({ reason: "init" });
    updateSubmitDisplayLink({ label: "GC9D01", width: 160, height: 160, category: "color_tft", shape: "rect" });
    updateSubmitBoardLink({ label: "Custom Board", arch: "esp32", flash_bytes: 4194304, sram_bytes: 524288, psram_bytes: 0 });
  }

  init();
})();
