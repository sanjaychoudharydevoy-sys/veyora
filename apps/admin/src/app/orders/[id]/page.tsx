"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminProtectedRoute } from "@/components/common/admin-protected-route";
import { AdminLayout } from "@/components/layout/admin-layout";
import { adminOrdersApi } from "@/lib/api/admin-orders-api";
import { adminPaymentApi } from "@/lib/api/admin-payment-api";
import { adminOrderKeys, adminPaymentKeys } from "@/lib/api/query-keys";
import { PaymentStatusBadge, RefundStatusBadge } from "@/components/orders/payment-status-badge";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { ArrowLeft, CreditCard, RefreshCw } from "lucide-react";

export default function AdminOrderDetailPage() {
  const params = useParams<{ id: string }>();
  const orderId = String(params?.id || "");
  const queryClient = useQueryClient();

  const {
    data: order,
    isLoading: isLoadingOrder,
    isError,
  } = useQuery({
    queryKey: adminOrderKeys.detail(orderId),
    queryFn: () => adminOrdersApi.getOrder(orderId),
    enabled: Boolean(orderId),
  });

  const { data: payment, isFetching: isFetchingPayment } = useQuery({
    queryKey: adminPaymentKeys.detail(orderId),
    queryFn: () => adminPaymentApi.getPaymentStatus(orderId),
    enabled: Boolean(orderId),
    retry: false,
  });

  const reconcileMutation = useMutation({
    mutationFn: () => adminPaymentApi.reconcilePayment(orderId),
    onSuccess: (res) => {
      notifyApiSuccess(res);
      queryClient.invalidateQueries({ queryKey: adminOrderKeys.detail(orderId) });
      queryClient.invalidateQueries({ queryKey: adminPaymentKeys.detail(orderId) });
      queryClient.invalidateQueries({ queryKey: adminOrderKeys.all });
    },
    onError: (err) => notifyApiError(err),
  });

  const refundedTotal = (payment?.refunds || [])
    .filter((r) => r.status === "processed")
    .reduce((sum, r) => sum + r.amount, 0);
  const capturedTotal = payment ? (payment.capturedAmount ?? payment.amount) : 0;
  const remainingRefundable = Math.max(0, capturedTotal - refundedTotal);

  return (
    <AdminProtectedRoute>
      <AdminLayout>
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Order & Payment Details</h1>
            <p className="text-xs text-muted-foreground font-mono">Order ID: {orderId}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button asChild variant="outline" size="sm" className="rounded-xl gap-2">
              <Link href="/orders">
                <ArrowLeft className="h-4 w-4" />
                <span>Back to Orders</span>
              </Link>
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => reconcileMutation.mutate()}
              disabled={reconcileMutation.isPending || isFetchingPayment}
              className="rounded-xl gap-2"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${reconcileMutation.isPending ? "animate-spin" : ""}`}
              />
              <span>Reconcile with Razorpay</span>
            </Button>
          </div>

          {isLoadingOrder ? (
            <div className="h-48 rounded-2xl bg-muted/40 animate-pulse" />
          ) : isError || !order ? (
            <div className="rounded-2xl border border-border p-6 text-sm text-muted-foreground">
              Order not found or could not be loaded.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-2xl border border-border bg-card p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">Order Summary</h2>
                  <Badge variant="outline" className="capitalize">
                    {order.status.replace("_", " ")}
                  </Badge>
                </div>
                <Separator />
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Order Number</span>
                    <span className="font-mono font-semibold">{order.orderNumber}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Customer</span>
                    <span>
                      {order.customerName} ({order.customerEmail})
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Total</span>
                    <span className="font-bold tabular-nums">₹{order.total.toFixed(2)}</span>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-border bg-card p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-primary" />
                    <span>Payment & Refund Telemetry</span>
                  </h2>
                  {payment ? <PaymentStatusBadge status={payment.status} /> : null}
                </div>
                <Separator />
                {!payment ? (
                  <p className="text-xs text-muted-foreground">
                    No gateway payment record found yet for this order.
                  </p>
                ) : (
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Provider</span>
                      <span className="uppercase font-medium">{payment.provider}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Razorpay Order ID</span>
                      <span className="font-mono">{payment.gatewayOrderId}</span>
                    </div>
                    {payment.gatewayPaymentId && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Razorpay Payment ID</span>
                        <span className="font-mono">{payment.gatewayPaymentId}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Attempts</span>
                      <span className="tabular-nums">{payment.attemptCount}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Captured / Refunded / Remaining</span>
                      <span className="font-mono tabular-nums">
                        ₹{capturedTotal.toFixed(2)} / ₹{refundedTotal.toFixed(2)} / ₹
                        {remainingRefundable.toFixed(2)}
                      </span>
                    </div>

                    {payment.refunds.length > 0 && (
                      <div className="pt-3 space-y-2">
                        <p className="font-semibold text-[11px] uppercase tracking-wider text-muted-foreground">
                          Refund History
                        </p>
                        {payment.refunds.map((ref) => (
                          <div
                            key={ref.refundId}
                            className="flex items-center justify-between rounded-xl border border-border/60 p-2.5"
                          >
                            <div className="space-y-0.5">
                              <div className="font-mono text-[11px]">{ref.refundId}</div>
                              {ref.gatewayRefundId && (
                                <div className="font-mono text-[10px] text-muted-foreground">
                                  Gateway: {ref.gatewayRefundId}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold tabular-nums">
                                ₹{ref.amount.toFixed(2)}
                              </span>
                              <RefundStatusBadge status={ref.status} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </AdminLayout>
    </AdminProtectedRoute>
  );
}
