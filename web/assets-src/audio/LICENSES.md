# 听觉资产来源与许可清单（Audio Provenance & Licenses）

本目录收录经离线母带精裁与本地 HTML 画廊人工签收的`动作音效`（`TableSfx`）15 槽位母带 WAV 源素材（`sfx/`），配套无缝循环`牌桌配乐`（`TableBgm`）位于 `web/public/assets/bgm/`（遵循 `ADR-0018`）。

## 1. 开源真实录音来源（CC0 1.0 Public Domain）

- **资产包**：Kenney Casino Audio Pack（作者：Kenney.nl）
- **上游页面**：<https://kenney.nl/assets/casino-audio>
- **核验分发仓库**：<https://github.com/drwhut/tabletop-club>（`game/Sounds/Cards/` 与 `game/CREDITS.tres` 标注 `SOUND EFFECTS: Kenney.nl`；仓库代码为 MIT 许可，音频原始素材为 CC0 1.0）
- **许可证**：[CC0 1.0 Universal (Public Domain Dedication)](https://creativecommons.org/publicdomain/zero/1.0/) — 允许自由商用、修改、派生与再分发，无强制署名要求。
- **经核验与精裁入库的槽位映射**：
  - `sfx/hover.wav` ← `cardSlide1.wav`（瞬态精裁 65.0 ms、70 Hz 高通、零爆音淡入淡出）
  - `sfx/pass.wav` ← `cardSlide4.wav`（瞬态精裁 76.0 ms、70 Hz 高通、零爆音淡入淡出）
  - `sfx/draw_01.wav` ← `cardPlace4.wav`（瞬态精裁 91.6 ms）
  - `sfx/draw_02.wav` ← `cardPlace1.wav`（瞬态精裁 78.1 ms）
  - `sfx/draw_03.wav` ← `cardPlace3.wav`（瞬态精裁 71.7 ms）

## 2. 离线 Gemini API 生成来源（`ADR-0018`）

以下资产均在开发期通过本机 `gemini-api` CLI 手动离线生成，经 `scripts/gemini-assets/audio_ops.py` 精裁母带化并由维护者在本地画廊签收定稿，绝不在日常构建或运行时调用任何云端 API：

- **Lyria 3.5（`lyria-3.5`）纯器乐`牌桌配乐`**：
  - `web/public/assets/bgm/tea_lounge.m4a`（「雀室茶韵」，新中式 Lo-Fi 爵士，70.244s 等功率续接无缝循环，160 kbps AAC）
  - `web/public/assets/bgm/night_banquet.m4a`（「夜宴微醺」，复古海派/港风爵士，84.553s 等功率续接无缝循环，160 kbps AAC）
- **Lyria 3.5（`lyria-3.5`）高光乐器音刺**：
  - `sfx/action_prompt.wav`、`sfx/draw_game.wav`、`sfx/confirm.wav`
- **`gemini-omni-1.2-flash` 物理骨牌拟音短视频抽轨**：
  - `sfx/select.wav`
  - `sfx/discard_light_01.wav`、`sfx/discard_light_02.wav`、`sfx/discard_light_03.wav`
  - `sfx/discard_heavy_01.wav`、`sfx/discard_heavy_02.wav`、`sfx/discard_heavy_03.wav`
  - `sfx/added_kong_suspense.wav`
- **物理骨牌拟音 + Lyria 3.5 音刺混合母带**：
  - `sfx/meld_pon_01.wav`、`sfx/meld_pon_02.wav`
  - `sfx/meld_kong.wav`
  - `sfx/win_tier_1.wav`、`sfx/win_tier_2.wav`、`sfx/win_tier_3.wav`

## 3. 一次性离线生产成本账本核验

- 视觉资产阶段（#130，67 次调用）：`$6.38`
- 听觉资产阶段（#131，22 次调用：`bgm` ×4 `$0.60` + `stingers` ×14 `$2.10` + `foley` ×4 `$1.60`）：`$4.30`
- **音画累计总估算支出**：**`$10.68`**（远低于 `$30.00` 软提醒线与 `$40.00` 硬上限）。
