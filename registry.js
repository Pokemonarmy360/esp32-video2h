/* Offline fallback display & board registries + live fetch from displays.json / boards.json + GitHub search */
(function () {
  const DISPLAY_CACHE_KEY = "esp32_video2h_registry_v1";
  const BOARD_CACHE_KEY = "esp32_video2h_boards_v1";

  const FALLBACK_DISPLAYS = {
    schema_version: "1.0",
    registry_version: "offline-bundled",
    displays: [
      { id: "ssd1306_72x40", category: "mono_oled", tier: "Small OLED", label: '0.42" Micro OLED (72×40)', controller: "SSD1306", width: 72, height: 40, aspect: "9:5", shape: "rect", default_encoding: "mono_msb", buses: ["i2c"], recommended_fps: { i2c: 25 }, quirks: "Often offset inside 128×64 controller RAM depending on breakout.", libraries: ["U8g2", "Adafruit_SSD1306", "OneBitDisplay"] },
      { id: "ssd1306_64x48", category: "mono_oled", tier: "Small OLED", label: '0.66" Mini OLED (64×48)', controller: "SSD1306", width: 64, height: 48, aspect: "4:3", shape: "rect", default_encoding: "mono_msb", buses: ["i2c"], recommended_fps: { i2c: 30 }, quirks: "Common on D1 Mini shields; column offset 32 in raw SSD1306.", libraries: ["U8g2", "Adafruit_SSD1306", "OneBitDisplay"] },
      { id: "ssd1306_128x32", category: "mono_oled", tier: "Small OLED", label: '0.91" Bar OLED (128×32)', controller: "SSD1306", width: 128, height: 32, aspect: "4:1", shape: "rect", default_encoding: "mono_msb", buses: ["i2c", "spi"], recommended_fps: { i2c: 25, spi: 30 }, quirks: "512 bytes/frame — very fast over 400 kHz I2C.", libraries: ["Adafruit_SSD1306", "U8g2", "Arduino_GFX", "OneBitDisplay"] },
      { id: "ssd1306_128x64", category: "mono_oled", tier: "Standard OLED", label: '0.96" Classic OLED — White / Blue / Y+B (128×64)', controller: "SSD1306", width: 128, height: 64, aspect: "2:1", shape: "rect", default_encoding: "mono_msb", buses: ["i2c", "spi"], recommended_fps: { i2c: 20, spi: 30 }, quirks: "Blue or yellow+blue OLEDs are still 1-bit monochrome (1 = lit pixel, 0 = black).", libraries: ["Adafruit_SSD1306", "U8g2", "Arduino_GFX", "OneBitDisplay"] },
      { id: "sh1106_128x64", category: "mono_oled", tier: "Big OLED", label: '1.3" Big OLED — White / Blue (128×64)', controller: "SH1106", width: 128, height: 64, aspect: "2:1", shape: "rect", default_encoding: "mono_msb", buses: ["i2c", "spi"], recommended_fps: { i2c: 20, spi: 30 }, quirks: "SH1106 internal RAM is 132×64 — use an SH1106 driver (+2 px col offset), not SSD1306.", libraries: ["Adafruit_SH110X", "U8g2", "Arduino_GFX", "OneBitDisplay"] },
      { id: "ssd1309_128x64", category: "mono_oled", tier: "Big OLED", label: '2.42" Large OLED (128×64)', controller: "SSD1309", width: 128, height: 64, aspect: "2:1", shape: "rect", default_encoding: "mono_msb", buses: ["spi", "i2c"], recommended_fps: { spi: 30, i2c: 20 }, quirks: "Largely command-compatible with SSD1306.", libraries: ["U8g2", "Arduino_GFX"] },
      { id: "sh1107_128x128", category: "mono_oled", tier: "High-Density OLED", label: '1.3" / 1.5" Square HD OLED (128×128)', controller: "SH1107", width: 128, height: 128, aspect: "1:1", shape: "rect", default_encoding: "mono_msb", buses: ["spi", "i2c"], recommended_fps: { spi: 30, i2c: 12 }, quirks: "2,048 bytes/frame — SPI recommended above 12 FPS.", libraries: ["Adafruit_SH110X", "U8g2", "OneBitDisplay"] },
      { id: "ssd1327_128x128", category: "gray_color_oled", tier: "Grayscale OLED", label: '1.5" 16-Shade Grayscale OLED (128×128)', controller: "SSD1327", width: 128, height: 128, aspect: "1:1", shape: "rect", default_encoding: "gray4_dedup", buses: ["spi", "i2c"], recommended_fps: { spi: 25, i2c: 6 }, quirks: "4-bit packed grayscale (2 px/byte = 8,192 B/frame).", libraries: ["U8g2", "Adafruit_SSD1327"] },
      { id: "ssd1351_128x128", category: "gray_color_oled", tier: "Color OLED", label: '1.5" Color RGB OLED (128×128)', controller: "SSD1351", width: 128, height: 128, aspect: "1:1", shape: "rect", default_encoding: "mjpeg_dedup", buses: ["spi"], recommended_fps: { spi: 25 }, quirks: "RGB565 color OLED; MJPEG saves ~4–6× flash over raw RGB565.", libraries: ["Adafruit_SSD1351", "Arduino_GFX"] },
      { id: "ili9341_320x240", category: "color_tft", tier: "Classic 4:3 TFT", label: '2.0" / 2.4" / 2.8" / 3.2" ILI9341 (320×240)', controller: "ILI9341", width: 320, height: 240, aspect: "4:3", shape: "rect", default_encoding: "mjpeg_dedup", buses: ["spi"], recommended_fps: { spi: 30 }, quirks: "Drop-in compatible with love-me-not-esp32-tft.ino (JPEGDEC + dedup).", libraries: ["Adafruit_ILI9341", "TFT_eSPI", "LovyanGFX", "Arduino_GFX"] },
      { id: "st7789_240x240", category: "color_tft", tier: "Square TFT (1:1)", label: '1.3" / 1.54" Square IPS (240×240)', controller: "ST7789", width: 240, height: 240, aspect: "1:1", shape: "rect", default_encoding: "mjpeg_dedup", buses: ["spi"], recommended_fps: { spi: 25 }, quirks: "Exact match for square 1:1 edits.", libraries: ["Adafruit_ST7735", "TFT_eSPI", "LovyanGFX", "Arduino_GFX"] },
      { id: "gc9a01_240x240", category: "color_tft", tier: "Round TFT", label: '1.28" Round Circular IPS (240×240)', controller: "GC9A01", width: 240, height: 240, aspect: "1:1", shape: "round", default_encoding: "mjpeg_dedup", buses: ["spi"], recommended_fps: { spi: 25 }, quirks: "Circular mask over 240×240 square buffer — keep text inside the ring.", libraries: ["TFT_eSPI", "LovyanGFX", "Arduino_GFX", "Adafruit_GC9A01A"] },
      { id: "ili9488_480x320", category: "color_tft", tier: "Large 3.5\"–4.0\" TFT", label: '3.5" Large TFT (480×320)', controller: "ILI9488", width: 480, height: 320, aspect: "3:2", shape: "rect", default_encoding: "mjpeg_dedup", buses: ["spi"], recommended_fps: { spi: 15 }, quirks: "SPI ILI9488 often uses 18-bit RGB666 in driver; JPEG stays unchanged.", libraries: ["TFT_eSPI", "LovyanGFX", "Arduino_GFX"] },
      { id: "epd_213_250x122", category: "epaper", tier: "E-Paper", label: '2.13" Badge E-Paper (250×122)', controller: "SSD1680 / IL3829", width: 250, height: 122, aspect: "~2:1", shape: "rect", default_encoding: "mono_msb", buses: ["spi"], recommended_fps: { spi: 1 }, quirks: "Use low FPS (0.5–2 FPS) and dithering.", libraries: ["GxEPD2"] }
    ]
  };

  const FALLBACK_BOARDS = {
    schema_version: "1.0",
    registry_version: "offline-bundled",
    boards: [
      { id: "common_arduino_nano", family: "Common", is_common: true, lock_specs: false, valid_flash_bytes: [16384, 32768], valid_sram_bytes: [1024, 2048], valid_psram_bytes: [0], label: "Common Arduino Nano (ATmega328P · lowest spec)", mcu: "ATmega328P", arch: "avr", flash_bytes: 32768, sram_bytes: 2048, psram_bytes: 0, bootloader_bytes: 2048, core_reserve_bytes: 14336, spi_mhz: 8, i2c_khz: 400, mjpeg_capable: false, mjpeg_max_fps: 0, mono_max_fps: 15, recommended_cat: "mono_oled", recommended_res: [128, 64], partitions: [{ id: "avr_32k_std", label: "30 KB usable (2 KB bootloader)", app_bytes: 30720 }], notes: "Only ~16 KB left for frames after U8g2/SSD1306 code." },
      { id: "common_esp8266", family: "Common", is_common: true, lock_specs: false, valid_flash_bytes: [1048576, 4194304, 16777216], valid_sram_bytes: [81920], valid_psram_bytes: [0], label: "Common ESP8266 (1 MB flash · lowest spec)", mcu: "ESP8266", arch: "esp8266", flash_bytes: 1048576, sram_bytes: 81920, psram_bytes: 0, bootloader_bytes: 0, core_reserve_bytes: 320000, spi_mhz: 20, i2c_khz: 400, mjpeg_capable: true, mjpeg_max_fps: 10, mono_max_fps: 30, recommended_cat: "mono_oled", recommended_res: [128, 64], partitions: [{ id: "esp8266_1m_no_fs", label: "1M (~1 MB sketch)", app_bytes: 1024000 }], notes: "Generic ESP-01/1M baseline." },
      { id: "common_esp32", family: "Common", is_common: true, lock_specs: false, valid_flash_bytes: [4194304, 8388608, 16777216], valid_sram_bytes: [532480], valid_psram_bytes: [0, 2097152, 4194304, 8388608], label: "Common ESP32 DevKit (4 MB flash · no PSRAM)", mcu: "ESP32-D0WD", arch: "esp32", flash_bytes: 4194304, sram_bytes: 532480, psram_bytes: 0, bootloader_bytes: 0, core_reserve_bytes: 420000, spi_mhz: 40, i2c_khz: 400, mjpeg_capable: true, mjpeg_max_fps: 24, mono_max_fps: 30, recommended_cat: "color_tft", recommended_res: [320, 240], partitions: [{ id: "default_4m", label: "Default 4MB (1.25 MB app · 1.5 MB SPIFFS)", app_bytes: 1310720 }, { id: "min_spiffs_4m", label: "Min SPIFFS (1.875 MB app · 190 KB FS)", app_bytes: 1966080 }, { id: "no_ota_4m", label: "No OTA (2.0 MB app · 1.9 MB SPIFFS)", app_bytes: 2097152 }, { id: "huge_app_4m", label: "Huge APP (3.0 MB app · 900 KB SPIFFS)", app_bytes: 3145728 }, { id: "max_app_4m", label: "Max APP 4MB (3.875 MB app · no FS)", app_bytes: 4063232 }], notes: "Standard 4 MB ESP32 baseline." },
      { id: "waveshare_c5_n32r8", family: "Waveshare", lock_specs: true, valid_flash_bytes: [33554432], valid_sram_bytes: [393216], valid_psram_bytes: [8388608], label: "Waveshare ESP32-C5-WIFI6-KIT N32R8", mcu: "ESP32-C5", arch: "esp32", flash_bytes: 33554432, sram_bytes: 393216, psram_bytes: 8388608, bootloader_bytes: 0, core_reserve_bytes: 420000, spi_mhz: 60, i2c_khz: 400, mjpeg_capable: true, mjpeg_max_fps: 30, mono_max_fps: 30, recommended_cat: "color_tft", recommended_res: [320, 240], partitions: [{ id: "large_lfs_32m", label: "Large LittleFS 32MB (4.5 MB app · 22.9 MB FS)", app_bytes: 4718592 }, { id: "default_32m", label: "Default 32MB (12.5 MB app · 6.75 MB FS)", app_bytes: 13107200 }, { id: "custom_32m_xip", label: "Custom 32MB (15.5 MB app · XIP safe)", app_bytes: 16252928 }], notes: "ESP32-C5 memory-mapped drom_seg caps a single PROGMEM array at ~15.5 MB." },
      { id: "m5_core2", family: "M5Stack", lock_specs: true, valid_flash_bytes: [16777216], valid_sram_bytes: [532480], valid_psram_bytes: [8388608], label: "M5Stack Core2", mcu: "ESP32", arch: "esp32", flash_bytes: 16777216, sram_bytes: 532480, psram_bytes: 8388608, bootloader_bytes: 0, core_reserve_bytes: 480000, spi_mhz: 40, i2c_khz: 400, mjpeg_capable: true, mjpeg_max_fps: 26, mono_max_fps: 30, recommended_cat: "color_tft", recommended_res: [320, 240], partitions: [{ id: "default_16m", label: "Default 16MB (6.25 MB app · 3.4 MB FS)", app_bytes: 6553600 }, { id: "app3m_fat9m_16m", label: "16M FATFS (3.0 MB app · 9.9 MB FAT)", app_bytes: 3145728 }], notes: "Built-in 320x240 IPS display." }
    ]
  };

  async function fetchJsonRegistry(url, cacheKey, fallback, itemsKey, kindLabel) {
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data[itemsKey]) && data[itemsKey].length > 0) {
          try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch (_) {}
          return { data, status: "online", label: `${data[itemsKey].length} ${kindLabel}` };
        }
      }
    } catch (_) {}

    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const data = JSON.parse(cached);
        if (Array.isArray(data[itemsKey]) && data[itemsKey].length > 0) {
          return { data, status: "offline", label: `${data[itemsKey].length} ${kindLabel} (cached)` };
        }
      }
    } catch (_) {}

    return { data: fallback, status: "offline", label: `${fallback[itemsKey].length} ${kindLabel} (offline)` };
  }

  function loadRegistry() {
    return fetchJsonRegistry("./displays.json", DISPLAY_CACHE_KEY, FALLBACK_DISPLAYS, "displays", "panels");
  }

  function loadBoardRegistry() {
    return fetchJsonRegistry("./boards.json", BOARD_CACHE_KEY, FALLBACK_BOARDS, "boards", "boards");
  }

  async function searchGitHubDisplays(query) {
    const clean = String(query || "").trim();
    if (!clean) return [];
    const q = encodeURIComponent(`${clean} (arduino OR esp32 OR tft OR oled OR display)`);
    const url = `https://api.github.com/search/repositories?q=${q}&per_page=6&sort=stars`;
    const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status} (rate limit or offline)`);
    const json = await res.json();
    return (json.items || []).map((item) => ({
      name: item.full_name,
      url: item.html_url,
      description: item.description || "No description",
      stars: item.stargazers_count || 0
    }));
  }

  async function searchGitHubBoards(query) {
    const clean = String(query || "").trim();
    if (!clean) return [];
    const q = encodeURIComponent(`${clean} (board OR esp32 OR arduino OR rp2040 OR stm32 OR platformio)`);
    const url = `https://api.github.com/search/repositories?q=${q}&per_page=6&sort=stars`;
    const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status} (rate limit or offline)`);
    const json = await res.json();
    return (json.items || []).map((item) => ({
      name: item.full_name,
      url: item.html_url,
      description: item.description || "No description",
      stars: item.stargazers_count || 0
    }));
  }

  window.DisplayRegistry = { loadRegistry, searchGitHubDisplays, FALLBACK_REGISTRY: FALLBACK_DISPLAYS };
  window.BoardRegistry = { loadRegistry: loadBoardRegistry, searchGitHubBoards, FALLBACK_BOARDS };
})();
