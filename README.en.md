# MCT-A (Minato Commuter Train A) — MTR4 Resource Pack

[日本語](README.md) | English | [中文](README.zh-CN.md)

This resource pack is a port and reconstruction of the RealTrainMod (RTM) train pack **"MCT-A (Minato Commuter Train A)"** by Minato Sharyo (meitetsu600V) for Minecraft Transit Railway 4 (MTR4) and JCM 2.2.

It includes 2 body widths — Narrow and Wide — with 4 car types each (`Mc`, `T`, `M`, `Tc`).

## Tested Environment

- Minecraft 1.20.1 (`pack_format`: 15)
- MTR 4.0.5
- JCM (MTR Scripting) 2.2.2 or later

**JCM 2.2** is required for dynamic displays (exterior destination LEDs, interior LCDs, and UV-cut door glass).

## Included Vehicles

ID format: `mct_a_<width>_<role>`

| Width | Description | Body Width |
|---|---|---:|
| `n` | Narrow body | 2.88 m |
| `w` | Wide body | 3.04 m |

| Role | Description |
|---|---|
| `mc` | Front cab motor car (`Mc`) |
| `t` | Trailer car (`T`) |
| `m` | Motor car (`M`, with pantograph) |
| `tc` | Rear cab trailer car (`Tc`) |

**Consist order (physical formation):** `Mc → T → M → Tc`

## Exterior Destination LED Specifications

- **Placement**
  - **Front (`Mc`, `Tc`)**: Service type in the center (falls back to destination if no route number/type is set) and departure/run number on the left.
  - **Sides (all cars, both sides)**: Service type on the left and destination on the right (displays destination full-width if no service type is set).
- **Rendering & Font**
  - Full-color LED style using the route color for the service type background (high-luminance route colors are automatically capped to keep white text readable).
  - Rendered at runtime with the bundled **DotGothic16** font, LED dot-matrix grid overlay, and 80% brightness adjustment on the `LIGHT` render stage.
- **Multilingual & Service State Integration**
  - Supports MTR `|`-separated multilingual labels, cycling languages every **5 seconds**.
  - Displays **"回送 / Out of Service"** alternating every 5 seconds while running from depot to origin, from terminus to depot, or on a hidden route.
  - Switches to the next route's service type and destination while stopped at a terminus for through-running or turnback services.

## Interior LCD Specifications

- **Placement & Layout**
  - 17-inch 16:9 widescreen LCDs mounted above the right side of every door (4 per side, 8 per car).
  - **Top header**: Service type (route-colored box), destination (`〜ゆき` / `for 〜`), status heading (`次は` / `Next` while running; `ただいま` / `Now stopping at` while stopped), next/current station name, and car number (`号車` / `Car`) in the top-right corner.
  - **Lower area**: Route map showing up to 6 stops. When 6 or fewer stops remain to the terminus, the station list stays fixed and only the current-position marker and arrow advance.
- **Direction & Readability**
  - Automatically mirrors the route map orientation on left and right walls to match the direction of travel (including turnbacks).
  - Passed stations and segments are shown in light gray.
  - Current-position and direction-arrow colors are automatically chosen from a curated palette based on color distance and luminance contrast against the route color.
- **Multilingual & Dwelling Info Screen**
  - Station names, service type, destination, and headings alternate between Japanese and English every **5 seconds** (supports MTR `|`-separated labels).
  - While stopped at a station, the lower area alternates on a 40-second cycle: **30 seconds route map → 10 seconds service info screen** ("発車までしばらくお待ちください。", route name, service type, and destination).
  - When out of service (non-revenue or hidden route), the route map is hidden and **"回送 / Out of Service"** is shown prominently.

## Installation & Usage

1. Place this folder into your Minecraft `resourcepacks` directory.
2. Enable the pack in Minecraft's Resource Packs settings.
3. Select the MCT-A (`Narrow` or `Wide`) vehicles in MTR and couple them in the order `Mc → T → M → Tc`.
4. After editing the resource pack, press `F3 + T` in-game to reload.

## File Structure

```text
assets/mtr/
  mtr_custom_resources.json : Vehicle, script, and sound definitions
  mct_a/n/                  : Narrow-body models and textures
  mct_a/w/                  : Wide-body models and textures
  properties_mct_a_*.json   : Per-width / per-car rendering properties
  definition_mct_a_*.json   : Per-width part position definitions
  scripts/
    mct_a_displays.js : MCT-A CONFIG and create/render/dispose entry point
    mct_common.js     : Shared lifecycle, panel helpers, and utilities
    mct_route.js      : Route observation, next-route cache, state transitions, RouteView
    mct_lcd.js        : Interior LCD model and drawing
    mct_led.js        : Exterior LED drawing
    mct_glass.js      : Door glass drawing
  fonts/                    : DotGothic16 font and OFL license
```

## License & Credits

### Pack License

This pack (including the ported/modified train models, original scripts, configuration files, documentation, and thumbnail) is provided under **Creative Commons Attribution 4.0 International (CC BY 4.0)** (see [LICENSE](LICENSE)).
*Only the unmodified bundled third-party font (DotGothic16) is excluded and remains governed by the SIL Open Font License 1.1.*

### Original Work & Third-Party Credits

For full attribution details, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

- **Original Work (Train Models)**: Minato Sharyo MCT-A (Minato Commuter Train A)
  - Author: Minato Sharyo (meitetsu600V)
  - Source: RTM train pack "MCT-A"
  - Original Terms: Minato Sharyo Public Works Terms of Use, "Individual Provision A" (https://minatocc.com/archives/650)
    - Ported and modified from RTM to MTR4 under these terms; in accordance with Clause 2.4 (which permits modifiers to set their own license for published derivatives), this pack is licensed under CC BY 4.0.
  - Some model parts: TTK+ by Takami Yamashiro (credited in the original pack's readme)
- **Exterior LED Font (Separate License)**: DotGothic16 Regular
  - Copyright 2020 The DotGothic16 Project Authors
  - License: SIL Open Font License 1.1 (`assets/mtr/fonts/dotgothic16-ofl.txt`)
