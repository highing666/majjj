#!/usr/bin/env node
import { execFileSync as defaultExecFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ALL_SECTIONS,
  AUDIO_STINGERS,
  BGM_TRACKS,
  CALLIGRAPHY_EMBLEMS,
  DEFAULT_MODELS,
  FOLEY_CLIPS,
  KNOWN_MODELS_BY_MODALITY,
  PERSONAS,
  PERSONA_MOODS,
  buildAppIconPrompt,
  buildLobbyBgPrompt,
  buildPersonaAnchorPrompt,
  buildPersonaMoodPrompt,
  buildTableFeltPrompt,
} from "./catalog.mjs";
import {
  appendLedgerEntry,
  estimateJobCostUsd,
  evaluateBudgetAlert,
  formatUsd,
  readLedger,
  roundUsd,
  summarizeLedger,
} from "./ledger.mjs";

const SUPPORTED_REF_EXTENSIONS = new Set([".png", ".webp", ".jpg", ".jpeg"]);

function padIndex(n) {
  return String(n).padStart(2, "0");
}

function resolveModel(command, override) {
  const allowed = KNOWN_MODELS_BY_MODALITY[command] ?? [];
  if (override === undefined || override === null) {
    return DEFAULT_MODELS[command];
  }
  const trimmed = String(override).trim();
  if (!trimmed || !allowed.includes(trimmed)) {
    throw new Error(
      `模型参数无效 ("${String(override)}")：${command} 模态支持的模型为 ${allowed.join(", ")}`,
    );
  }
  return trimmed;
}

function findExistingAnchor(candidatesRoot, personaId) {
  const personaDir = path.join(candidatesRoot, "personas", personaId);
  for (const ext of [".png", ".webp", ".jpg", ".jpeg"]) {
    const exact = path.join(personaDir, `anchor${ext}`);
    if (fs.existsSync(exact)) return exact;
  }
  if (fs.existsSync(personaDir)) {
    const matches = fs
      .readdirSync(personaDir)
      .filter((name) => /^anchor(?:[-_]\d+)?\.(png|webp|jpe?g)$/i.test(name))
      .sort();
    if (matches.length > 0) {
      return path.join(personaDir, matches[0]);
    }
  }
  return null;
}

function validateExplicitRefs(refs) {
  const resolved = [];
  for (const raw of refs) {
    const abs = path.resolve(raw);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`参考图不存在 (Reference image not found): ${abs}`);
    }
    const ext = path.extname(abs).toLowerCase();
    if (!SUPPORTED_REF_EXTENSIONS.has(ext)) {
      throw new Error(
        `参考图格式不受支持 (${ext}): ${abs}，仅支持 ${[...SUPPORTED_REF_EXTENSIONS].join(", ")}`,
      );
    }
    resolved.push(abs);
  }
  return resolved;
}

function buildCliArgs(job) {
  const args = [job.command, job.prompt, "-m", job.model];
  if (job.command === "image" || job.command === "video") {
    if (job.aspectRatio) {
      args.push("--aspect-ratio", job.aspectRatio);
    }
    if (job.command === "image" && job.imageSize) {
      args.push("--image-size", job.imageSize);
    }
    if (job.command === "video" && job.resolution) {
      args.push("--resolution", job.resolution);
    }
    for (const refPath of job.referencePaths) {
      args.push("-i", refPath);
    }
  }
  args.push("--out", job.outputPath, "-o", "json");
  return args;
}

function makeJob(spec) {
  const estimatedUsd = estimateJobCostUsd({
    command: spec.command,
    imageSize: spec.imageSize,
    resolution: spec.resolution,
  });
  const job = {
    section: spec.section,
    assetId: spec.assetId,
    label: spec.label,
    command: spec.command,
    model: spec.model,
    prompt: spec.prompt,
    aspectRatio: spec.aspectRatio ?? null,
    imageSize: spec.imageSize ?? null,
    resolution: spec.resolution ?? null,
    referencePaths: spec.referencePaths ?? [],
    refStatus: spec.refStatus ?? "not_required",
    dependsOnAssetId: spec.dependsOnAssetId ?? null,
    outputPath: spec.outputPath,
    estimatedUsd,
    cliArgs: [],
  };
  if (!job.prompt || job.prompt.trim().length < 10) {
    throw new Error(`提示词无效或过短: ${job.assetId}`);
  }
  job.cliArgs = buildCliArgs(job);
  return job;
}

