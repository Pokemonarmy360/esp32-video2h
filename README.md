<h1 align="center">Video2CPP — MP4 &amp; GIF to C/C++ Array Converter</h1>

<p align="center">
  <em>Formerly <strong>ESP32 Video2H</strong></em> — free browser-based <strong>image2cpp alternative for video &amp; GIF</strong>.<br>
  Convert any <strong>MP4, WebM, MOV, or GIF</strong> into a ready-to-flash C/C++ <code>PROGMEM</code> header (<code>video_data.h</code>) for <strong>Arduino, ESP32, ESP8266, RP2040, STM32, M5Stack, Waveshare &amp; XIAO</strong> — play animations on <strong>OLED, Color TFT &amp; E-Paper</strong> with <strong>no SD card</strong>.<br>
  <strong>100% client-side</strong> · <strong>Zero uploads</strong> · <strong>Never stretches aspect ratio</strong> · <strong>68 boards &amp; 31 displays</strong>
</p>

<p align="center">
  <a href="https://pokemonarmy360.github.io/esp32-video2h/"><strong>Open Live App (GitHub Pages)</strong></a>
</p>

<p align="center">
  <img src="preview.png" alt="Video2CPP v2.0 interface showing Source Clip, Target Board flash budgeting, Display presets, Encoding controls, and Live Display Preview" width="100%" />
</p>

---

## What's New in v2.0

- **68-board library & flash/RAM budgeting** (`Common`, `Arduino`, `ESP32`, `Wemos`, `M5Stack`, `Waveshare`, `XIAO`, `Pico`, `More`) — Flash & PSRAM dropdowns cap at each board's real hardware maximum while letting you budget lower values, SRAM stays fixed to silicon, and all ESP32 boards start on a safe **`3.0 MB` app** default.
- **Linked flash-capped trim window** — dragging `Start` / `End` automatically respects your usable flash partition budget and live `FPS vs max` trade-offs, with `Fill max` and a 3-frame JPEG probe for accurate MJPEG estimates.
- **One-click `Auto-fit`** — snaps resolution, encoding, FPS, and partition when a clip/display exceeds the selected board.
- **Dynamic UI scaling & smoother motion** — crisp `13"` (`1280×720`) to `15.6"` (`1920×1080`) base layout that auto-scales cleanly on `24"`, `27"`, and `32"` displays (plus manual scale controls in Settings `⚙`).
- **E-Paper fixes & stability** — accurate matte black-ink-on-paper preview, `VIDEO_FRAME_MS` timing for `0.5 FPS`, non-blocking Web Worker request IDs, and faster live display preview.
- **100% drop-in `.h` compatibility** — the board selector only guides budgeting and adds a header comment line; `VIDEO_DATA`, `FRAME_MAP`, `FRAME_OFFSETS`, `FRAME_LENGTHS`, and `epd_bitmap_allArray` are unchanged.

---

## Supported Displays & Output Formats

| Display Family | Controllers | Output Formats | Compatible Libraries |
|---|---|---|---|
| **Monochrome OLED** | `SSD1306`, `SH1106`, `SSD1309`, `SH1107`, `SSD1322`, `SH1122` | 1-bit `MSB` / `LSB (XBM)` / Vertical pages, `FRAME_MAP[]` or `epd_bitmap_allArray[]` | `Adafruit_SSD1306`, `Adafruit_SH110X`, `U8g2` |
| **Gray / RGB OLED** | `SSD1327`, `SSD1331`, `SSD1351` | 4-bit grayscale, baseline MJPEG, or `RGB565` | `Adafruit_SSD1351`, `JPEGDEC`, `LovyanGFX` |
| **Color TFT / LCD** | `ILI9341`, `ST7789`, `ST7735`, `GC9A01` (round), `ILI9488`, `ST7796S` | Baseline MJPEG (`4:2:0`) + frame dedup, or raw `RGB565` (`LE`/`BE`) | `JPEGDEC`, `Adafruit_ILI9341`, `TFT_eSPI`, `LovyanGFX`, `Arduino_GFX` |
| **E-Paper / E-Ink** | `SSD1681`, `SSD1680`, `UC8151`, `UC8176` | 1-bit dithered (`None`, `Bayer 4×4`, `Floyd-Steinberg`) | `GxEPD2`, `Adafruit_EPD` |

