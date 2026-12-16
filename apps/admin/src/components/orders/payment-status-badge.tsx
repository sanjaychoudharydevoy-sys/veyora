"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import type { PaymentStatus, RefundStatus } from "@veyora/types";

const PAYMENT_STATUS_MAP: Record<PaymentStatus, { label: string; className: string }> = {
  pending: {
    label: "Created / Pending",
    className: "bg-amber-500/10 text-amber-600 border-amber-500/25",
  },
  processing: {
    label: "Pending Verification",
    className: "bg-blue-500/10 text-blue-600 border-blue-500/25",
  },
  successful: {
    label: "Captured",
    className: "bg-emerald-500/10 text-emerald-600 border-emerald-500/25",
  },
  failed: {
    label: "Failed",
    className: "bg-rose-500/10 text-rose-600 border-rose-500/25",
  },
  partially_refunded: {
    label: "Partially Refunded",
    className: "bg-purple-500/10 text-purple-600 border-purple-500/25",
  },
  refunded: {
    label: "Refunded",
    className: "bg-zinc-500/10 text-zinc-600 border-zinc-500/25",
  },
};

const REFUND_STATUS_MAP: Record<RefundStatus, { label: string; className: string }> = {
  intent: {
    label: "Refund Requested",
    className: "bg-amber-500/10 text-amber-600 border-amber-500/25",
  },
  pending: {
    label: "Refund Pending",
    className: "bg-blue-500/10 text-blue-600 border-blue-500/25",
  },
  processed: {
    label: "Refunded",
    className: "bg-emerald-500/10 text-emerald-600 border-emerald-500/25",
  },
  failed: {
    label: "Refund Failed",
    className: "bg-rose-500/10 text-rose-600 border-rose-500/25",
  },
  ambiguous: {
    label: "Reconciliation Required",
    className: "bg-orange-500/10 text-orange-600 border-orange-500/25",
  },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  const cfg = PAYMENT_STATUS_MAP[status] || {
    label: status,
    className: "bg-muted text-muted-foreground border-border",
  };
  return (
    <Badge variant="outline" className={`text-[11px] font-medium ${cfg.className}`}>
      {cfg.label}
    </Badge>
  );
}

export function RefundStatusBadge({ status }: { status: RefundStatus }) {
  const cfg = REFUND_STATUS_MAP[status] || {
    label: status,
    className: "bg-muted text-muted-foreground border-border",
  };
  return (
    <Badge variant="outline" className={`text-[11px] font-medium ${cfg.className}`}>
      {cfg.label}
    </Badge>
  );
}