function selectByIdOrAll(list, selector, kindLabel) {
  if (!selector || selector === "all") {
    return list;
  }
  const found = list.find((item) => item.id === selector);
  if (!found) {
    throw new Error(
      `未知的 ${kindLabel}: "${selector}"，可选项：${list.map((i) => i.id).join(", ")}, all`,
    );
  }
  return [found];
}

function planSingleImageSection(ctx, config) {
  const model = resolveModel("image", ctx.options.model);
  const jobs = [];
  for (let i = 1; i <= ctx.count; i += 1) {
    jobs.push(
      makeJob({
        section: ctx.section,
        assetId: `${ctx.section}-${padIndex(i)}`,
        label: `${config.label} #${i}`,
        command: "image",
        model,
        aspectRatio: config.aspectRatio,
        imageSize: config.imageSize,
        prompt: config.buildPrompt(),
        referencePaths: ctx.explicitRefs,
        refStatus: ctx.explicitRefs.length > 0 ? "present" : "not_required",
        outputPath: path.join(ctx.candidatesRoot, ctx.section, `${ctx.section}-${padIndex(i)}.png`),
      }),
    );
  }
  return jobs;
}

function planCatalogSection(ctx, config) {
  const model = resolveModel(config.command, ctx.options.model);
  const selected = selectByIdOrAll(config.items, config.selector, config.kindLabel);
  const jobs = [];
  for (const item of selected) {
    for (let i = 1; i <= ctx.count; i += 1) {
      const filename =
        ctx.count === 1 ? `${item.id}.${config.ext}` : `${item.id}-${padIndex(i)}.${config.ext}`;
      const assetId =
        ctx.count === 1
          ? `${config.idPrefix}-${item.id}`
          : `${config.idPrefix}-${item.id}-${padIndex(i)}`;
      jobs.push(
        makeJob({
          section: ctx.section,
          assetId,
          label: `${config.formatLabel(item)}${ctx.count > 1 ? ` #${i}` : ""}`,
          command: config.command,
          model,
          aspectRatio: item.aspectRatio ?? null,
          imageSize: item.imageSize ?? null,
          resolution: item.resolution ?? null,
          prompt: item.prompt,
          referencePaths: config.acceptsRefs ? ctx.explicitRefs : [],
          refStatus:
            config.acceptsRefs && ctx.explicitRefs.length > 0 ? "present" : "not_required",
          outputPath: path.join(ctx.candidatesRoot, config.subdir, filename),
        }),
      );
    }
  }
  return jobs;
}

