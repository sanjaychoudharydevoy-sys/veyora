"use client";

import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Mail, RefreshCw, RotateCcw, CheckCircle2, XCircle, Clock, Loader } from "lucide-react";
import { adminEmailApi } from "@/lib/api/admin-email-api";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { EmailDeliveryDto, EmailDeliveryStatus } from "@veyora/types";

const STATUS_BADGE: Record<EmailDeliveryStatus, { label: string; className: string }> = {
  queued: {
    label: "Queued",
    className: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20",
  },
  processing: {
    label: "Processing",
    className: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20",
  },
  sent: {
    label: "Sent",
    className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
  },
  failed: {
    label: "Failed",
    className: "bg-destructive/10 text-destructive border-destructive/20",
  },
};

const NON_RETRYABLE_TEMPLATES = new Set(["otp", "password-reset"]);

export default function EmailDeliveriesPage() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = React.useState<EmailDeliveryStatus | "all">("all");
  const [page, setPage] = React.useState(1);
  const [retryingId, setRetryingId] = React.useState<string | null>(null);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin", "email-deliveries", statusFilter, page],
    queryFn: () => adminEmailApi.listDeliveries({ page, limit: 20, status: statusFilter }),
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => {
      setRetryingId(id);
      return adminEmailApi.retryDelivery(id);
    },
    onSuccess: (updated) => {
      notifyApiSuccess(updated);
      queryClient.invalidateQueries({ queryKey: ["admin", "email-deliveries"] });
    },
    onError: (error) => {
      notifyApiError(error);
    },
    onSettled: () => {
      setRetryingId(null);
    },
  });

  const deliveries: EmailDeliveryDto[] = data?.data || [];
  const meta = data?.meta;
  const totalPages = meta?.totalPages ?? 1;

  return (
    <div className="space-y-6 p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Mail className="h-6 w-6 text-primary" />
            Email Deliveries
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Monitor transactional email delivery status, SMTP errors, and retry failed non-OTP
            emails.
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium hover:bg-accent transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(["all", "sent", "queued", "processing", "failed"] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => {
              setStatusFilter(status);
              setPage(1);
            }}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors border ${
              statusFilter === status
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border hover:bg-accent hover:text-foreground"
            }`}
          >
            {status}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {isLoading ? (
          <div className="flex items-center justify-center py-16 text-sm text-muted-foreground gap-2">
            <Loader className="h-4 w-4 animate-spin" />
            Loading email delivery logs...
          </div>
        ) : deliveries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-4">
            <Mail className="h-10 w-10 text-muted-foreground/40 mb-3" />
            <p className="text-sm font-medium">No email deliveries found</p>
            <p className="text-xs text-muted-foreground mt-1">
              Transactional emails queued by auth, orders, payments, and shipping will appear here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/40 text-muted-foreground uppercase">
                <tr>
                  <th className="px-4 py-3 font-medium">Recipient</th>
                  <th className="px-4 py-3 font-medium">Template</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Attempts</th>
                  <th className="px-4 py-3 font-medium">Last Error</th>
                  <th className="px-4 py-3 font-medium">Updated</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {deliveries.map((item) => {
                  const badge = STATUS_BADGE[item.status] || STATUS_BADGE.queued;
                  const canRetry =
                    item.status !== "sent" && !NON_RETRYABLE_TEMPLATES.has(item.templateId);

                  return (
                    <tr key={item.id} className="hover:bg-muted/20 transition-colors">
                      <td className="px-4 py-3 font-mono">{item.recipient}</td>
                      <td className="px-4 py-3 font-medium">{item.templateId}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                        >
                          {item.status === "sent" && <CheckCircle2 className="h-3 w-3" />}
                          {item.status === "failed" && <XCircle className="h-3 w-3" />}
                          {(item.status === "queued" || item.status === "processing") && (
                            <Clock className="h-3 w-3" />
                          )}
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">{item.attempts}</td>
                      <td className="px-4 py-3 text-muted-foreground font-mono">
                        {item.lastErrorCode || "—"}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {item.sentAt
                          ? new Date(item.sentAt).toLocaleString()
                          : new Date(item.updatedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canRetry ? (
                          <button
                            type="button"
                            onClick={() => retryMutation.mutate(item.id)}
                            disabled={retryMutation.isPending && retryingId === item.id}
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-accent transition-colors disabled:opacity-50"
                          >
                            <RotateCcw
                              className={`h-3 w-3 ${
                                retryMutation.isPending && retryingId === item.id
                                  ? "animate-spin"
                                  : ""
                              }`}
                            />
                            {retryMutation.isPending && retryingId === item.id
                              ? "Retrying..."
                              : "Retry"}
                          </button>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-md border border-border px-3 py-1.5 hover:bg-accent disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-md border border-border px-3 py-1.5 hover:bg-accent disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
