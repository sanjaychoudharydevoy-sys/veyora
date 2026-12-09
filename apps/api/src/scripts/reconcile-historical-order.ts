import mongoose from "mongoose";
import { env } from "../config/env";
import {
  HistoricalOrderItemMapping,
  StockAllocationSource,
  inventoryReconciliationService,
} from "../modules/inventory/services/inventory-reconciliation.service";
import { logger } from "@veyora/utils";

const VALID_SOURCES = new Set<StockAllocationSource>(["inventory", "legacy_product", "untracked"]);

function parseMappingArg(raw: string): HistoricalOrderItemMapping[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as HistoricalOrderItemMapping | HistoricalOrderItemMapping[];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of list) {
      if (!entry || !VALID_SOURCES.has(entry.source)) {
        throw new Error(`Invalid mapping source in JSON: ${JSON.stringify(entry)}`);
      }
      if (!entry.itemId && !entry.sku) {
        throw new Error(`Mapping entry must include "itemId" or "sku": ${JSON.stringify(entry)}`);
      }
    }
    return list;
  }

  const eqIdx = trimmed.indexOf("=");
  if (eqIdx > 0) {
    const sku = trimmed.slice(0, eqIdx).trim();
    const source = trimmed.slice(eqIdx + 1).trim() as StockAllocationSource;
    if (!VALID_SOURCES.has(source)) {
      throw new Error(
        `Invalid stockAllocationSource "${source}" for "${sku}". Expected inventory | legacy_product | untracked.`
      );
    }
    return [{ sku, source }];
  }

  throw new Error(
    `Invalid --map value "${raw}". Use JSON (e.g. '{"sku":"SKU-1","source":"inventory"}') or SKU=source.`
  );
}

function parseCliArgs(argv: string[]) {
  let order = "";
  let actor = "";
  let reason = "";
  let apply = false;
  const mappings: HistoricalOrderItemMapping[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
    } else if (arg === "--dry-run") {
      apply = false;
    } else if (arg === "--order" && argv[i + 1]) {
      order = argv[++i]!;
    } else if (arg === "--actor" && argv[i + 1]) {
      actor = argv[++i]!;
    } else if (arg === "--reason" && argv[i + 1]) {
      reason = argv[++i]!;
    } else if (arg === "--map" && argv[i + 1]) {
      mappings.push(...parseMappingArg(argv[++i]!));
    }
  }

  if (!order || !actor || !reason || mappings.length === 0) {
    throw new Error(
      'Usage: tsx src/scripts/reconcile-historical-order.ts --order <id|orderNumber> --actor <admin> --reason <text> --map \'{"sku":"SKU-1","source":"inventory"}\' [--dry-run | --apply]'
    );
  }

  return { order, actor, reason, dryRun: !apply, mappings };
}

/**
 * Operational maintenance CLI for explicit, auditable reconciliation of historical orders
 * with missing stockAllocationSource values.
 *
 * Usage:
 *   npm run inventory:reconcile-order --workspace=@veyora/api -- --order ORD-123 --actor admin@veyora.local --reason "Verified backfill" --map '{"sku":"SKU-1","source":"legacy_product"}' --dry-run
 *   npm run inventory:reconcile-order --workspace=@veyora/api -- --order ORD-123 --actor admin@veyora.local --reason "Verified backfill" --map '{"sku":"SKU-1","source":"legacy_product"}' --apply
 */
async function main() {
  const { order, actor, reason, dryRun, mappings } = parseCliArgs(process.argv.slice(2));

  if (!env.MONGODB_URI) {
    throw new Error("MONGODB_URI is required to run historical order reconciliation.");
  }

  await mongoose.connect(env.MONGODB_URI);
  try {
    const report = await inventoryReconciliationService.reconcileHistoricalOrderStockAllocation(
      order,
      {
        dryRun,
        actor,
        reason,
        mappings,
      }
    );
    console.log(JSON.stringify(report, null, 2));

    if (report.rejectedItems > 0) {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  const isTxUnavailable =
    err &&
    typeof err === "object" &&
    "code" in err &&
    (err as { code?: string }).code === "INVENTORY_TRANSACTION_UNAVAILABLE";
  if (isTxUnavailable) {
    console.error(
      "ERROR: --apply requires a MongoDB replica-set connection with active transaction support. Use --dry-run on non-transactional instances."
    );
  }
  logger.error(
    "HISTORICAL_ORDER_RECONCILIATION_FAILED",
    "Historical order reconciliation CLI failed.",
    { err }
  );
  process.exit(1);
});
