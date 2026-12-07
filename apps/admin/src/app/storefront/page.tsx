"use client";

import * as React from "react";
import Image from "next/image";
import { PageContainer } from "@/components/layout/page-container";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { Spinner } from "@/components/ui/spinner";
import { adminStorefrontApi } from "@/lib/api/admin-storefront-api";
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import {
  FlashSalesPanel,
  CampaignsPanel,
  HomepageAnalyticsPanel,
} from "@/components/storefront/merchandising-tabs";
import type {
  HeroSlide,
  PromotionalBanner,
  HomepageSectionConfig,
  HomepageSectionType,
  HomepageAdminStateDto,
  AnnouncementBarConfig,
  TrustBenefit,
  StorefrontProductFilter,
} from "@veyora/types";
import {
  Image as ImageIcon,
  Layers,
  Pencil,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  XIcon,
  Zap,
  Megaphone,
  BarChart3,
  RotateCcw,
  Rocket,
  ArrowUp,
  ArrowDown,
} from "lucide-react";

const EMPTY_SLIDE_FORM = {
  title: "",
  subtitle: "",
  description: "",
  desktopImage: "",
  mobileImage: "",
  altText: "",
  scriptTag: "",
  ctaLabel: "Shop Now",
  ctaUrl: "/shop",
  position: 0,
  isActive: true,
};

const EMPTY_BANNER_FORM = {
  title: "",
  subtitle: "",
  description: "",
  desktopImage: "",
  mobileImage: "",
  altText: "",
  ctaLabel: "Shop Sale",
  ctaUrl: "/shop",
  offerText: "",
  badgeText: "Limited Time",
  discount: {
    isActive: false,
    type: "percentage" as "percentage" | "fixed",
    value: 0,
    label: "",
  },
  position: 0,
  isActive: true,
};

function ImageFieldWithAttachment({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = React.useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const { uploadAdminImageToCloudinary } = await import("@/lib/api/admin-media-api");
      const secureUrl = await uploadAdminImageToCloudinary(file, "storefront");
      onChange(secureUrl);
    } catch (err) {
      notifyApiError(err);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>{label}</Label>
        <div>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleFile}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={uploading}
            className="h-7 gap-1 text-xs"
            onClick={() => inputRef.current?.click()}
          >
            <Upload className="h-3 w-3" />
            {uploading ? "Uploading..." : "Upload"}
          </Button>
        </div>
      </div>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {value ? (
        <Attachment className="w-full">
          <AttachmentMedia variant="image">
            <Image
              src={value}
              alt={label}
              width={48}
              height={48}
              unoptimized
              className="h-full w-full object-cover"
            />
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle>{label}</AttachmentTitle>
            <AttachmentDescription className="max-w-55">{value}</AttachmentDescription>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction aria-label={`Clear ${label}`} onClick={() => onChange("")}>
              <XIcon />
            </AttachmentAction>
          </AttachmentActions>
        </Attachment>
      ) : null}
    </div>
  );
}

