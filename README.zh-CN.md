# MCT-A (Minato Commuter Train A) — MTR4 资源包

[日本語](README.md) | [English](README.en.md) | 中文

本资源包将水音车辆（meitetsu600V）制作的 RealTrainMod (RTM) 车辆包 **“MCT-A（Minato Commuter Train A）”** 移植并重构至 Minecraft Transit Railway 4（MTR4）与 JCM 2.2 平台。

收录标准车体（Narrow）与宽体车体（Wide）两种规格，各包含 4 种车型（`Mc`、`T`、`M`、`Tc`）。

## 测试环境

- Minecraft 1.20.1（`pack_format`: 15）
- MTR 4.0.5
- JCM (MTR Scripting) 2.2.2 及以上

车外方向幕（LED）、车内 LCD 屏及防紫外线车窗玻璃等动态显示功能需要 **JCM 2.2** 支持。

## 收录车辆

ID 格式：`mct_a_<宽度>_<车型>`

| 宽度 | 说明 | 车体宽度 |
|---|---|---:|
| `n` | 标准车体（Narrow） | 2.88 m |
| `w` | 宽体车体（Wide） | 3.04 m |

| 车型 | 说明 |
|---|---|
| `mc` | 前端带驾驶室动车（`Mc`） |
| `t` | 拖车（`T`） |
| `m` | 动车（`M`，带受电弓） |
| `tc` | 后端带驾驶室拖车（`Tc`） |

**编组顺序（物理连挂顺序）：** `Mc → T → M → Tc`

## 车外方向幕（LED）规格

- **布置位置**
  - **车头正面（`Mc`、`Tc`）**：中央显示列车种别（未设置种别时显示终点站），左侧显示运行编号（发车编号）。
  - **车身侧面（全车两侧）**：左侧显示种别，右侧显示终点站（未设置种别时终点站全宽显示）。
- **绘制与字体**
  - 采用全彩 LED 风格，种别栏背景使用线路颜色（为保证白字清晰可读，高亮度线路色会自动限制亮度上限）。
  - 使用随包附带的 **DotGothic16** 字体实时绘制，并叠加点阵网格效果与 80% 亮度调整，在 `LIGHT` 阶段发光渲染。
- **多语言与运行状态联动**
  - 支持 MTR 的 `|` 分隔多语言标签，每 **5 秒**切换一次显示语言。
  - 出库至始发站、终点站至入库以及隐藏线路（hidden route）运行时，每 5 秒交替显示 **“回送 / Out of Service”**。
  - 在终点站直通或折返时，停站期间即会切换为下一线路的种别与终点站。

## 车内 LCD 规格

- **布置与界面构成**
  - 每节车厢各车门上方右侧（单侧 4 处、两侧共 8 处）装有 17 英寸 16:9 宽屏 LCD。
  - **顶部标题栏**：显示种别（线路色底框）、终点站（`〜ゆき` / `for 〜`）、状态提示（行驶中 `次は` / `Next`，停站中 `ただいま` / `Now stopping at`）、下一站/当前站名，以及右上角的车厢号（`号車` / `Car`）。
  - **下部区域**：显示最多 6 站的停靠站线路图。距离终点剩余 6 站以内时，站名列表固定不动，仅推进当前位置标记与箭头。
- **行进方向与可读性**
  - 左右两侧车壁的线路图会根据行进方向自动镜像翻转（折返时同步切换）。
  - 已通过的车站及区间以浅灰色显示。
  - 当前位置与行进箭头的颜色会根据线路色的色差和亮度对比度，自动从配色板中选取最易辨识的颜色。
- **多语言与停站引导画面**
  - 站名、种别、终点站与提示语每 **5 秒**在日文与英文间切换（支持 MTR `|` 分隔标签）。
  - 停站期间以 40 秒为周期交替显示：**线路图 30 秒 → 停站引导画面（“発車までしばらくお待ちください。”、线路名、种别、终点站）10 秒**。
  - 回送状态（非营业或隐藏线路）下隐藏线路图，醒目显示 **“回送 / Out of Service”**。

## 使用方法

1. 将本文件夹放入 Minecraft 的 `resourcepacks` 目录中。
2. 在 Minecraft 的资源包设置中启用本资源包。
3. 在 MTR 车辆选择界面选择 MCT-A（Narrow 或 Wide），按 `Mc → T → M → Tc` 顺序连挂编组。
4. 修改资源包后，可在游戏内按 `F3 + T` 重新加载。

## 文件结构

```text
assets/mtr/
  mtr_custom_resources.json : 车辆、脚本与音效定义
  mct_a/n/                  : 标准车体（Narrow）模型与贴图
  mct_a/w/                  : 宽体车体（Wide）模型与贴图
  properties_mct_a_*.json   : 各宽度/车型渲染属性配置
  definition_mct_a_*.json   : 各宽度部件位置定义
  scripts/
    mct_a_displays.js : MCT-A CONFIG 及 create/render/dispose 入口脚本
    mct_common.js     : 通用生命周期、面板与辅助函数
    mct_route.js      : 运行状态观测、下一线路缓存、状态迁移与 RouteView
    mct_lcd.js        : 车内 LCD 显示模型与绘制
    mct_led.js        : 车外方向幕（LED）绘制
    mct_glass.js      : 车门玻璃绘制
  fonts/                    : DotGothic16 字体及 OFL 许可证
```

## 许可协议与鸣谢

### 本资源包许可协议

本资源包（包括移植/改造的车体模型、原创脚本、配置文件、文档及缩略图等）采用 **Creative Commons Attribution 4.0 International (CC BY 4.0)** 协议发布（详见 [LICENSE](LICENSE)）。
*仅随包原样附带的第三方字体（DotGothic16）不在本协议范围内，遵循 SIL Open Font License 1.1。*

### 原作与第三方鸣谢

详细出处请参阅 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

- **原作（车体模型）**：水音车辆 MCT-A（Minato Commuter Train A）
  - 作者：水音车辆（meitetsu600V）
  - 移植来源：RTM 车辆包“MCT-A”
  - 原作条款：水音车辆公开作品使用条款“个别事项 A”（https://minatocc.com/archives/650）
    - 依据该条款从 RTM 改造并移植至 MTR4；根据其中第 2.4 条（公开改造作品时改造者可自由设定使用条款）的规定，本资源包采用 CC BY 4.0 协议发布。
  - 部分模型部件：山城タカミ 制作 TTK+（按原包 readme 署名）
- **车外方向幕字体（独立协议）**：DotGothic16 Regular
  - Copyright 2020 The DotGothic16 Project Authors
  - 许可协议：SIL Open Font License 1.1（`assets/mtr/fonts/dotgothic16-ofl.txt`）
