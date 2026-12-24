# MCT-A (Minato Commuter Train A) — MTR4 Resource Pack

架空の通勤電車「MCT-A」をMTR4に追加するリソースパックです。
標準幅（narrow）と広幅（wide）の車両を、それぞれ4車種ずつ収録しています。

## 確認環境

- Minecraft 1.20.1（pack_format 15）
- MTR 4.0.5
- JCM (MTR Scripting) 2.2.2

車内LCD・車外LED・UVカットガラスなどの表示機能には **JCM 2.2** が必要です。

## 収録車両

ID形式: `mct_a_<幅>_<役割>`

| 幅 | 説明 | 車幅 |
|---|---|---:|
| `n` | 標準幅 | 2.88 m |
| `w` | 広幅 | 3.04 m |

| 役割 | 説明 |
|---|---|
| `mc` | 先頭寄り運転台（Mc） |
| `t` | 付随車（T） |
| `m` | 電動車（M、パンタグラフ付き） |
| `tc` | 末尾寄り運転台（Tc） |

**連結順（物理的な編成順）:** Mc → T → M → Tc

### モデル仕様

| 項目 | 内容 |
|---|---|
| 全長 | 20.42 m（Z -10.21 ～ +10.21） |
| レール面 | Y = 0（車輪下端） |
| 床面高さ | レール面から約1.04 m |
| 台車中心 | -6.8 m / +6.8 m（DT138、`bogie.obj`） |
| ドア | `doorFL` / `doorBL` / `doorFR` / `doorBR`、ガラス付きドアは `doorFL1..` 系。開閉時にZ方向へ±0.6875 m移動 |

## 主な特徴

- 車外LED行先表示（DotGothic16）
- 車内LCD表示（次駅・停車駅、路線図、直通案内、号車表示）
  - 左右の路線図は進行方向に合わせて切り替わります
  - 終点まで6駅になると駅名を固定し、矢印で現在位置を進めます
  - 停車中の英語表示は「Now stopping at」です
- ドア開閉に連動する緑のUVカットガラス表現
- 進行方向に連動する前照灯・尾灯、丸形前照灯
- 走行音・ドア音：MTR4本体のEidan 9000系サウンドを使用
- 貫通扉の通行と乗降判定用のインテリアマーカー

> 走行音・ドア音はMTR4本体に同梱されたEidan 9000系のサウンドを参照しています（このパックに音源ファイルは同梱していません）。

## 使い方

1. このフォルダを Minecraft の `resourcepacks` フォルダに配置します。
2. Minecraft のリソースパック設定で有効化します。
3. 車両選択画面から MCT-A の車両を選び、`Mc → T → M → Tc` の順に連結します。
4. リソースパック変更後は、ゲーム内で `F3 + T` を押して再読み込みできます。

## ファイル構成

```text
assets/mtr/
  mtr_custom_resources.json : 車両・車両スクリプト・サウンドの定義
  mct_a/n/                  : 標準幅のモデル・テクスチャ
  mct_a/w/                  : 広幅のモデル・テクスチャ
  properties_mct_a_*.json   : 幅・車種別の描画設定
  definition_mct_a_*.json   : 幅別のパーツ配置定義
  scripts/
    mct_a_displays.js : MCT-A CONFIG・create/render/dispose エントリー
    mct_common.js     : 共通ライフサイクル・パネル・汎用関数
    mct_route.js      : 運行情報、次路線キャッシュ、状態遷移、RouteView
    mct_lcd.js        : LCD表示モデル・描画
    mct_led.js        : 車外LED描画
    mct_glass.js      : ガラス描画
  fonts/              : DotGothic16フォントとOFLライセンス
  sounds/mct_a/             : MCT-A付属のドア音（Eidan 9000系サウンド使用時は未使用）
  sounds.json               : サウンドイベント定義
```

## 技術メモ

- モデルは `MCTA_base.zip` を RTM MQO から MTR4 向けに変換したものです。変換スクリプトはこのパックには含まれていません。
- OBJ は `flipTextureV = true`（BlenderエクスポートのV方向）です。
- 車内LCD・車外LED・UVカットガラスは `mct_a_displays.js` から共通ライフサイクルを経由して実行時に描画します。
- 運行状態と次路線キャッシュは `mct_route.js` が一元管理し、LCD・LED は同一フレームの `RouteView` のみを描画入力にします。
- デバッグログは `CONFIG.debugRoute = true` で切り替えられます（利用可能な `console.log` / `print` がある環境でのみ出力）。
- 車両定義の `bveSoundBaseResource` に `eidan_9000` を設定し、MTR4本体同梱のEidan 9000系サウンド（走行音・ドア音）を使用しています。
- 横長の前照灯・尾灯は `headlight_glow` / `taillight_glow`、丸形前照灯は `projector_glow` です。Mc/Tc で `ON_ROUTE_FORWARDS` と `ON_ROUTE_BACKWARDS` の条件が反転します。
- 詳細なパーツ構成や描画条件は、各車両の `properties_mct_a_*.json` と OBJ/MTL を参照してください。

スクリプトの構文確認と模擬テスト:

```bash
for f in assets/mtr/scripts/*.js; do node --check "$f" || exit 1; done
node tests/mock_tests.js
git diff --check
```

`tests/mock_tests.js` は Node.js 上で JCM API を模擬し、T01〜T58 の連続フレーム検証（スナップショット独立、ALL復元、到着コミット、発車後の引渡し、折返し、再読み込み、異常系、LCD/LED契約）を行います。ゲーム内の実機検証は別途必要です。

## ライセンス・クレジット

本パックの作者が作成・改変した部分（独自スクリプト、テクスチャ、改造した車体モデル・設定・ドキュメント等）は **CC BY 4.0** で提供します（[LICENSE](LICENSE) 参照）。

以下の第三者素材はパック本体のライセンスから除外され、それぞれの条件に従います。詳細な出典・変更点は [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt) を参照してください。

- 車体モデル・ドア音: 水音車両 MCT-A（個別事項A）
  - 一部モデルパーツ: 山城タカミ氏製作 TTK+
- 車外行先表示フォント: DotGothic16 Regular（SIL OFL 1.1）