export default function AdminStorefrontPage() {
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);

  const [slides, setSlides] = React.useState<HeroSlide[]>([]);
  const [banners, setBanners] = React.useState<PromotionalBanner[]>([]);
  const [sections, setSections] = React.useState<HomepageSectionConfig[]>([]);
  const [benefits, setBenefits] = React.useState<TrustBenefit[]>([]);
  const [announcement, setAnnouncement] = React.useState<AnnouncementBarConfig>({
    enabled: false,
    text: "",
    linkLabel: "",
    linkUrl: "",
  });
  const [adminState, setAdminState] = React.useState<HomepageAdminStateDto | null>(null);
  const [newSectionType, setNewSectionType] = React.useState<HomepageSectionType>("deals");

  // Slide Dialog State
  const [slideDialogOpen, setSlideDialogOpen] = React.useState(false);
  const [editingSlideId, setEditingSlideId] = React.useState<string | null>(null);
  const [slideForm, setSlideForm] = React.useState(EMPTY_SLIDE_FORM);

  // Banner Dialog State
  const [bannerDialogOpen, setBannerDialogOpen] = React.useState(false);
  const [editingBannerId, setEditingBannerId] = React.useState<string | null>(null);
  const [bannerForm, setBannerForm] = React.useState(EMPTY_BANNER_FORM);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    try {
      const [slidesRes, bannersRes, homepageState] = await Promise.all([
        adminStorefrontApi.listHeroSlides(),
        adminStorefrontApi.listPromotionalBanners(),
        adminStorefrontApi.getAdminHomepageState(),
      ]);
      setSlides(slidesRes || []);
      setBanners(bannersRes || []);
      setAdminState(homepageState);
      setSections(homepageState?.draftSections || []);
      setBenefits(homepageState?.draftTrustBenefits || []);
      if (homepageState?.draftAnnouncement) {
        setAnnouncement(homepageState.draftAnnouncement);
      }
    } catch (err) {
      notifyApiError(err, "Failed to load storefront configuration.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Hero Slide Handlers
  const openCreateSlide = () => {
    setEditingSlideId(null);
    setSlideForm({ ...EMPTY_SLIDE_FORM, position: slides.length });
    setSlideDialogOpen(true);
  };

  const openEditSlide = (slide: HeroSlide) => {
    setEditingSlideId(slide.id);
    setSlideForm({
      title: slide.title,
      subtitle: slide.subtitle || "",
      description: slide.description || "",
      desktopImage: slide.desktopImage,
      mobileImage: slide.mobileImage || "",
      altText: slide.altText,
      scriptTag: slide.scriptTag || "",
      ctaLabel: slide.ctaLabel || "",
      ctaUrl: slide.ctaUrl || "",
      position: slide.position,
      isActive: slide.isActive,
    });
    setSlideDialogOpen(true);
  };

  const handleSaveSlide = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...slideForm,
        position: Number(slideForm.position) || 0,
        mobileImage: slideForm.mobileImage || undefined,
      };
      if (editingSlideId) {
        await adminStorefrontApi.updateHeroSlide(editingSlideId, payload);
        notifyApiSuccess({ message: "Hero slide updated." });
      } else {
        await adminStorefrontApi.createHeroSlide(payload);
        notifyApiSuccess({ message: "Hero slide created." });
      }
      setSlideDialogOpen(false);
      await loadAll();
    } catch (err) {
      notifyApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSlide = async (id: string) => {
    try {
      await adminStorefrontApi.deleteHeroSlide(id);
      notifyApiSuccess({ message: "Hero slide deleted." });
      await loadAll();
    } catch (err) {
      notifyApiError(err);
    }
  };

  // Promotional Banner Handlers
  const openCreateBanner = () => {
    setEditingBannerId(null);
    setBannerForm({ ...EMPTY_BANNER_FORM, position: banners.length });
    setBannerDialogOpen(true);
  };

  const openEditBanner = (banner: PromotionalBanner) => {
    setEditingBannerId(banner.id);
    setBannerForm({
      title: banner.title,
      subtitle: banner.subtitle || "",
      description: banner.description || "",
      desktopImage: banner.desktopImage,
      mobileImage: banner.mobileImage || "",
      altText: banner.altText,
      ctaLabel: banner.ctaLabel || "",
      ctaUrl: banner.ctaUrl || "",
      offerText: banner.offerText || "",
      badgeText: banner.badgeText || "",
      discount: {
        isActive: banner.discount?.isActive ?? false,
        type: banner.discount?.type ?? "percentage",
        value: banner.discount?.value ?? 0,
        label: banner.discount?.label ?? "",
      },
      position: banner.position,
      isActive: banner.isActive,
    });
    setBannerDialogOpen(true);
  };

  const handleSaveBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...bannerForm,
        position: Number(bannerForm.position) || 0,
        mobileImage: bannerForm.mobileImage || undefined,
      };
      if (editingBannerId) {
        await adminStorefrontApi.updatePromotionalBanner(editingBannerId, payload);
        notifyApiSuccess({ message: "Promotional banner updated." });
      } else {
        await adminStorefrontApi.createPromotionalBanner(payload);
        notifyApiSuccess({ message: "Promotional banner created." });
      }
      setBannerDialogOpen(false);
      await loadAll();
    } catch (err) {
      notifyApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBanner = async (id: string) => {
    try {
      await adminStorefrontApi.deletePromotionalBanner(id);
      notifyApiSuccess({ message: "Promotional banner deleted." });
      await loadAll();
    } catch (err) {
      notifyApiError(err);
    }
  };

  const handleAddBenefit = () => {
    setBenefits((prev) => [
      ...prev,
      {
        id: `benefit-${Date.now()}`,
        title: "New Benefit",
        subtitle: "Describe customer benefit",
        icon: "sparkles",
        position: prev.length,
        isActive: true,
      },
    ]);
  };

  return (
    <PageContainer
      title="Storefront & Banners"
      description="Manage homepage hero slides, promotional banners, section order, and trust benefits."
    >
      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Spinner size="lg" />
        </div>
      ) : (
        <Tabs defaultValue="hero" className="space-y-6">
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="hero" className="gap-1.5">
              <ImageIcon className="h-3.5 w-3.5" />
              Hero Slides ({slides.length})
            </TabsTrigger>
            <TabsTrigger value="banners" className="gap-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              Promotional Banners ({banners.length})
            </TabsTrigger>
            <TabsTrigger value="sections" className="gap-1.5">
              <Layers className="h-3.5 w-3.5" />
              Homepage Builder
            </TabsTrigger>
            <TabsTrigger value="flash-sales" className="gap-1.5">
              <Zap className="h-3.5 w-3.5" />
              Flash Sales
            </TabsTrigger>
            <TabsTrigger value="campaigns" className="gap-1.5">
              <Megaphone className="h-3.5 w-3.5" />
              Campaigns
            </TabsTrigger>
            <TabsTrigger value="analytics" className="gap-1.5">
              <BarChart3 className="h-3.5 w-3.5" />
              Analytics
            </TabsTrigger>
          </TabsList>

          {/* HERO SLIDES TAB */}
          <TabsContent value="hero" className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                Configure active slides displayed in the homepage hero carousel.
              </p>
              <Button onClick={openCreateSlide} size="sm" className="gap-1.5">
                <Plus className="h-4 w-4" />
                Add Hero Slide
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {slides.map((slide) => (
                <Card key={slide.id} className="overflow-hidden">
                  <div className="relative h-44 w-full bg-muted">
                    <Image
                      src={slide.desktopImage}
                      alt={slide.altText}
                      fill
                      unoptimized
                      className="object-cover"
                    />
                    <div className="absolute left-3 top-3 flex items-center gap-2">
                      <Badge variant={slide.isActive ? "default" : "secondary"}>
                        {slide.isActive ? "Active" : "Inactive"}
                      </Badge>
                      <Badge variant="outline" className="bg-background/85">
                        Order #{slide.position}
                      </Badge>
                    </div>
                  </div>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">{slide.title}</CardTitle>
                    {slide.subtitle ? <CardDescription>{slide.subtitle}</CardDescription> : null}
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {slide.description ? (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {slide.description}
                      </p>
                    ) : null}
                    <div className="flex items-center justify-between pt-2">
                      <span className="text-xs text-muted-foreground">
                        CTA: {slide.ctaLabel || "None"} ({slide.ctaUrl || "—"})
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openEditSlide(slide)}
                          className="h-8 gap-1 text-xs"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleDeleteSlide(slide.id)}
                          className="h-8 w-8 text-destructive"
                          aria-label={`Delete ${slide.title}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* PROMOTIONAL BANNERS TAB */}
          <TabsContent value="banners" className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                Manage dynamic promotional offers and seasonal campaign banners.
              </p>
              <Button onClick={openCreateBanner} size="sm" className="gap-1.5">
                <Plus className="h-4 w-4" />
                Add Promotional Banner
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {banners.map((banner) => (
                <Card key={banner.id} className="overflow-hidden">
                  <div className="relative h-40 w-full bg-muted">
                    <Image
                      src={banner.desktopImage}
                      alt={banner.altText}
                      fill
                      unoptimized
                      className="object-cover"
                    />
                    <div className="absolute left-3 top-3 flex items-center gap-2">
                      <Badge variant={banner.isActive ? "default" : "secondary"}>
                        {banner.isActive ? "Active" : "Inactive"}
                      </Badge>
                      {banner.badgeText ? (
                        <Badge variant="outline" className="bg-background/85">
                          {banner.badgeText}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">{banner.offerText || banner.title}</CardTitle>
                    {banner.description ? (
                      <CardDescription>{banner.description}</CardDescription>
                    ) : null}
                  </CardHeader>
                  <CardContent className="flex items-center justify-between pt-2">
                    <span className="text-xs text-muted-foreground">
                      CTA: {banner.ctaLabel || "None"} ({banner.ctaUrl || "—"})
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => openEditBanner(banner)}
                        className="h-8 gap-1 text-xs"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => handleDeleteBanner(banner.id)}
                        className="h-8 w-8 text-destructive"
                        aria-label={`Delete ${banner.title}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

          {/* HOMEPAGE LAYOUT & TRUST BENEFITS TAB */}
          <TabsContent value="sections" className="space-y-6">
            <Card>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <CardTitle>Homepage Section Builder</CardTitle>
                    {adminState ? (
                      <Badge variant="outline">v{adminState.publishedVersion} Live</Badge>
                    ) : null}
                    {adminState?.hasUnpublishedDraft ? (
                      <Badge variant="secondary">Unpublished Draft</Badge>
                    ) : null}
                  </div>
                  <CardDescription>
                    Draft changes are isolated until published. Reorder, toggle, or add sections.
                  </CardDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    disabled={saving}
                    size="sm"
                    className="gap-1.5"
                    onClick={async () => {
                      setSaving(true);
                      try {
                        const updated = await adminStorefrontApi.saveHomepageDraft({
                          sections: sections.map((s, idx) => ({ ...s, position: idx })),
                          trustBenefits: benefits,
                          announcement,
                        });
                        setAdminState(updated);
                        notifyApiSuccess({
                          message: "Draft saved without affecting live storefront.",
                        });
                      } catch (err) {
                        notifyApiError(err);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <Save className="h-4 w-4" />
                    Save Draft
                  </Button>
                  <Button
                    disabled={saving}
                    size="sm"
                    className="gap-1.5"
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await adminStorefrontApi.saveHomepageDraft({
                          sections: sections.map((s, idx) => ({ ...s, position: idx })),
                          trustBenefits: benefits,
                          announcement,
                        });
                        const published = await adminStorefrontApi.publishHomepage();
                        setAdminState(published);
                        notifyApiSuccess({
                          message: `Published homepage v${published.publishedVersion} live.`,
                        });
                      } catch (err) {
                        notifyApiError(err);
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    <Rocket className="h-4 w-4" />
                    {saving ? "Publishing..." : "Publish Live"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Announcement Bar Config */}
                <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      Top Announcement Bar
                    </span>
                    <Switch
                      checked={announcement.enabled}
                      onCheckedChange={(checked) =>
                        setAnnouncement((prev) => ({ ...prev, enabled: checked }))
                      }
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    <Input
                      placeholder="Announcement text (e.g. Festive Sale — Up to 30% Off)"
                      value={announcement.text}
                      onChange={(e) =>
                        setAnnouncement((prev) => ({ ...prev, text: e.target.value }))
                      }
                    />
                    <Input
                      placeholder="Link Label (optional)"
                      value={announcement.linkLabel || ""}
                      onChange={(e) =>
                        setAnnouncement((prev) => ({ ...prev, linkLabel: e.target.value }))
                      }
                    />
                    <Input
                      placeholder="Link URL (e.g. /shop)"
                      value={announcement.linkUrl || ""}
                      onChange={(e) =>
                        setAnnouncement((prev) => ({ ...prev, linkUrl: e.target.value }))
                      }
                    />
                  </div>
                </div>

                {/* Add New Section Bar */}
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border p-3">
                  <Select
                    value={newSectionType}
                    onValueChange={(val) => setNewSectionType(val as HomepageSectionType)}
                  >
                    <SelectTrigger className="w-56 h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="hero">Hero Carousel</SelectItem>
                      <SelectItem value="categories">Shop by Category</SelectItem>
                      <SelectItem value="featured-collections">Featured Collections</SelectItem>
                      <SelectItem value="featured-brands">Featured Brands</SelectItem>
                      <SelectItem value="flash-sale">Flash Sale</SelectItem>
                      <SelectItem value="deals">Deals For You</SelectItem>
                      <SelectItem value="new-arrivals">New Arrivals</SelectItem>
                      <SelectItem value="top-selling">Top Selling</SelectItem>
                      <SelectItem value="recommended-products">Recommended Products</SelectItem>
                      <SelectItem value="recently-viewed">Recently Viewed</SelectItem>
                      <SelectItem value="promotional-banner">Promotional Banner</SelectItem>
                      <SelectItem value="products">Custom Product Carousel</SelectItem>
                      <SelectItem value="trust-benefits">Trust Benefits</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 text-xs"
                    onClick={() => {
                      const titleMap: Record<string, string> = {
                        deals: "Deals For You",
                        "flash-sale": "Flash Sale",
                        "new-arrivals": "New Arrivals",
                        "top-selling": "Top Selling",
                        "recommended-products": "Recommended For You",
                        "recently-viewed": "Recently Viewed",
                        "featured-collections": "Featured Collections",
                        "featured-brands": "Featured Brands",
                      };
                      setSections((prev) => [
                        ...prev,
                        {
                          id: `${newSectionType}-${Date.now().toString(36)}`,
                          type: newSectionType,
                          eyebrow: newSectionType.replace(/-/g, " ").toUpperCase(),
                          title: titleMap[newSectionType] || "Curated Selection",
                          limit: 8,
                          position: prev.length,
                          isActive: true,
                        },
                      ]);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Section
                  </Button>
                </div>

                {sections.map((section, idx) => (
                  <div
                    key={section.id}
                    className="grid grid-cols-1 gap-3 rounded-lg border border-border p-4 md:grid-cols-7 md:items-center"
                  >
                    <div className="flex items-center gap-3">
                      <Switch
                        checked={section.isActive}
                        onCheckedChange={(checked) =>
                          setSections((prev) =>
                            prev.map((s, i) => (i === idx ? { ...s, isActive: checked } : s))
                          )
                        }
                      />
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide">
                          {section.type}
                        </p>
                        <p className="text-[11px] text-muted-foreground">ID: {section.id}</p>
                      </div>
                    </div>

                    <Input
                      placeholder="Eyebrow"
                      value={section.eyebrow || ""}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, eyebrow: e.target.value } : s))
                        )
                      }
                    />
                    <Input
                      placeholder="Section Title"
                      value={section.title || ""}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((s, i) => (i === idx ? { ...s, title: e.target.value } : s))
                        )
                      }
                    />
                    <Input
                      placeholder="View All URL"
                      value={section.viewAllHref || ""}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((s, i) =>
                            i === idx ? { ...s, viewAllHref: e.target.value } : s
                          )
                        )
                      }
                    />
                    {section.type === "products" ? (
                      <Select
                        value={section.productFilter || "featured"}
                        onValueChange={(val) =>
                          setSections((prev) =>
                            prev.map((s, i) =>
                              i === idx
                                ? { ...s, productFilter: val as StorefrontProductFilter }
                                : s
                            )
                          )
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="featured">Featured</SelectItem>
                          <SelectItem value="trending">Trending</SelectItem>
                          <SelectItem value="bestseller">Bestseller</SelectItem>
                          <SelectItem value="new-arrivals">New Arrivals</SelectItem>
                          <SelectItem value="deals">Deals For You</SelectItem>
                          <SelectItem value="top-selling">Top Selling</SelectItem>
                          <SelectItem value="recommended">Recommended</SelectItem>
                          <SelectItem value="sale">Sale</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <div className="text-xs text-muted-foreground">—</div>
                    )}
                    <Input
                      type="number"
                      min={1}
                      max={24}
                      placeholder="Limit"
                      value={section.limit ?? 8}
                      onChange={(e) =>
                        setSections((prev) =>
                          prev.map((s, i) =>
                            i === idx ? { ...s, limit: Number(e.target.value) || 8 } : s
                          )
                        )
                      }
                    />
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={idx === 0}
                        onClick={() =>
                          setSections((prev) => {
                            const copy = [...prev];
                            const tmp = copy[idx - 1]!;
                            copy[idx - 1] = copy[idx]!;
                            copy[idx] = tmp;
                            return copy.map((s, i) => ({ ...s, position: i }));
                          })
                        }
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={idx === sections.length - 1}
                        onClick={() =>
                          setSections((prev) => {
                            const copy = [...prev];
                            const tmp = copy[idx + 1]!;
                            copy[idx + 1] = copy[idx]!;
                            copy[idx] = tmp;
                            return copy.map((s, i) => ({ ...s, position: i }));
                          })
                        }
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive"
                        onClick={() =>
                          setSections((prev) =>
                            prev.filter((_, i) => i !== idx).map((s, i) => ({ ...s, position: i }))
                          )
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Trust Benefits</CardTitle>
                  <CardDescription>
                    Manage brand promise badges rendered alongside promotional banners.
                  </CardDescription>
                </div>
                <Button variant="outline" size="sm" onClick={handleAddBenefit} className="gap-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  Add Benefit
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {benefits.map((benefit, idx) => (
                  <div
                    key={benefit.id}
                    className="grid grid-cols-1 gap-3 rounded-lg border border-border p-3 md:grid-cols-5 md:items-center"
                  >
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={benefit.isActive}
                        onCheckedChange={(checked) =>
                          setBenefits((prev) =>
                            prev.map((b, i) => (i === idx ? { ...b, isActive: checked } : b))
                          )
                        }
                      />
                      <Select
                        value={benefit.icon}
                        onValueChange={(val) =>
                          setBenefits((prev) =>
                            prev.map((b, i) =>
                              i === idx ? { ...b, icon: val as TrustBenefit["icon"] } : b
                            )
                          )
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="gem">Gem</SelectItem>
                          <SelectItem value="sparkles">Sparkles</SelectItem>
                          <SelectItem value="ruler">Ruler</SelectItem>
                          <SelectItem value="truck">Truck</SelectItem>
                          <SelectItem value="rotate-ccw">Returns</SelectItem>
                          <SelectItem value="shield-check">Shield</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <Input
                      value={benefit.title}
                      onChange={(e) =>
                        setBenefits((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, title: e.target.value } : b))
                        )
                      }
                      placeholder="Title"
                    />
                    <Input
                      value={benefit.subtitle}
                      onChange={(e) =>
                        setBenefits((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, subtitle: e.target.value } : b))
                        )
                      }
                      placeholder="Subtitle"
                    />
                    <Input
                      type="number"
                      min={0}
                      value={benefit.position}
                      onChange={(e) =>
                        setBenefits((prev) =>
                          prev.map((b, i) =>
                            i === idx ? { ...b, position: Number(e.target.value) || 0 } : b
                          )
                        )
                      }
                      placeholder="Order"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-destructive"
                      onClick={() => setBenefits((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Version History & Rollback */}
            {adminState?.versions?.length ? (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Version History &amp; Rollback</CardTitle>
                  <CardDescription>
                    Restore any previously published homepage configuration immediately.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {adminState.versions.map((ver) => (
                    <div
                      key={ver.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-semibold">v{ver.version}</span>
                        <span className="mx-2 text-muted-foreground">·</span>
                        <span className="text-muted-foreground">
                          {new Date(ver.publishedAt).toLocaleString()}
                        </span>
                        {ver.publishedBy ? (
                          <span className="ml-2 text-muted-foreground">by {ver.publishedBy}</span>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 text-xs"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          try {
                            const rolled = await adminStorefrontApi.rollbackHomepage(ver.id);
                            setAdminState(rolled);
                            setSections(rolled.draftSections);
                            setBenefits(rolled.draftTrustBenefits);
                            notifyApiSuccess({
                              message: `Rolled back and published as v${rolled.publishedVersion}.`,
                            });
                          } catch (err) {
                            notifyApiError(err);
                          } finally {
                            setSaving(false);
                          }
                        }}
                      >
                        <RotateCcw className="h-3 w-3" />
                        Rollback
                      </Button>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ) : null}
          </TabsContent>

          <TabsContent value="flash-sales">
            <FlashSalesPanel />
          </TabsContent>

          <TabsContent value="campaigns">
            <CampaignsPanel />
          </TabsContent>

          <TabsContent value="analytics">
            <HomepageAnalyticsPanel />
          </TabsContent>
        </Tabs>
      )}

      {/* HERO SLIDE DIALOG */}
      <Dialog open={slideDialogOpen} onOpenChange={setSlideDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingSlideId ? "Edit Hero Slide" : "Create Hero Slide"}</DialogTitle>
            <DialogDescription>
              Configure slide content, responsive images, and call-to-action link.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSlide} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Title *</Label>
                <Input
                  required
                  value={slideForm.title}
                  onChange={(e) => setSlideForm((p) => ({ ...p, title: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Subtitle / Eyebrow</Label>
                <Input
                  value={slideForm.subtitle}
                  onChange={(e) => setSlideForm((p) => ({ ...p, subtitle: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Textarea
                rows={2}
                value={slideForm.description}
                onChange={(e) => setSlideForm((p) => ({ ...p, description: e.target.value }))}
              />
            </div>

            <ImageFieldWithAttachment
              label="Desktop Banner Image *"
              value={slideForm.desktopImage}
              onChange={(val) => setSlideForm((p) => ({ ...p, desktopImage: val }))}
              placeholder="/veyora-kurti-primary.jpg or https://..."
            />
            <ImageFieldWithAttachment
              label="Mobile Banner Image (Optional)"
              value={slideForm.mobileImage}
              onChange={(val) => setSlideForm((p) => ({ ...p, mobileImage: val }))}
              placeholder="/veyora-kurti-primary.jpg or https://..."
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Alt Text *</Label>
                <Input
                  required
                  value={slideForm.altText}
                  onChange={(e) => setSlideForm((p) => ({ ...p, altText: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Script Tag (Optional)</Label>
                <Input
                  value={slideForm.scriptTag}
                  onChange={(e) => setSlideForm((p) => ({ ...p, scriptTag: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>CTA Label</Label>
                <Input
                  value={slideForm.ctaLabel}
                  onChange={(e) => setSlideForm((p) => ({ ...p, ctaLabel: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>CTA URL</Label>
                <Input
                  value={slideForm.ctaUrl}
                  onChange={(e) => setSlideForm((p) => ({ ...p, ctaUrl: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Position</Label>
                <Input
                  type="number"
                  min={0}
                  value={slideForm.position}
                  onChange={(e) =>
                    setSlideForm((p) => ({ ...p, position: Number(e.target.value) || 0 }))
                  }
                />
              </div>
              <div className="flex items-center gap-2 pt-6">
                <Switch
                  checked={slideForm.isActive}
                  onCheckedChange={(checked) => setSlideForm((p) => ({ ...p, isActive: checked }))}
                />
                <Label>Active</Label>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSlideDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Saving..." : "Save Slide"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* PROMOTIONAL BANNER DIALOG */}
      <Dialog open={bannerDialogOpen} onOpenChange={setBannerDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingBannerId ? "Edit Promotional Banner" : "Create Promotional Banner"}
            </DialogTitle>
            <DialogDescription>
              Configure promotional offer text, campaign imagery, and destination link.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveBanner} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Title *</Label>
                <Input
                  required
                  value={bannerForm.title}
                  onChange={(e) => setBannerForm((p) => ({ ...p, title: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Offer Headline</Label>
                <Input
                  value={bannerForm.offerText}
                  onChange={(e) => setBannerForm((p) => ({ ...p, offerText: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Badge Text</Label>
                <Input
                  value={bannerForm.badgeText}
                  onChange={(e) => setBannerForm((p) => ({ ...p, badgeText: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Alt Text *</Label>
                <Input
                  required
                  value={bannerForm.altText}
                  onChange={(e) => setBannerForm((p) => ({ ...p, altText: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Description</Label>
              <Textarea
                rows={2}
                value={bannerForm.description}
                onChange={(e) => setBannerForm((p) => ({ ...p, description: e.target.value }))}
              />
            </div>

            <ImageFieldWithAttachment
              label="Desktop Banner Image *"
              value={bannerForm.desktopImage}
              onChange={(val) => setBannerForm((p) => ({ ...p, desktopImage: val }))}
              placeholder="/veyora-kurti-festive.jpg or https://..."
            />
            <ImageFieldWithAttachment
              label="Mobile Banner Image (Optional)"
              value={bannerForm.mobileImage}
              onChange={(val) => setBannerForm((p) => ({ ...p, mobileImage: val }))}
              placeholder="/veyora-kurti-festive.jpg or https://..."
            />

            <div className="space-y-3 rounded-lg border border-border p-3.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Banner Discount</Label>
                <div className="flex items-center gap-2">
                  <Switch
                    checked={bannerForm.discount.isActive}
                    onCheckedChange={(checked) =>
                      setBannerForm((p) => ({
                        ...p,
                        discount: { ...p.discount, isActive: checked },
                      }))
                    }
                  />
                  <span className="text-xs text-muted-foreground">
                    {bannerForm.discount.isActive ? "Enabled" : "Disabled"}
                  </span>
                </div>
              </div>

              {bannerForm.discount.isActive && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Type</Label>
                    <Select
                      value={bannerForm.discount.type}
                      onValueChange={(val) =>
                        setBannerForm((p) => ({
                          ...p,
                          discount: { ...p.discount, type: val as "percentage" | "fixed" },
                        }))
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="percentage">Percentage (%)</SelectItem>
                        <SelectItem value="fixed">Fixed (₹)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Value</Label>
                    <Input
                      type="number"
                      min={0}
                      max={bannerForm.discount.type === "percentage" ? 95 : undefined}
                      value={bannerForm.discount.value}
                      onChange={(e) =>
                        setBannerForm((p) => ({
                          ...p,
                          discount: {
                            ...p.discount,
                            value: Math.max(0, parseFloat(e.target.value) || 0),
                          },
                        }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Discount Label</Label>
                    <Input
                      placeholder="e.g. Flat 20% Off"
                      value={bannerForm.discount.label}
                      onChange={(e) =>
                        setBannerForm((p) => ({
                          ...p,
                          discount: { ...p.discount, label: e.target.value },
                        }))
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>CTA Label</Label>
                <Input
                  value={bannerForm.ctaLabel}
                  onChange={(e) => setBannerForm((p) => ({ ...p, ctaLabel: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>CTA URL</Label>
                <Input
                  value={bannerForm.ctaUrl}
                  onChange={(e) => setBannerForm((p) => ({ ...p, ctaUrl: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Position</Label>
                <Input
                  type="number"
                  min={0}
                  value={bannerForm.position}
                  onChange={(e) =>
                    setBannerForm((p) => ({ ...p, position: Number(e.target.value) || 0 }))
                  }
                />
              </div>
              <div className="flex items-center gap-2 pt-6">
                <Switch
                  checked={bannerForm.isActive}
                  onCheckedChange={(checked) => setBannerForm((p) => ({ ...p, isActive: checked }))}
                />
                <Label>Active</Label>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBannerDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? "Saving..." : "Save Banner"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
