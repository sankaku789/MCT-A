# MCT-A (Minato Commuter Train A) — MTR4 Resource Pack

日本語 | [English](README.en.md) | [中文](README.zh-CN.md)

水音車両（meitetsu600V）氏制作の RealTrainMod (RTM) 向け車両パック **「MCT-A（Minato Commuter Train A）」** を、Minecraft Transit Railway 4（MTR4）および JCM 2.2 向けに移植・再構成したリソースパックです。

標準幅（Narrow）と広幅（Wide）の 2 タイプ、それぞれ 4 車種（Mc・T・M・Tc）を収録しています。

## 確認環境

- Minecraft 1.20.1（`pack_format`: 15）
- MTR 4.0.5
- JCM (MTR Scripting) 2.2.2 以上

方向幕（車外LED）・車内LCD・UVカットガラスなどの表示機能には **JCM 2.2** が必要です。

## 収録車両

ID 形式：`mct_a_<幅>_<役割>`

| 幅 | 説明 | 車幅 |
|---|---|---:|
| `n` | 標準幅（Narrow） | 2.88 m |
| `w` | 広幅（Wide） | 3.04 m |

| 役割 | 説明 |
|---|---|
| `mc` | 先頭寄り運転台（Mc） |
| `t` | 付随車（T） |
| `m` | 電動車（M、パンタグラフ付き） |
| `tc` | 末尾寄り運転台（Tc） |

**連結順（物理的な編成順）:** `Mc → T → M → Tc`

## 方向幕（車外LED）の仕様

- **配置**
  - **前面（Mc・Tc）**: 中央に種別表示（種別未設定時は行先を表示）、左側に運行番号（出発番号）を表示します。
  - **側面（全車両・両側）**: 左側に種別、右側に行先を表示します（種別未設定時は行先を全幅表示）。
- **描画・フォント**
  - フルカラー LED 風の表示で、種別欄の背景に路線色を適用します（白文字の視認性を保つため、明るい路線色は自動で輝度上限を調整）。
  - 同梱フォント **DotGothic16** を使用して実行時に描画し、ドット格子表現と 80% 輝度調整を加えて発光描画（`LIGHT`）します。
- **多言語・運行連動**
  - MTR の `|` 区切り多言語表記に対応し、**5 秒ごと**に表示言語を切り替えます。
  - 出庫〜始発駅、終着〜入庫、および非公開ルート（hidden route）運行時は **「回送 / Out of Service」** を 5 秒ごとに交互表示します。
  - 終着駅での直通・折り返し時は、停車中から次路線の種別・行先へ切り替わります。

## 車内LCDの仕様

- **配置・画面構成**
  - 各車のドア上右側（片側 4 箇所・両側計 8 箇所）に 17 型 16:9 ワイド LCD を配置しています。
  - **上部ヘッダ**: 種別（路線色枠）、行先（`〜ゆき` / `for 〜`）、状態見出し（走行中 `次は` / `Next`、停車中 `ただいま` / `Now stopping at`）、次駅・当駅名、右上に号車番号（`号車` / `Car`）を表示します。
  - **下部エリア**: 最大 6 駅の停車駅路線図を表示します。終点まで残り 6 駅以内になると駅名表示を固定し、現在位置マーカーと矢印のみを進めます。
- **進行方向・視認性**
  - 左右の壁面で進行方向に合わせて路線図の向きを自動で反転します（終着での折り返し時にも追従）。
  - 通過済みの駅名および区間は薄いグレーで表示します。
  - 現在位置・進行矢印の色は、路線色との色差・輝度差から見やすい色をパレットから自動選択します。
- **多言語・停車中案内画面**
  - 駅名・種別・行先・見出しは **5 秒ごと**に日本語と英語を切り替えます（MTR の `|` 区切り表記対応）。
  - 停車中は **路線図 30 秒 → 停車中案内画面（「発車までしばらくお待ちください。」・路線名・種別・行先）10 秒** の 40 秒周期で切り替わります。
  - 回送時（非営業・hidden route）は路線図を非表示にし、「回送 / Out of Service」を大きく表示します。

## 使い方

1. このフォルダを Minecraft の `resourcepacks` フォルダに配置します。
2. Minecraft のリソースパック設定で有効化します。
3. 車両選択画面から MCT-A（Narrow または Wide）の車両を選び、`Mc → T → M → Tc` の順に連結します。
4. リソースパック変更後は、ゲーム内で `F3 + T` を押して再読み込みできます。

## ファイル構成

```text
assets/mtr/
  mtr_custom_resources.json : 車両・車両スクリプト・サウンドの定義
  mct_a/n/                  : 標準幅（Narrow）のモデル・テクスチャ
  mct_a/w/                  : 広幅（Wide）のモデル・テクスチャ
  properties_mct_a_*.json   : 幅・車種別の描画設定
  definition_mct_a_*.json   : 幅別のパーツ配置定義
  scripts/
    mct_a_displays.js : MCT-A CONFIG・create/render/dispose エントリー
    mct_common.js     : 共通ライフサイクル・パネル・汎用関数
    mct_route.js      : 運行情報、次路線キャッシュ、状態遷移、RouteView
    mct_lcd.js        : 車内LCD表示モデル・描画
    mct_led.js        : 方向幕（車外LED）描画
    mct_glass.js      : ガラス描画
  fonts/                    : DotGothic16フォントとOFLライセンス
```

## ライセンス・クレジット

### 本パックのライセンス

本パック（移植・改造した車体モデル、独自スクリプト、設定ファイル、ドキュメント、サムネイル等）は **Creative Commons Attribution 4.0 International (CC BY 4.0)** で提供します（[LICENSE](LICENSE) 参照）。
※ 未改変で同梱している第三者フォント（DotGothic16）のみ対象外となり、SIL Open Font License 1.1 が適用されます。

### 元作品・第三者クレジット

詳細な出典は [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) を参照してください。

- **元作品（車体モデル）**: 水音車両 MCT-A（Minato Commuter Train A）
  - 作者：水音車両（meitetsu600V）
  - 移植元：RTM 向け車両パック「MCT-A」
  - 元規約：水音車両公開作品利用規約「個別事項A」（https://minatocc.com/archives/650）
    - 同規約に基づき RTM から MTR4 向けに改造・移植し、2.4 の規定により本パックのライセンスを CC BY 4.0 としています。
  - 一部モデルパーツ：山城タカミ氏製作 TTK+（元パックの readme に記載のクレジット）
- **車外行先表示フォント（別ライセンス）**: DotGothic16 Regular
  - Copyright 2020 The DotGothic16 Project Authors
  - ライセンス：SIL Open Font License 1.1（`assets/mtr/fonts/dotgothic16-ofl.txt`）