function planPersonaSection(ctx) {
  const model = resolveModel("image", ctx.options.model);
  const selectedPersonas = selectByIdOrAll(PERSONAS, ctx.options.persona || "all", "牌友角色");
  const moodSelector = ctx.options.mood || "all";
  const includeAnchor = moodSelector === "all" || moodSelector === "anchor";
  const selectedMoods =
    moodSelector === "anchor"
      ? []
      : moodSelector === "moods" || moodSelector === "all"
        ? PERSONA_MOODS
        : selectByIdOrAll(PERSONA_MOODS, moodSelector, "牌友情绪");

  const jobs = [];
  for (const persona of selectedPersonas) {
    let plannedAnchorPath = null;
    let plannedAnchorAssetId = null;
    if (includeAnchor) {
      for (let i = 1; i <= ctx.count; i += 1) {
        const filename = ctx.count === 1 ? "anchor.png" : `anchor-${padIndex(i)}.png`;
        const assetId =
          ctx.count === 1 ? `${persona.id}-anchor` : `${persona.id}-anchor-${padIndex(i)}`;
        const outPath = path.join(ctx.candidatesRoot, "personas", persona.id, filename);
        if (!plannedAnchorPath) {
          plannedAnchorPath = outPath;
          plannedAnchorAssetId = assetId;
        }
        jobs.push(
          makeJob({
            section: ctx.section,
            assetId,
            label: `${persona.name} 基准锚点${ctx.count > 1 ? ` #${i}` : ""}`,
            command: "image",
            model,
            aspectRatio: "1:1",
            imageSize: "1K",
            prompt: buildPersonaAnchorPrompt(persona),
            referencePaths: ctx.explicitRefs,
            refStatus: ctx.explicitRefs.length > 0 ? "present" : "not_required",
            outputPath: outPath,
          }),
        );
      }
    }

    const existingAnchor = findExistingAnchor(ctx.candidatesRoot, persona.id);
    for (const mood of selectedMoods) {
      let referencePaths = [];
      let refStatus = "missing";
      let dependsOnAssetId = null;
      if (ctx.explicitRefs.length > 0) {
        referencePaths = ctx.explicitRefs;
        refStatus = "present";
      } else if (existingAnchor) {
        referencePaths = [existingAnchor];
        refStatus = "present";
      } else if (plannedAnchorPath) {
        referencePaths = [plannedAnchorPath];
        refStatus = "planned_in_batch";
        dependsOnAssetId = plannedAnchorAssetId;
      }

      for (let i = 1; i <= ctx.count; i += 1) {
        const filename = ctx.count === 1 ? `${mood.id}.png` : `${mood.id}-${padIndex(i)}.png`;
        jobs.push(
          makeJob({
            section: ctx.section,
            assetId:
              ctx.count === 1
                ? `${persona.id}-${mood.id}`
                : `${persona.id}-${mood.id}-${padIndex(i)}`,
            label: `${persona.name} · ${mood.label}${ctx.count > 1 ? ` #${i}` : ""}`,
            command: "image",
            model,
            aspectRatio: "1:1",
            imageSize: "1K",
            prompt: buildPersonaMoodPrompt(persona, mood),
            referencePaths,
            refStatus,
            dependsOnAssetId,
            outputPath: path.join(ctx.candidatesRoot, "personas", persona.id, filename),
          }),
        );
      }
    }
  }
  return jobs;
}

const SECTION_PLANNERS = {
  "app-icon": (ctx) =>
    planSingleImageSection(ctx, {
      label: "App Icon 候选",
      aspectRatio: "1:1",
      imageSize: "2K",
      buildPrompt: buildAppIconPrompt,
    }),
  "table-felt": (ctx) =>
    planSingleImageSection(ctx, {
      label: "牌桌舞台桌布 2K 候选",
      aspectRatio: "16:9",
      imageSize: "2K",
      buildPrompt: buildTableFeltPrompt,
    }),
  "lobby-bg": (ctx) =>
    planSingleImageSection(ctx, {
      label: "大厅氛围背景 2K 候选",
      aspectRatio: "16:9",
      imageSize: "2K",
      buildPrompt: buildLobbyBgPrompt,
    }),
  persona: planPersonaSection,
  calligraphy: (ctx) =>
    planCatalogSection(ctx, {
      command: "image",
      items: CALLIGRAPHY_EMBLEMS,
      selector: ctx.options.emblem || "all",
      kindLabel: "书法纹章",
      idPrefix: "calligraphy",
      subdir: "calligraphy",
      ext: "png",
      acceptsRefs: true,
      formatLabel: (e) => `书法纹章「${e.label}」`,
    }),
  bgm: (ctx) =>
    planCatalogSection(ctx, {
      command: "music",
      items: BGM_TRACKS,
      selector: ctx.options.track || "all",
      kindLabel: "牌桌配乐曲目",
      idPrefix: "bgm",
      subdir: "bgm",
      ext: "wav",
      acceptsRefs: false,
      formatLabel: (t) => `牌桌配乐「${t.title}」(${t.style})`,
    }),
  stingers: (ctx) =>
    planCatalogSection(ctx, {
      command: "music",
      items: AUDIO_STINGERS,
      selector: ctx.options.stinger || "all",
      kindLabel: "高光音刺",
      idPrefix: "stinger",
      subdir: "stingers",
      ext: "wav",
      acceptsRefs: false,
      formatLabel: (s) => `高光音刺「${s.label}」`,
    }),
  foley: (ctx) =>
    planCatalogSection(ctx, {
      command: "video",
      items: FOLEY_CLIPS,
      selector: ctx.options.foley || "all",
      kindLabel: "拟音素材",
      idPrefix: "foley",
      subdir: "foley",
      ext: "mp4",
      acceptsRefs: true,
      formatLabel: (c) => `骨牌拟音「${c.label}」`,
    }),
};

