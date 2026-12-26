<img width="1280" height="520" alt="video2h_banner" src="https://github.com/user-attachments/assets/8b47dc96-d3f1-45bf-9710-ce2854f48ff6" />

<h1 align="center">ESP32 Video2H — Video &amp; GIF to C Header Converter</h1>

<p align="center">
  Free online converter to turn any <strong>MP4 / WebM / MOV / GIF</strong> into a ready-to-flash <code>video_data.h</code> C array for <strong>ESP32, ESP32-S3, ESP32-C5, ESP32-C6 &amp; ESP8266</strong> — play animations on <strong>OLED, Color TFT &amp; E-Paper</strong> with <strong>no SD card</strong>.<br>
  <strong>100% browser-based</strong> · <strong>Zero uploads</strong> · <strong>Never stretches aspect ratio</strong> · <strong>image2cpp alternative for video</strong>
</p>

<p align="center">
  <a href="https://pokemonarmy360.github.io/esp32-video2h/"><strong>▶ Open Live App (GitHub Pages)</strong></a>
</p>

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
2. **Load your clip:** drag and drop an **MP4, WebM, MOV, or GIF** into **1. Source Clip**. *(It stays 100% on your device — nothing is uploaded anywhere.)* Trim **Start / End** if your clip is longer than 10–15 seconds, or tap a **Quick preset** (`Small GIF`, `Lyric Edit`, `Full-Motion Anime`, `Tiny Flash`).
3. **Pick your display:** in **2. Display**, choose your panel family first to narrow down the list:
   - **Mono OLED** (`SSD1306`, `SH1106`, `SSD1309`, `SH1107`, `SSD1322`, `SH1122`) → 1-bit packed frames (`MSB` for Adafruit, `LSB/XBM` for `U8g2`, or vertical pages), **Invert B&W**, **Threshold**, **Dithering**, and **White / Blue / Ice Cyan / Yellow+Blue** preview tints.
   - **Gray / RGB OLED** (`SSD1327`, `SSD1331`, `SSD1351`) → 4-bit packed grayscale or baseline MJPEG.
   - **Color TFT / LCD** (`ILI9341`, `ST7789`, `ST7735`, `GC9A01` round, `ILI9488`, `ST7796S`) → **baseline MJPEG + frame deduplication** (or raw `RGB565` for tiny icons).
   - **E-Paper** (`SSD1681`, `SSD1680`, `UC8151`, `UC8176`) → low-FPS 1-bit dithered arrays.
4. **Tune & verify:** in **3. Fit & Encoding**, pick **Letterbox** *(default — preserves ratio with bars, no crop)* or **Crop to fill** *(preserves ratio, trims edges)*. **Videos are never stretched.** Check the **Live Display Preview** (including the exact active pixel size readout underneath), then hit **Convert & Export `video_data.h`**.
5. **Check Flash Budget & flash:** verify the green **Flash Budget** bar fits your target ESP32 partition scheme, drop `video_data.h` beside your `.ino` sketch, and upload from Arduino IDE. *(Tap **C Usage Snippet** in the top bar for a minimal matching loop.)*

---

## Example Walkthrough — My Setup (ESP32-C5 + 2.8" ILI9341)

Here's the exact way I use **ESP32 Video2H** on my own hardware:

- **Board:** Waveshare `ESP32-C5-WIFI6-KIT` (`N32R8`: 32 MB flash, 8 MB PSRAM)
- **Display:** `2.8" ILI9341` `320×240` SPI TFT *(optional `XPT2046` touch kept deselected)*
- **Wiring note:** `SCK` uses **`GPIO 8`** instead of `GPIO 6` *(avoids the onboard `BAT_ADC` 100 nF capacitor)*; `MOSI = 7`, `MISO = 2`, `CS = 23`, `DC = 24`, `BL = 25`, `RST = EN/RST`, `T_CS = 1`
- **Sketch:** [`love-me-not-esp32-tft.ino`](https://github.com/Pokemonarmy360/love-me-not-esp32-tft) *(requires `Adafruit GFX`, `Adafruit ILI9341`, and `JPEGDEC v1.8.2+`)*

### Step-by-Step
1. Open [ESP32 Video2H](https://pokemonarmy360.github.io/esp32-video2h/) and drop in a **10–12s MP4** (works cleanly for `4:3`, `1:1`, `16:9`, or `1080p` clips — `1:1` automatically centers at `240×240` inside `320×240` with zero stretching).
2. Keep the default display: **Color TFT / LCD → `2.0" / 2.4" / 2.8" / 3.2" ILI9341 (320×240)` → `SPI`**.
3. Pick **Quick preset** + fit:
   - For **hand-drawn / lyric edits:** tap **`Lyric Edit (Line Art)`** (`30 FPS`, dedup `0.3`, JPEG quality `89`), switch **Letterbox Fill** to **White** if the video has a white background.
   - For **full-motion anime:** tap **`Full-Motion Anime`** (`15 FPS`, dedup off, JPEG quality `75`, light sharpen ON).
4. Click **Convert & Export `video_data.h`** → confirm Flash Binary is under **`~2.5 MB`** on the `Huge APP / 16M (3.0 MB app)` bar.
5. Replace `video_data.h` inside the `love-me-not-esp32-tft/` folder, open `love-me-not-esp32-tft.ino` in Arduino IDE, and verify **Tools** settings:
   - **Board:** `ESP32C5 Dev Module`
   - **USB CDC On Boot:** `"Disabled"` *(UART USB-C port)*
   - **Flash Size:** **`"32MB (256Mb)"`** *(watch out — lowercase `32Mb` is only 4 MB!)*
   - **Partition Scheme:** **`"16M Flash (3MB APP/9.9MB FATFS)"`** *(or any `≥ 3MB APP` scheme)*
   - **PSRAM:** `"Enabled"`
6. Click **Upload (→)**. Press **`RST`** when you hit Play to sync!

### Quick OLED Example (0.96" SSD1306 / 1.3" SH1106)
- Select **Mono OLED → `1.3" Big OLED — White / Blue (128×64)`** *(or `0.96" SSD1306`)*, pick **I2C** (`≤ 20 FPS`) or **SPI** (`30 FPS`).
- Leave **Invert B&W** checked for white-background edits so the background stays pure black and only the art glows (test it live with the **Blue** or **Yellow + Blue** OLED tint buttons).
- Pick **`1-bit Horizontal MSB`** for `Adafruit_SSD1306` / `Adafruit_SH110X` or **`1-bit Horizontal LSB / XBM`** for `U8g2`, then choose **`FRAME_MAP[]`** (smallest flash, ~`100 KB` for 10s!) or **`epd_bitmap_allArray[]`** (classic plain array).

---

## FAQ

**Can I play a video on ESP32 without an SD card?**
Yes — **ESP32 Video2H** packs your trimmed MP4/GIF straight into `PROGMEM` inside `video_data.h`, so it runs directly out of flash on ESP32, ESP32-S3, ESP32-C5, ESP32-C6, and ESP8266.

**Does it work as an image2cpp alternative for MP4 and animated GIFs?**
Yes — for monochrome OLEDs (`SSD1306`, `SH1106`) it exports both compact deduplicated `FRAME_MAP[]` arrays and classic `epd_bitmap_allArray[]` C byte arrays with `MSB` or `LSB / XBM` bit ordering and live dithering.

**Are my videos uploaded to a server?**
No. All frame decoding, scaling, dithering, and JPEG/bitmap encoding happen locally inside your browser using HTML5 Canvas and a Web Worker.

---

## Live Display Registry (No Backend, No Reinstalls)

- **`displays.json`** powers all 31 panel presets and is fetched live from this repository *(with automatic offline cache/fallback)*.
- **`.github/workflows/update-displays.yml`** runs weekly via GitHub Actions to scan `TFT_eSPI`, `LovyanGFX`, and `Arduino_GFX` for newly added controller ICs and opens a reviewable tracking issue.
- Missing a brand-new panel? Click **Search new IC / Custom** inside the app to search GitHub, enter custom `W×H`, or open a pre-filled display request Issue.

---

## Important Notes

- **Outputs `video_data.h` only** — pinouts, touch controllers, and `.ino` sketches vary across hardware, so you bring your own sketch *(click **C Usage Snippet** in the top bar for minimal matching loops)*.
- **`.h` text size vs flash binary size:** Writing `0xff,` takes 5 text characters per byte, so a **`1.20 MB` flash payload** looks like **`~6.1 MB` on disk** — the Flash Budget gauge shows both!
- **Firefox JPEG note:** At quality `≥ 90`, Firefox encodes baseline `4:4:4` instead of `4:2:0` (still works with `JPEGDEC`, ~15–25% larger). Use `89` for smallest files.
- **Supported input codecs:** `MP4 (H.264)`, `WebM`, `MOV`, and `GIF` (native `ImageDecoder`, with automatic `gifuct-js` fallback on older browsers).

---

## License

Released under the **MIT License** — see [LICENSE](LICENSE).

---

## Author

Created and developed by [@Pokemonarmy360](https://github.com/Pokemonarmy360) — Concept, design, testing, and development.

---

## 💖 Support / Contact

Want to test builds, share feedback, or support this project? Connect directly:

[![GitHub](https://img.shields.io/badge/GitHub-Pokemonarmy360-%23121011.svg?style=flat&logo=github&logoColor=white)](https://github.com/Pokemonarmy360) [![Instagram](https://img.shields.io/badge/Instagram-Pokemonarmy360-%23E4405F.svg?style=flat&logo=instagram&logoColor=white)](https://www.instagram.com/pokemonarmy360/) [![Discord](https://img.shields.io/badge/Discord-Pokemonarmy360%20Server-%235865F2.svg?style=flat&logo=discord&logoColor=white)](https://discord.gg/gxNmbHDCXB)

- 🐙 **GitHub:** [@Pokemonarmy360](https://github.com/Pokemonarmy360)
- 📸 **Instagram:** [Pokemonarmy360](https://www.instagram.com/pokemonarmy360/)
- 💬 **Discord Server:** [Pokemonarmy360](https://discord.gg/gxNmbHDCXB)