---

## How to Use It

1. **Open the app:** go to [pokemonarmy360.github.io/esp32-video2h](https://pokemonarmy360.github.io/esp32-video2h/) — no install, no Python, no FFmpeg download.
2. **Load your clip (`01 Source clip`):** drag and drop an **MP4, WebM, MOV, or GIF**. *(Everything stays 100% on your device — zero uploads.)* Trim **Start / End** within your board's flash budget, check the **FPS vs max** chips, or tap a **Preset** (`Small GIF`, `Line art`, `Full-motion anime`, `Tiny flash`).
3. **Pick your board (`02 Target board`):** choose your MCU family or board preset to set its real Flash/PSRAM ceiling, SRAM, and official partition table (defaults to **`3.0 MB` app** on ESP32). Click **Sync** to refresh registries or **Custom** for unlisted hardware.
4. **Pick your display (`03 Display`):** choose **Mono OLED**, **Gray / RGB OLED**, **Color TFT / LCD**, or **E-Paper** — preview tints, dithering, and default FPS adapt automatically.
5. **Tune & verify (`04 Fit & encoding`):** pick **Letterbox** *(preserves aspect ratio with bars, no crop)* or **Crop to fill** *(preserves ratio, trims edges)*. Check the **Live display preview**, then click **Convert & export `video_data.h`**.
6. **Flash to your board:** verify the **Flash budget** meter fits your Arduino IDE partition scheme, drop `video_data.h` beside your `.ino` sketch, and click **C snippet** in the top bar for a matching playback loop.

---

## Example Walkthrough — ESP32-C5 + 2.8" ILI9341

- **Board:** Waveshare `ESP32-C5-WIFI6-KIT` (`N32R8`: 32 MB flash, 384 KB SRAM, 8 MB PSRAM)
- **Display:** `2.8" ILI9341` `320×240` SPI TFT *(optional `XPT2046` touch kept deselected)*
- **Wiring note:** `SCK` uses **`GPIO 8`** instead of `GPIO 6` *(avoids the onboard `BAT_ADC` 100 nF capacitor)*; `MOSI = 7`, `MISO = 2`, `CS = 23`, `DC = 24`, `BL = 25`, `RST = EN/RST`, `T_CS = 1`
- **Sketch:** [`love-me-not-esp32-tft.ino`](https://github.com/Pokemonarmy360/love-me-not-esp32-tft) *(requires `Adafruit GFX`, `Adafruit ILI9341`, and `JPEGDEC v1.8.2+`)*

1. Drop in a **10–12s MP4** (works cleanly for `4:3`, `1:1`, `16:9`, or `1080p` clips without stretching).
2. Keep **Color TFT / LCD → `ILI9341 (320×240)` → `SPI`**.
3. Tap **`Line art`** (`30 FPS`, dedup `0.3`, JPEG quality `89`) or **`Full-motion anime`** (`15 FPS`, dedup off, JPEG quality `75`, sharpen ON).
4. Export **`video_data.h`** and confirm the payload fits your partition (`3.0 MB` safe default, or switch up to `12.5 MB` / `15.5 MB` XIP-safe on `32 MB` flash).
5. Replace `video_data.h` in your sketch folder and check Arduino IDE **Tools**:
   - **Board:** `ESP32C5 Dev Module`
   - **USB CDC On Boot:** `"Disabled"` *(UART USB-C port)*
   - **Flash Size:** **`"32MB (256Mb)"`** *(watch out — lowercase `32Mb` is only 4 MB)*
   - **Partition Scheme:** **`"16M Flash (3MB APP/9.9MB FATFS)"`** *(or any `≥ 3MB APP` scheme)*
   - **PSRAM:** `"Enabled"`

### Quick OLED & E-Paper Tips
- **0.96" `SSD1306` / 1.3" `SH1106` OLED:** leave **Invert B&W** checked for light-background clips, test with the **White / Blue / Ice cyan / Yellow+blue** tint buttons, and pick `MSB` (`Adafruit_SSD1306` / `SH110X`) or `LSB / XBM` (`U8g2`).
- **E-Paper (`SSD1681` / `SSD1680` / `UC8151` / `UC8176`):** leave **Invert B&W** unchecked for dark ink on white paper, use **`0.5–1 FPS`** with **Floyd-Steinberg** dithering, and use `VIDEO_FRAME_MS` in your playback loop.

---

## FAQ

**Can I play a video on ESP32 without an SD card?**
Yes — **Video2CPP** packs your trimmed MP4/GIF straight into `PROGMEM` inside `video_data.h`, so it runs directly from flash on ESP32, ESP32-S3, ESP32-C5, ESP32-C6, ESP8266, RP2040, and STM32.

**Is this an `image2cpp` / `gif2cpp` alternative for MP4 and animated GIFs?**
Yes — for monochrome OLEDs and E-Paper it exports both compact deduplicated `FRAME_MAP[]` arrays and classic `epd_bitmap_allArray[]` C byte arrays with `MSB` or `LSB / XBM` bit ordering and live dithering.

**Does choosing a board change my `.h` output?**
No — it only handles flash/RAM budgeting, trim caps, FPS guidance, compatibility warnings, and adds a single `// Board` comment line. The exported array layout is unchanged.

**Are my videos uploaded to a server?**
No. All frame decoding, scaling, dithering, and JPEG/bitmap encoding run locally inside your browser using HTML5 Canvas and a Web Worker.

---

## Live Display & Board Registries

- **`displays.json`** powers all 31 panel presets and **`boards.json`** powers all 68 board presets — both fetch live from this repository with automatic offline cache/fallback.
- **`.github/workflows/update-displays.yml`** and **`.github/workflows/update-boards.yml`** run weekly via GitHub Actions to track upstream additions across `TFT_eSPI`, `LovyanGFX`, `Arduino_GFX`, `platform-espressif32`, `arduino-pico`, and `ArduinoCore-renesas`.

---

## Important Notes

- **Outputs `video_data.h` only** — pinouts and display drivers vary by board, so bring your own sketch *(click **C snippet** in the top bar for a minimal matching loop)*.
- **`.h` text size vs flash binary size:** writing `0xff,` uses 5 characters per byte, so a **`1.20 MB` flash payload** looks like **`~6.1 MB` on disk**.
- **Partition dropdown:** sets the **max allowed limit**, not the exported file size — `video_data.h` only stores your trimmed frames.
- **Firefox JPEG note:** at quality `≥ 90`, Firefox encodes baseline `4:4:4` instead of `4:2:0` (still compatible with `JPEGDEC`, ~15–25% larger). Use `89` for smaller files.

---

## License

Released under the **MIT License** — see [LICENSE](LICENSE).

---

## Author

Created and developed by [@Pokemonarmy360](https://github.com/Pokemonarmy360) — Concept, design, testing, and development.

---

## Support / Contact

Want to test builds, share feedback, or support this project? Connect directly:

[![GitHub](https://img.shields.io/badge/GitHub-Pokemonarmy360-%23121011.svg?style=flat&logo=github&logoColor=white)](https://github.com/Pokemonarmy360) [![Instagram](https://img.shields.io/badge/Instagram-Pokemonarmy360-%23E4405F.svg?style=flat&logo=instagram&logoColor=white)](https://www.instagram.com/pokemonarmy360/) [![Discord](https://img.shields.io/badge/Discord-Pokemonarmy360%20Server-%235865F2.svg?style=flat&logo=discord&logoColor=white)](https://discord.gg/gxNmbHDCXB)

- **GitHub:** [@Pokemonarmy360](https://github.com/Pokemonarmy360)
- **Instagram:** [Pokemonarmy360](https://www.instagram.com/pokemonarmy360/)
- **Discord Server:** [Pokemonarmy360](https://discord.gg/gxNmbHDCXB)
