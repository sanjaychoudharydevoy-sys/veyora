import mongoose from "mongoose";
import { env } from "../config/env";
import { inventoryReconciliationService } from "../modules/inventory/services/inventory-reconciliation.service";
import { logger } from "@veyora/utils";

/**
 * Operational maintenance CLI for safely backfilling legacy Product/variant stock
 * into canonical Inventory records.
 *
 * Usage:
 *   npm run inventory:backfill --workspace=@veyora/api              # dry-run (default)
 *   npm run inventory:backfill --workspace=@veyora/api -- --apply   # persist missing Inventory records
 */
async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const dryRun = !apply;

  if (!env.MONGODB_URI) {
    throw new Error("MONGODB_URI is required to run inventory backfill.");
  }

  await mongoose.connect(env.MONGODB_URI);
  try {
    const report = await inventoryReconciliationService.backfillLegacyInventory({ dryRun });
    console.log(JSON.stringify(report, null, 2));

    if (report.duplicateSkus.length > 0 || report.mappingErrors.length > 0) {
      logger.warn(
        "INVENTORY_BACKFILL_WARNINGS",
        "Legacy inventory backfill detected duplicate SKUs or mapping errors.",
        {
          dryRun,
          duplicateSkus: report.duplicateSkus,
          mappingErrorsCount: report.mappingErrors.length,
        }
      );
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
  logger.error("INVENTORY_BACKFILL_FAILED", "Legacy inventory backfill CLI failed.", { err });
  process.exit(1);
});