export function planJobs(options) {
  const section = options.section;
  const planner = SECTION_PLANNERS[section];
  if (!planner) {
    throw new Error(
      `未知的资产板块: "${String(section)}"，可选项：${ALL_SECTIONS.join(", ")}`,
    );
  }

  const count = options.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 10) {
    throw new Error(`--count 必须为 1–10 的整数，收到：${String(count)}`);
  }

  const outDir = path.resolve(options.outDir || ".gemini-assets-staging");
  const candidatesRoot = path.join(outDir, "candidates");
  const explicitRefs = validateExplicitRefs(options.refs ?? []);

  const jobs = planner({
    section,
    options,
    count,
    outDir,
    candidatesRoot,
    explicitRefs,
  });

  const projectedBatchUsd = roundUsd(jobs.reduce((acc, j) => acc + j.estimatedUsd, 0));

  return {
    section,
    outDir,
    candidatesRoot,
    jobs,
    projectedBatchUsd,
  };
}

function parseGeminiCliJson(rawOutput, fallbackPath) {
  const trimmed = String(rawOutput || "").trim();
  if (!trimmed) {
    return { path: fallbackPath, responseId: null };
  }
  try {
    const parsed = JSON.parse(trimmed);
    return {
      path: parsed.path || fallbackPath,
      responseId: parsed.response_id || parsed.id || null,
    };
  } catch {
    const lines = trimmed
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    return { path: lines[lines.length - 1] || fallbackPath, responseId: null };
  }
}

