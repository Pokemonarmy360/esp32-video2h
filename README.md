<h1 align="center">ESP32 Video2H</h1>

<p align="center">
  Turn any <strong>MP4 / WebM / MOV / GIF</strong> into a ready-to-flash <code>video_data.h</code> for <strong>ESP32 / ESP32-S3 / ESP32-C5 / ESP8266</strong>.<br>
  <strong>100% browser-based</strong> · <strong>Zero server uploads</strong> · <strong>OLED, Color TFT &amp; E-Paper</strong> · <strong>Free on GitHub Pages</strong>
</p>

<p align="center">
  <a href="https://pokemonarmy360.github.io/esp32-video2h/"><strong>▶ Open Live App (GitHub Pages)</strong></a>
</p>

---

## How It Works

1. **Open the page** — no install, no Python, no FFmpeg download.
2. **Drop a video or GIF** — processed 100% locally inside your browser (never leaves your device).
3. **Pick your display & tune:**
   - **Monochrome OLED** (`SSD1306`, `SH1106`, `SSD1309`, `SH1107`, `SSD1322`, `SH1122`) → 1-bit packed frames (Adafruit `MSB`, `U8g2` `XBM/LSB`, or raw vertical page layout), B&W threshold, invert, Floyd-Steinberg / Bayer dithering, and **White / Blue / Cyan / Yellow+Blue** live preview tints.
   - **Grayscale / Color OLED** (`SSD1327`, `SSD1331`, `SSD1351`) → 4-bit packed grayscale or baseline MJPEG.
   - **Color TFT / LCD** (`ILI9341`, `ST7789`, `ST7735`, `GC9A01` round, `ILI9488`, `ST7796S`) → **baseline MJPEG + frame deduplication** (drop-in compatible with [`love-me-not-esp32-tft`](https://github.com/Pokemonarmy360/love-me-not-esp32-tft) and `JPEGDEC`!), plus optional raw `RGB565`.
   - **E-Paper** (`SSD1681`, `SSD1680`, `UC8151`, `UC8176`) → low-FPS 1-bit dithered arrays.
4. **Download `video_data.h`** — comes with a self-documenting header comment (`W×H`, `FPS`, flash size, quirks like `SH1106` +2 px offset or `ST7789` CGRAM offsets). Wire your own pins/sketch and hit Upload!

---

## Live Display Registry (No Backend, No Reinstalls)

- **`displays.json`** powers every preset and is fetched live from this repository *(with a built-in offline cache/fallback)*.
- **`.github/workflows/update-displays.yml`** runs weekly via GitHub Actions to scan `TFT_eSPI`, `LovyanGFX`, and `Arduino_GFX` for newly added controller ICs and opens a reviewable tracking issue.
- Need a panel that isn't listed yet? Click **Search new IC / Custom** right inside the app to search GitHub, enter custom `W×H`, or submit a pre-filled display request Issue.

---

## Important Notes

- **Outputs `video_data.h` only** — pinouts, touch controllers, and `.ino` sketches vary by board, so you bring your own sketch *(click **C Usage Snippet** in the app for minimal matching loops)*.
- **`.h` text size vs flash binary size:** Writing `0xff,` takes 5 text characters per byte, so a **`1.20 MB` flash payload** looks like **`~6.1 MB` on disk** — the Flash Budget gauge shows both!
- **Firefox JPEG note:** At quality `≥ 90`, Firefox encodes baseline `4:4:4` instead of `4:2:0` (still works with `JPEGDEC`, ~15–25% larger). Use `89` for smallest files.
- **Supported input codecs:** `MP4 (H.264)`, `WebM`, `MOV`, and `GIF` (via native `ImageDecoder`, with automatic `gifuct-js` fallback on older browsers).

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
