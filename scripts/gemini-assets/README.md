# 离线 Gemini 视听资产生产与对比画廊工具链

本目录提供与日常编译、打包和 CI **完全隔离**的离线视听资产生产脚本、本地成本账本与单页 HTML 视听对比画廊生成器（参见 `ADR-0018`）。

- **绝不挂钩常规构建或 CI**：仅在维护者显式手动执行时调用本机 `gemini-api` CLI。
- **预算护栏**：默认将候选素材与本地成本账本写入 `.gemini-assets-staging/`（已加入 `.gitignore`），累计估算达到 **$30.00 软提醒线**时清晰告警（配合 Google AI Studio $40.00 硬上限）。

## 1. `--dry-run` 离线预检（零网络计费调用）

```bash
# 查看全部板块与可选键
node scripts/gemini-assets/generate.mjs --list-sections

# 预检 App Icon 3 张候选（零网络调用）
node scripts/gemini-assets/generate.mjs --section app-icon --count 3 --dry-run

# 预检单个牌友角色锚点与 6 档牌友情绪
node scripts/gemini-assets/generate.mjs --section persona --persona QuickHothead --mood all --dry-run

# 预检牌桌配乐 / 高光音刺 / 骨牌拟音短视频
node scripts/gemini-assets/generate.mjs --section bgm --track all --dry-run
node scripts/gemini-assets/generate.mjs --section stingers --stinger all --dry-run
node scripts/gemini-assets/generate.mjs --section foley --foley all --dry-run
```

## 2. 按板块手动生成候选素材

确认 `gemini-api whoami` 凭证正确后，去掉 `--dry-run` 即可按板块独立执行：

```bash
# 仅先生成角色基准锚点，确认满意后再以锚点作参考图仅派生 6 档情绪（不重复生成锚点）
node scripts/gemini-assets/generate.mjs --section persona --persona QuickHothead --mood anchor --count 2
node scripts/gemini-assets/generate.mjs --section persona --persona QuickHothead --mood moods --ref .gemini-assets-staging/candidates/personas/QuickHothead/anchor-01.png
```

## 3. 生成本地 HTML 视听对比画廊

```bash
node scripts/gemini-assets/build-gallery.mjs \
  --candidates .gemini-assets-staging/candidates \
  --out .gemini-assets-staging/gallery.html
```

直接在浏览器打开 `.gemini-assets-staging/gallery.html`（或用本地静态服务预览以启用 WebAudio 无缝循环），一屏完成多尺寸圆角图标、桌布叠牌面、大厅磨砂卡片、5×6 牌友表情网格、深青底色去背书法纹章、无缝循环配乐与 15 槽位动作音效试听与定稿标记。

## 4. 书法纹章去背与视觉定稿打包入库

```bash
# 对绿幕书法纹章做去背与溢色抑制（保留原图到 candidates-raw）
uv run --offline --with pillow --with numpy python3 scripts/gemini-assets/image_ops.py \
  key-calligraphy \
  --in-dir .gemini-assets-staging/candidates-raw/calligraphy \
  --out-dir .gemini-assets-staging/candidates/calligraphy

# 离线校验定稿清单（零磁盘写入）
node scripts/gemini-assets/finalize-visuals.mjs \
  --picks .gemini-assets-staging/picks-visuals-final.json --dry-run

# 将画廊签收的定稿视觉素材压缩并打包入库（App Icon PNG、2K WebP 背景、5×6 分角色 WebP 表情图集、去背 WebP 书法纹章）
node scripts/gemini-assets/finalize-visuals.mjs \
  --picks .gemini-assets-staging/picks-visuals-final.json
```

## 5. 听觉母带精裁与定稿入库

```bash
# 对 Lyria 3.5 配乐做自动节拍/频谱无缝循环母带化并编码为 AAC .m4a
uv run --offline --with numpy python3 scripts/gemini-assets/audio_ops.py \
  master-bgm \
  --in .gemini-assets-staging/candidates-raw/bgm/tea_lounge-01.wav \
  --out .gemini-assets-staging/candidates/bgm/tea_lounge-01.m4a

# 从拟音短视频或 CC0 真实录音中提取干净瞬态骨牌碰撞切片
uv run --offline --with numpy python3 scripts/gemini-assets/audio_ops.py \
  extract-foley \
  --in .gemini-assets-staging/candidates/foley/tile_discard_heavy.mp4 \
  --out-dir .gemini-assets-staging/foley-sliced \
  --prefix tile_discard_heavy

# 离线校验听觉定稿清单（零磁盘写入）
node scripts/gemini-assets/finalize-audio.mjs \
  --picks .gemini-assets-staging/picks-audio-final.json --dry-run

# 将画廊签收的定稿听觉资产入库（2 首无缝循环牌桌配乐 AAC + 15 槽位动作音效母带 WAV 与清单）
node scripts/gemini-assets/finalize-audio.mjs \
  --picks .gemini-assets-staging/picks-audio-final.json
```

## 6. 自动化测试（零真实 API 网络调用）

```bash
node --test scripts/gemini-assets/*.test.mjs
```
