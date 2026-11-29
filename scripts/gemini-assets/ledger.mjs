import fs from "node:fs";
import path from "node:path";

export const SOFT_BUDGET_ALERT_USD = 30;
export const HARD_BUDGET_CAP_USD = 40;

export const ESTIMATED_UNIT_COSTS_USD = {
  image: {
    "512": 0.05,
    "1K": 0.08,
    "2K": 0.14,
    "4K": 0.24,
    default: 0.1,
  },
  music: {
    default: 0.15,
  },
  video: {
    "360p": 0.25,
    "720p": 0.4,
    "1080p": 0.65,
    "4k": 1.1,
    default: 0.4,
  },
};

export function roundUsd(amount) {
  return Math.round(Number(amount || 0) * 10000) / 10000;
}

export function formatUsd(amount) {
  return `$${Number(amount || 0).toFixed(2)}`;
}

export function createEmptyLedger() {
  return {
    version: 1,
    currency: "USD",
    softAlertUsd: SOFT_BUDGET_ALERT_USD,
    hardCapUsd: HARD_BUDGET_CAP_USD,
    entries: [],
  };
}

export function estimateJobCostUsd({ command, imageSize, resolution }) {
  if (command === "image") {
    const table = ESTIMATED_UNIT_COSTS_USD.image;
    return table[imageSize] ?? table.default;
  }
  if (command === "music") {
    return ESTIMATED_UNIT_COSTS_USD.music.default;
  }
  if (command === "video") {
    const table = ESTIMATED_UNIT_COSTS_USD.video;
    return table[resolution] ?? table.default;
  }
  throw new Error(`Unsupported Gemini CLI modality for cost estimate: ${String(command)}`);
}

export function readLedger(ledgerPath) {
  if (!ledgerPath || !fs.existsSync(ledgerPath)) {
    return createEmptyLedger();
  }
  const raw = fs.readFileSync(ledgerPath, "utf8").trim();
  if (!raw) {
    return createEmptyLedger();
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) {
    throw new Error(`Invalid ledger JSON at ${ledgerPath}: expected object with entries array`);
  }
  return {
    version: typeof parsed.version === "number" ? parsed.version : 1,
    currency: typeof parsed.currency === "string" ? parsed.currency : "USD",
    softAlertUsd:
      typeof parsed.softAlertUsd === "number" && parsed.softAlertUsd > 0
        ? parsed.softAlertUsd
        : SOFT_BUDGET_ALERT_USD,
    hardCapUsd:
      typeof parsed.hardCapUsd === "number" && parsed.hardCapUsd > 0
        ? parsed.hardCapUsd
        : HARD_BUDGET_CAP_USD,
    entries: parsed.entries,
  };
}

export function writeLedger(ledgerPath, ledger) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const tmpPath = `${ledgerPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, ledgerPath);
}

export function summarizeLedger(ledger) {
  const softAlertUsd = ledger.softAlertUsd ?? SOFT_BUDGET_ALERT_USD;
  const hardCapUsd = ledger.hardCapUsd ?? HARD_BUDGET_CAP_USD;
  const bySection = {};
  let total = 0;

  const entries = ledger.entries ?? [];
  for (const entry of entries) {
    const cost = Number(entry.estimatedUsd) || 0;
    total += cost;
    const section = entry.section || "unknown";
    if (!bySection[section]) {
      bySection[section] = { count: 0, estimatedUsd: 0 };
    }
    bySection[section].count += 1;
    bySection[section].estimatedUsd = roundUsd(bySection[section].estimatedUsd + cost);
  }

  const totalEstimatedUsd = roundUsd(total);
  return {
    entryCount: entries.length,
    totalEstimatedUsd,
    bySection,
    softAlertUsd,
    hardCapUsd,
    softAlertReached: totalEstimatedUsd >= softAlertUsd,
    hardCapExceeded: totalEstimatedUsd >= hardCapUsd,
    remainingBeforeSoftUsd: roundUsd(Math.max(0, softAlertUsd - totalEstimatedUsd)),
    remainingBeforeHardUsd: roundUsd(Math.max(0, hardCapUsd - totalEstimatedUsd)),
  };
}

export function evaluateBudgetAlert(ledger, projectedAdditionUsd = 0) {
  const summary = summarizeLedger(ledger);
  const addition = roundUsd(Math.max(0, projectedAdditionUsd));
  const currentUsd = summary.totalEstimatedUsd;
  const projectedUsd = roundUsd(currentUsd + addition);
  const softAlertUsd = summary.softAlertUsd;
  const hardCapUsd = summary.hardCapUsd;

  if (projectedUsd >= hardCapUsd) {
    return {
      level: "hard_cap_warning",
      currentUsd,
      projectedAdditionUsd: addition,
      projectedUsd,
      softAlertUsd,
      hardCapUsd,
      message: `[BUDGET ALERT] 累计估算支出将达到 ${formatUsd(projectedUsd)}（当前 ${formatUsd(currentUsd)} + 本批 ${formatUsd(addition)}），已触及/超过 ${formatUsd(hardCapUsd)} 硬上限！请暂停批量抽卡并核对 Google AI Studio 账单。`,
    };
  }

  if (projectedUsd >= softAlertUsd) {
    return {
      level: "soft_alert",
      currentUsd,
      projectedAdditionUsd: addition,
      projectedUsd,
      softAlertUsd,
      hardCapUsd,
      message: `[BUDGET ALERT] 累计估算支出达到 ${formatUsd(projectedUsd)}（当前 ${formatUsd(currentUsd)} + 本批 ${formatUsd(addition)}），已触发 ${formatUsd(softAlertUsd)} 软提醒线（距离 ${formatUsd(hardCapUsd)} 硬上限剩余 ${formatUsd(Math.max(0, hardCapUsd - projectedUsd))}）。建议优先定稿收敛，预留精修余量。`,
    };
  }

  return {
    level: "ok",
    currentUsd,
    projectedAdditionUsd: addition,
    projectedUsd,
    softAlertUsd,
    hardCapUsd,
    message: `预算状态正常：当前 ${formatUsd(currentUsd)}，本批预计 ${formatUsd(addition)}，预计合计 ${formatUsd(projectedUsd)} / ${formatUsd(softAlertUsd)} 软提醒线（硬上限 ${formatUsd(hardCapUsd)}）。`,
  };
}

export function appendLedgerEntry(ledgerPath, entry) {
  const ledger = readLedger(ledgerPath);
  const normalized = {
    timestamp: entry.timestamp || new Date().toISOString(),
    section: entry.section,
    assetId: entry.assetId,
    command: entry.command,
    model: entry.model,
    estimatedUsd: roundUsd(entry.estimatedUsd),
    outputPath: entry.outputPath,
    status: entry.status || "ok",
    ...(entry.responseId ? { responseId: entry.responseId } : {}),
    ...(entry.notes ? { notes: entry.notes } : {}),
  };
  ledger.entries.push(normalized);
  writeLedger(ledgerPath, ledger);
  const summary = summarizeLedger(ledger);
  const alert = evaluateBudgetAlert(ledger, 0);
  return { ledger, entry: normalized, summary, alert };
}