export function runGenerate(options, deps = {}) {
  const execFile = deps.execFileSync ?? defaultExecFileSync;
  const nowFn = deps.now ?? (() => new Date());
  const writeOut = deps.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const writeErr = deps.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  const geminiBin = deps.geminiBin ?? "gemini-api";

  const plan = planJobs(options);
  const ledgerPath = path.resolve(options.ledgerPath || path.join(plan.outDir, "ledger.json"));
  const initialLedger = readLedger(ledgerPath);
  const preAlert = evaluateBudgetAlert(initialLedger, plan.projectedBatchUsd);

  if (options.dryRun) {
    const result = {
      dryRun: true,
      section: plan.section,
      outDir: plan.outDir,
      ledgerPath,
      jobCount: plan.jobs.length,
      projectedBatchUsd: plan.projectedBatchUsd,
      budgetSummary: summarizeLedger(initialLedger),
      budgetAlert: preAlert,
      jobs: plan.jobs,
    };
    if (!options.json) {
      writeOut(
        `[DRY-RUN] 板块=${plan.section}，共 ${plan.jobs.length} 项任务，预计费用 ${formatUsd(plan.projectedBatchUsd)}（零网络计费调用）`,
      );
      for (const job of plan.jobs) {
        const refNote =
          job.refStatus === "not_required"
            ? ""
            : ` | ref=${job.refStatus}${job.referencePaths.length > 0 ? ` (${job.referencePaths.join(", ")})` : ""}`;
        writeOut(
          `  - ${job.assetId}: ${geminiBin} ${job.command} -m ${job.model} -> ${job.outputPath} (~${formatUsd(job.estimatedUsd)})${refNote}`,
        );
      }
      if (preAlert.level !== "ok") {
        writeErr(preAlert.message);
      } else {
        writeOut(preAlert.message);
      }
    }
    return result;
  }

  // Live execution safety check: prevent wasting API calls on persona mood without anchor ref unless opted in
  if (!options.allowMissingRef) {
    const missingRefJobs = plan.jobs.filter((j) => j.refStatus === "missing");
    if (missingRefJobs.length > 0) {
      throw new Error(
        `以下情绪派生任务缺少角色基准锚点参考图：${missingRefJobs.map((j) => j.assetId).join(", ")}。请先生成锚点图或通过 --ref 指定参考图（或加 --allow-missing-ref 强制继续）。`,
      );
    }
  }

  if (preAlert.level !== "ok") {
    writeErr(preAlert.message);
  }

  const executed = [];
  const actualOutputByAssetId = new Map();
  let latestSummary = summarizeLedger(initialLedger);
  let latestAlert = preAlert;

  for (const job of plan.jobs) {
    // If an anchor generated earlier in the same batch was written with a rewritten extension
    // (e.g. .jpg instead of .png), propagate the actual path into dependent mood jobs.
    if (job.dependsOnAssetId && actualOutputByAssetId.has(job.dependsOnAssetId)) {
      job.referencePaths = [actualOutputByAssetId.get(job.dependsOnAssetId)];
      job.cliArgs = buildCliArgs(job);
    }

    fs.mkdirSync(path.dirname(job.outputPath), { recursive: true });
    const rawOut = execFile(geminiBin, job.cliArgs, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const parsedOut = parseGeminiCliJson(rawOut, job.outputPath);
    actualOutputByAssetId.set(job.assetId, parsedOut.path);

    const updated = appendLedgerEntry(ledgerPath, {
      timestamp: nowFn().toISOString(),
      section: job.section,
      assetId: job.assetId,
      command: job.command,
      model: job.model,
      estimatedUsd: job.estimatedUsd,
      outputPath: parsedOut.path,
      responseId: parsedOut.responseId,
      status: "ok",
    });
    latestSummary = updated.summary;
    latestAlert = updated.alert;
    executed.push({
      assetId: job.assetId,
      outputPath: parsedOut.path,
      responseId: parsedOut.responseId,
      estimatedUsd: job.estimatedUsd,
    });

    if (!options.json) {
      writeOut(
        `[OK] ${job.assetId} -> ${parsedOut.path} (~${formatUsd(job.estimatedUsd)}, 累计 ${formatUsd(latestSummary.totalEstimatedUsd)})`,
      );
    }
  }

  if (latestAlert.level !== "ok") {
    writeErr(latestAlert.message);
  }

  return {
    dryRun: false,
    section: plan.section,
    outDir: plan.outDir,
    ledgerPath,
    jobCount: plan.jobs.length,
    projectedBatchUsd: plan.projectedBatchUsd,
    executed,
    budgetSummary: latestSummary,
    budgetAlert: latestAlert,
  };
}

export function parseCliArgs(argv) {
  const opts = {
    section: null,
    persona: "all",
    mood: "all",
    emblem: "all",
    track: "all",
    stinger: "all",
    foley: "all",
    count: 1,
    refs: [],
    model: undefined,
    outDir: ".gemini-assets-staging",
    ledgerPath: null,
    dryRun: false,
    json: false,
    allowMissingRef: false,
    listSections: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`参数 ${arg} 缺少取值`);
      }
      i += 1;
      return argv[i];
    };

    switch (arg) {
      case "--section":
        opts.section = nextValue();
        break;
      case "--persona":
        opts.persona = nextValue();
        break;
      case "--mood":
        opts.mood = nextValue();
        break;
      case "--emblem":
        opts.emblem = nextValue();
        break;
      case "--track":
        opts.track = nextValue();
        break;
      case "--stinger":
        opts.stinger = nextValue();
        break;
      case "--foley":
        opts.foley = nextValue();
        break;
      case "--count":
        opts.count = Number.parseInt(nextValue(), 10);
        break;
      case "--ref":
        opts.refs.push(nextValue());
        break;
      case "--model":
        opts.model = nextValue();
        break;
      case "--out-dir":
        opts.outDir = nextValue();
        break;
      case "--ledger":
        opts.ledgerPath = nextValue();
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--allow-missing-ref":
        opts.allowMissingRef = true;
        break;
      case "--list-sections":
        opts.listSections = true;
        break;
      case "-h":
      case "--help":
        opts.help = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}`);
    }
  }
  return opts;
}

function printUsage() {
  process.stdout.write(`离线 Gemini 资产生产脚本（仅手动触发，绝不接入构建或 CI）

