"use client";

import * as React from "react";
import { PageContainer } from "@/components/layout/page-container";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { SERVICES } from "@veyora/config";
import { adminSystemApi } from "@/lib/api/admin-system-api";
import { RefreshCw, LoaderCircle } from "lucide-react";

export default function AdminSettingsPage() {
  const [storeName, setStoreName] = React.useState("Veyora Fashion Atelier");
  const [currency, setCurrency] = React.useState("INR");
  const [freeShippingThreshold, setFreeShippingThreshold] = React.useState("150");
  const [standardShippingFee, setStandardShippingFee] = React.useState("15");
  const [expressShippingFee, setExpressShippingFee] = React.useState("25");
  const [taxRate, setTaxRate] = React.useState("0.08");
  const [taxInclusive, setTaxInclusive] = React.useState(false);
  const [enableExpress, setEnableExpress] = React.useState(true);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);

  const loadSettings = React.useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminSystemApi.getSettings();
      if (data) {
        setStoreName(data.storeName || "Veyora Fashion Atelier");
        setCurrency(data.currency || "INR");
        setFreeShippingThreshold(String(data.freeShippingThreshold ?? 150));
        setStandardShippingFee(String(data.standardShippingFee ?? 15));
        setExpressShippingFee(String(data.expressShippingFee ?? 25));
        setTaxRate(String(data.taxRate ?? 0.08));
        setTaxInclusive(Boolean(data.taxInclusive));
        setEnableExpress(Boolean(data.enableExpress));
      }
    } catch (err: unknown) {
      notifyApiError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const result = await adminSystemApi.updateSettings({
        storeName: storeName.trim(),
        currency: currency.trim(),
        freeShippingThreshold: Number(freeShippingThreshold) || 0,
        standardShippingFee: Number(standardShippingFee) || 0,
        expressShippingFee: Number(expressShippingFee) || 0,
        taxRate: Number(taxRate) || 0,
        taxInclusive,
        enableExpress,
      });
      notifyApiSuccess(result);
    } catch (err: unknown) {
      notifyApiError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageContainer
      title="Store Settings & Configuration"
      description={`Global operational parameters for ${SERVICES.NAME} Fashion Commerce.`}
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={loadSettings}
          disabled={loading}
          className="gap-1.5 rounded-xl text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      }
    >
      <form onSubmit={handleSave} className="max-w-2xl space-y-6">
        <Card className="rounded-2xl border-border/80">
          <CardHeader>
            <CardTitle className="text-base font-bold">Store Identity & Currencies</CardTitle>
            <CardDescription className="text-xs">
              General display parameters for customer storefronts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold">Store Brand Name</label>
              <Input
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className="rounded-xl text-xs"
                disabled={loading}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold">Default Settlement Currency</label>
              <Input
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="rounded-xl text-xs"
                disabled={loading}
              />
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-border/80">
          <CardHeader>
            <CardTitle className="text-base font-bold">Shipping & Tax Rules</CardTitle>
            <CardDescription className="text-xs">
              Authoritative shipping fees, thresholds, and tax configuration.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Free Shipping Threshold (₹)</label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={freeShippingThreshold}
                  onChange={(e) => setFreeShippingThreshold(e.target.value)}
                  className="rounded-xl text-xs"
                  disabled={loading}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Standard Shipping Fee (₹)</label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={standardShippingFee}
                  onChange={(e) => setStandardShippingFee(e.target.value)}
                  className="rounded-xl text-xs"
                  disabled={loading}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Express Shipping Fee (₹)</label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={expressShippingFee}
                  onChange={(e) => setExpressShippingFee(e.target.value)}
                  className="rounded-xl text-xs"
                  disabled={loading}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-border/60">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold">Tax Rate (decimal, e.g. 0.18 = 18%)</label>
                <Input
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  className="rounded-xl text-xs"
                  disabled={loading}
                />
              </div>
              <div className="flex items-center justify-between pt-4">
                <div className="space-y-0.5">
                  <label className="text-xs font-semibold">Tax-Inclusive Pricing</label>
                  <p className="text-[11px] text-muted-foreground">
                    Product prices already include tax.
                  </p>
                </div>
                <Switch
                  checked={taxInclusive}
                  onCheckedChange={setTaxInclusive}
                  disabled={loading}
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border/60">
              <div className="space-y-0.5">
                <label className="text-xs font-semibold">Enable Express Shipping</label>
                <p className="text-[11px] text-muted-foreground">
                  Offer express shipping option during checkout.
                </p>
              </div>
              <Switch
                checked={enableExpress}
                onCheckedChange={setEnableExpress}
                disabled={loading}
              />
            </div>
          </CardContent>
        </Card>

        <Button
          type="submit"
          disabled={saving || loading}
          className="rounded-xl px-6 text-xs font-bold h-10"
        >
          {saving ? (
            <span className="flex items-center gap-2">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              Saving to MongoDB...
            </span>
          ) : (
            "Save Settings"
          )}
        </Button>
      </form>
    </PageContainer>
  );
}