用法:
  node scripts/gemini-assets/generate.mjs --section <section> [选项]

板块 (--section):
  app-icon     厚玉红中徽章 App Icon (2K 1:1)
  table-felt   深青丝绒暖珀聚光牌桌舞台桌布 (2K 16:9)
  lobby-bg     深青暖珀国风麻将厅大厅背景 (2K 16:9)
  persona      单个或全部牌友角色基准锚点与 6 档牌友情绪 (1K 1:1)
  calligraphy  高光特写手绘书法纹章底图 (chroma green 去背底)
  bgm          Lyria 3.5 无缝循环牌桌配乐（雀室茶韵 / 夜宴微醺）
  stingers     Lyria 3.5 高光乐器音刺（胡牌三档 / 碰 / 杠 / 荒庄 / 确认）
  foley        gemini-omni-1.2-flash 物理骨牌拟音短视频（用于抽干声轨）

常用选项:
  --persona <PersonaId|all>       QuickHothead, TeaSarcasm, StubbornBlamer, ChaosInstigator, TiltedMaster
  --mood <anchor|moods|Mood|all>  anchor（仅锚点）, moods（仅6档情绪）, 单档情绪名, all（锚点+6档情绪）
  --emblem <key|all>              pon, exposed_kong, added_kong, concealed_kong, hu_zimo, hu_ron, rob_kong, multi_ron, draw_game
  --track <key|all>               tea_lounge, night_banquet, all
  --stinger <key|all>             win_tier_1, win_tier_2, win_tier_3, meld_pon, meld_kong, draw_game, confirm, all
  --foley <key|all>               tile_draw_slide, tile_discard_light, tile_discard_heavy, tile_suspense_clink, all
  --count <1-10>                  每项抽卡候选数量（默认 1）
  --ref <path>                    附加/覆盖参考图路径（可重复）
  --model <modelId>               覆盖默认 Gemini 模型（按模态校验白名单）
  --out-dir <dir>                 本地暂存根目录（默认 .gemini-assets-staging）
  --ledger <path>                 本地成本账本路径（默认 <out-dir>/ledger.json）
  --dry-run                       离线预检：校验提示词、参考图与模型参数且零网络计费调用
  --json                          以 JSON 输出结果
  --list-sections                 列出所有板块与可选项
`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      printUsage();
      process.exit(0);
    }
    if (opts.listSections) {
      process.stdout.write(
        `${JSON.stringify(
          {
            sections: ALL_SECTIONS,
            models: KNOWN_MODELS_BY_MODALITY,
            personas: PERSONAS.map((p) => ({ id: p.id, name: p.name })),
            moods: PERSONA_MOODS.map((m) => ({ id: m.id, label: m.label })),
            emblems: CALLIGRAPHY_EMBLEMS.map((e) => ({ id: e.id, label: e.label })),
            bgmTracks: BGM_TRACKS.map((t) => ({ id: t.id, title: t.title })),
            stingers: AUDIO_STINGERS.map((s) => ({ id: s.id, label: s.label })),
            foleyClips: FOLEY_CLIPS.map((f) => ({ id: f.id, label: f.label })),
          },
          null,
          2,
        )}\n`,
      );
      process.exit(0);
    }
    if (!opts.section) {
      printUsage();
      process.exit(2);
    }
    const result = runGenerate(opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
