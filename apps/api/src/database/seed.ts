import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { UserPermission } from "@veyora/types";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { User } from "../modules/auth/models/user.model";
import { Brand } from "../modules/catalog/models/brand.model";
import { Category } from "../modules/catalog/models/category.model";
import { Collection } from "../modules/catalog/models/collection.model";
import { Product } from "../modules/catalog/models/product.model";
import { Inventory } from "../modules/inventory/models/inventory.model";
import { StockMovement } from "../modules/inventory/models/stock-movement.model";
import { Review } from "../modules/review/models/review.model";
import { reviewService } from "../modules/review/services/review.service";
import { HeroSlide } from "../modules/storefront/models/hero-slide.model";
import { PromotionalBanner } from "../modules/storefront/models/promotional-banner.model";
import { HomepageConfig } from "../modules/storefront/models/homepage-config.model";

const ADMIN_PERMISSIONS: UserPermission[] = [
  "read:users",
  "write:users",
  "read:system",
  "manage:system",
  "manage:catalog",
  "manage:orders",
];

export async function runDatabaseSeed(): Promise<void> {
  logger.info(
    { uri: env.MONGODB_URI },
    "Connecting to MongoDB for Veyora Fashion database seeding..."
  );
  await mongoose.connect(env.MONGODB_URI);

  try {
    logger.info("Initializing Veyora Fashion E-Commerce database seed...");

    // 1. Seed or Verify Admin User
    const defaultPasswordHash = await bcrypt.hash("Admin@123456", 12);
    const existingAdmin = await User.findOne({ email: "sjat11463@gmail.com" });
    if (!existingAdmin) {
      await User.create({
        email: "sjat11463@gmail.com",
        passwordHash: defaultPasswordHash,
        firstName: "Sanjay",
        lastName: "Admin",
        role: "admin",
        permissions: ADMIN_PERMISSIONS,
        isEmailVerified: true,
        isActive: true,
      });
      logger.info("Created admin user: sjat11463@gmail.com");
    } else {
      existingAdmin.role = "admin";
      existingAdmin.permissions = ADMIN_PERMISSIONS;
      existingAdmin.isEmailVerified = true;
      existingAdmin.isActive = true;
      await existingAdmin.save();
      logger.info("Verified active admin user: sjat11463@gmail.com");
    }

    // 1b. Seed or Verify Default Verified Customer
    const customerPasswordHash = await bcrypt.hash("Customer@123456", 12);
    const existingCustomer = await User.findOne({ email: "customer@veyora.local" });
    if (!existingCustomer) {
      await User.create({
        email: "customer@veyora.local",
        passwordHash: customerPasswordHash,
        firstName: "Priya",
        lastName: "Sharma",
        role: "customer",
        permissions: [],
        isEmailVerified: true,
        isActive: true,
      });
      logger.info("Created test customer: customer@veyora.local (password: Customer@123456)");
    } else {
      existingCustomer.isEmailVerified = true;
      existingCustomer.isActive = true;
      await existingCustomer.save();
      logger.info("Verified active customer: customer@veyora.local");
    }

    const adminUser = (await User.findOne({ email: "sjat11463@gmail.com" }))!;

    // 2. Seed Fashion Brands
    const brandData = [
      {
        name: "Veyora Atelier",
        slug: "veyora-atelier",
        description:
          "Bespoke contemporary tailoring, handcrafted festive silhouettes, and luxury Indian couture.",
        logo: "/images/Elegant Maroon Ethnic Fashion Portrait.png",
        website: "https://veyora.com",
        status: "active" as const,
      },
      {
        name: "Studio Jaipur",
        slug: "studio-jaipur",
        description:
          "Artisanal floral prints, pure mulmul cotton, and heritage Rajasthani craftsmanship.",
        logo: "/images/01-pink-floral-front-view.png",
        website: "https://studiojaipur.design",
        status: "active" as const,
      },
      {
        name: "Élan Heritage",
        slug: "elan-heritage",
        description:
          "Regal silk brocades, hand-woven zari work, and timeless bridal heirloom lehengas.",
        logo: "/images/Embroidered Burgundy Lehenga Set-8.png",
        website: "https://elanheritage.in",
        status: "active" as const,
      },
      {
        name: "Kora Minimal",
        slug: "kora-minimal",
        description:
          "Ivory resham embroidery, breathable daily kurtas, and serene architectural cuts.",
        logo: "/images/Ivory embroidered kurta set-6.png",
        website: "https://koraminimal.com",
        status: "active" as const,
      },
    ];

    const brands = new Map<string, mongoose.Types.ObjectId>();
    for (const b of brandData) {
      const brand = await Brand.findOneAndUpdate(
        { slug: b.slug },
        { $set: b },
        { upsert: true, new: true }
      );
      brands.set(b.slug, brand._id);
    }
    logger.info({ count: brands.size }, "Seeded fashion brands");

    // 3. Seed 10 Distinct Fashion Categories (using local /images/* assets)
    const categoryData = [
      {
        name: "Kurtis & Kurti Sets",
        slug: "kurtis",
        description:
          "Handcrafted straight kurtis, floral mulmul sets, and tailored everyday ethnic tunics.",
        image: "/images/01-pink-floral-front-view.png",
        order: 1,
        status: "active" as const,
      },
      {
        name: "Anarkali Suits & Gowns",
        slug: "anarkali-suits",
        description:
          "Floor-length embroidered Anarkali gowns and zari-bordered festive flared suits.",
        image: "/images/Dusty Rose Embroidered Anarkali Set-1.png",
        order: 2,
        status: "active" as const,
      },
      {
        name: "Bridal & Festive Lehengas",
        slug: "lehengas",
        description:
          "Intricately hand-embroidered wedding lehengas, mirror-work skirts, and celebratory cholis.",
        image: "/images/Embroidered Burgundy Lehenga Set-8.png",
        order: 3,
        status: "active" as const,
      },
      {
        name: "Straight Kurtis",
        slug: "straight-kurtis",
        description:
          "Clean-lined straight kurtis in jewel tones and breathable cottons for work and evenings.",
        image: "/images/Elegant Maroon Straight Kurti-4.png",
        order: 4,
        status: "active" as const,
      },
      {
        name: "Embroidered Kurta Sets",
        slug: "kurta-sets",
        description:
          "Coordinated three-piece kurta, trouser, and organza dupatta sets with artisanal resham work.",
        image: "/images/Ivory embroidered kurta set-6.png",
        order: 5,
        status: "active" as const,
      },
      {
        name: "Heritage Courtyard Edit",
        slug: "heritage-wear",
        description:
          "Royal courtyard-inspired silhouettes crafted in rich emerald, plum, and maroon palettes.",
        image: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
        order: 6,
        status: "active" as const,
      },
      {
        name: "Floral Daily Wear",
        slug: "floral-wear",
        description:
          "Sunlit mustard, blush, and powder-blue botanical prints tailored in soft breathable cotton.",
        image: "/images/Mustard Floral Kurti Catalogue-1.png",
        order: 7,
        status: "active" as const,
      },
      {
        name: "Pastel & Lavender Edit",
        slug: "pastel-edit",
        description:
          "Soft lavender and dusty rose ensembles designed for daytime weddings and sangeet evenings.",
        image: "/images/Lavender Embroidered Lehenga Set-5.png",
        order: 8,
        status: "active" as const,
      },
      {
        name: "Royal Navy Collection",
        slug: "royal-navy",
        description: "Midnight navy zardozi kurta sets and palace-inspired festive eveningwear.",
        image: "/images/Navy Embroidered Kurta Set-7.png",
        order: 9,
        status: "active" as const,
      },
      {
        name: "Ivory & Minimal Couture",
        slug: "ivory-couture",
        description:
          "Understated ivory tonal embroidery and refined monochrome silhouettes for intimate celebrations.",
        image: "/images/Elegant Ivory Embroidery Portrait-4.png",
        order: 10,
        status: "active" as const,
      },
    ];

    await Category.deleteMany({});
    const categories = new Map<string, mongoose.Types.ObjectId>();
    for (const c of categoryData) {
      const category = await Category.findOneAndUpdate(
        { slug: c.slug },
        { $set: c },
        { upsert: true, new: true }
      );
      categories.set(c.slug, category._id);
    }
    logger.info({ count: categories.size }, "Seeded 10 fashion categories");

    // 4. Seed 12 Distinct Products with Multi-Angle Images, Variants, SEO & Stock
    const productsToSeed = [
      {
        title: "Jaipur Pink Floral Chanderi Kurti Set",
        slug: "jaipur-pink-floral-chanderi-kurti-set",
        description:
          "Handcrafted in Jaipur from breathable Chanderi cotton-silk featuring delicate rose-pink botanical motifs, a finely embroidered yoke, and a relaxed A-line drape. Includes matching straight trousers and a sheer scalloped dupatta.",
        price: 2499,
        compareAtPrice: 3199,
        costPrice: 1100,
        sku: "VYR-KRT-001",
        stock: 60,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("kurtis")!,
        brandId: brands.get("studio-jaipur")!,
        discount: {
          type: "percentage" as const,
          value: 22,
          label: "22% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/01-pink-floral-front-view.png",
            alt: "Jaipur Pink Floral Chanderi Kurti Set front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/04-pink-floral-side-detail.png",
            alt: "Jaipur Pink Floral Chanderi Kurti Set side silhouette detail",
            isPrimary: false,
            order: 1,
          },
          {
            url: "/images/05-pink-floral-neckline-detail.png",
            alt: "Jaipur Pink Floral Chanderi Kurti Set embroidered neckline closeup",
            isPrimary: false,
            order: 2,
          },
          {
            url: "/images/06-pink-floral-back-view.png",
            alt: "Jaipur Pink Floral Chanderi Kurti Set back drape view",
            isPrimary: false,
            order: 3,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Rose Pink",
            sku: "VYR-KRT-001-S-PNK",
            price: 2499,
            stock: 20,
            image: "/images/01-pink-floral-front-view.png",
          },
          {
            size: "M",
            color: "Powder Blue",
            sku: "VYR-KRT-001-M-BLU",
            price: 2499,
            stock: 20,
            image: "/images/02-blue-floral-front-view.png",
          },
          {
            size: "L",
            color: "Sage Green",
            sku: "VYR-KRT-001-L-GRN",
            price: 2499,
            stock: 20,
            image: "/images/03-green-floral-front-view.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Chanderi Cotton-Silk" },
          { name: "Fit", value: "Relaxed A-line straight cut" },
          { name: "Craft", value: "Hand-block Floral Print & Neckline Zari" },
          { name: "Care", value: "Gentle cold hand wash or dry clean" },
        ],
        tags: ["kurti", "festive", "featured", "trending", "new-arrivals", "bestseller"],
        seo: {
          metaTitle: "Jaipur Pink Floral Chanderi Kurti Set | Veyora",
          metaDescription:
            "Shop the Jaipur Pink Floral Chanderi Kurti Set with embroidered neckline and matching dupatta. Breathable artisanal Indian wear.",
          keywords: ["pink floral kurti", "chanderi kurti set", "jaipur ethnic wear"],
        },
      },
      {
        title: "Dusty Rose Zari Embroidered Anarkali Set",
        slug: "dusty-rose-zari-embroidered-anarkali-set",
        description:
          "A sweeping kalidar Anarkali tailored in dusty rose georgette with tonal resham and antique gold zari embroidery across the bodice and hemline. Paired with churidar trousers and an embroidered organza dupatta.",
        price: 4899,
        compareAtPrice: 5999,
        costPrice: 2200,
        sku: "VYR-ANR-002",
        stock: 42,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("anarkali-suits")!,
        brandId: brands.get("veyora-atelier")!,
        discount: {
          type: "percentage" as const,
          value: 18,
          label: "18% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/Dusty Rose Embroidered Anarkali Set-1.png",
            alt: "Dusty Rose Zari Embroidered Anarkali Set full length",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Elegant Rose Anarkali Portrait-1.png",
            alt: "Dusty Rose Zari Embroidered Anarkali Set portrait detail",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Dusty Rose",
            sku: "VYR-ANR-002-S-ROS",
            price: 4899,
            stock: 14,
            image: "/images/Dusty Rose Embroidered Anarkali Set-1.png",
          },
          {
            size: "M",
            color: "Dusty Rose",
            sku: "VYR-ANR-002-M-ROS",
            price: 4899,
            stock: 14,
            image: "/images/Elegant Rose Anarkali Portrait-1.png",
          },
          {
            size: "L",
            color: "Dusty Rose",
            sku: "VYR-ANR-002-L-ROS",
            price: 4899,
            stock: 14,
            image: "/images/Dusty Rose Embroidered Anarkali Set-1.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Viscose Georgette & Organza" },
          { name: "Fit", value: "Flared 16-kali Anarkali silhouette" },
          { name: "Craft", value: "Antique Zari & Resham Hand Embroidery" },
          { name: "Care", value: "Dry clean only" },
        ],
        tags: ["anarkali", "festive", "featured", "trending", "bestseller"],
        seo: {
          metaTitle: "Dusty Rose Zari Embroidered Anarkali Set | Veyora Atelier",
          metaDescription:
            "Regal dusty rose Anarkali suit with intricate antique zari embroidery and organza dupatta for weddings and festive occasions.",
          keywords: ["dusty rose anarkali", "zari embroidered suit", "wedding guest outfit"],
        },
      },
      {
        title: "Embroidered Burgundy Bridal Lehenga Set",
        slug: "embroidered-burgundy-bridal-lehenga-set",
        description:
          "Heirloom-grade bridal lehenga crafted in deep burgundy raw silk, densely embellished with gold dori, sequin, and zardozi florals. Complete with a sculpted sweetheart choli and bordered net dupatta.",
        price: 8999,
        compareAtPrice: 11499,
        costPrice: 4300,
        sku: "VYR-LHG-003",
        stock: 24,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("lehengas")!,
        brandId: brands.get("elan-heritage")!,
        discount: {
          type: "percentage" as const,
          value: 20,
          label: "20% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/Embroidered Burgundy Lehenga Set-8.png",
            alt: "Embroidered Burgundy Bridal Lehenga Set front showcase",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Elegant Maroon Ethnic Fashion Portrait.png",
            alt: "Embroidered Burgundy Bridal Lehenga Set editorial portrait",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Burgundy",
            sku: "VYR-LHG-003-S-BRG",
            price: 8999,
            stock: 8,
            image: "/images/Embroidered Burgundy Lehenga Set-8.png",
          },
          {
            size: "M",
            color: "Burgundy",
            sku: "VYR-LHG-003-M-BRG",
            price: 8999,
            stock: 8,
            image: "/images/Embroidered Burgundy Lehenga Set-8.png",
          },
          {
            size: "L",
            color: "Deep Maroon",
            sku: "VYR-LHG-003-L-MRN",
            price: 8999,
            stock: 8,
            image: "/images/Elegant Maroon Ethnic Fashion Portrait.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Raw Silk & Soft Net Dupatta" },
          { name: "Fit", value: "Structured waist with voluminous ghera" },
          { name: "Craft", value: "Zardozi, Dori & Sequin Bridal Handwork" },
          { name: "Care", value: "Specialist dry clean only" },
        ],
        tags: ["lehenga", "bridal", "festive", "featured", "bestseller", "trending"],
        seo: {
          metaTitle: "Embroidered Burgundy Bridal Lehenga Set | Élan Heritage",
          metaDescription:
            "Opulent burgundy raw silk bridal lehenga with intricate gold zardozi embroidery and bordered dupatta.",
          keywords: ["burgundy lehenga", "bridal lehenga choli", "zardozi wedding lehenga"],
        },
      },
      {
        title: "Maroon Heritage Straight Kurti",
        slug: "maroon-heritage-straight-kurti",
        description:
          "Tailored straight-cut kurti in rich maroon silk-blend adorned with delicate vertical zari embroidery along the placket and cuffs. Effortlessly transitions from daytime festivities to evening gatherings.",
        price: 1899,
        compareAtPrice: 2399,
        costPrice: 850,
        sku: "VYR-STR-004",
        stock: 54,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("straight-kurtis")!,
        brandId: brands.get("veyora-atelier")!,
        images: [
          {
            url: "/images/Elegant Maroon Straight Kurti-4.png",
            alt: "Maroon Heritage Straight Kurti full look",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Maroon Embroidered Kurti in an Elegant Courtyard.png",
            alt: "Maroon Heritage Straight Kurti courtyard editorial",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Maroon",
            sku: "VYR-STR-004-S-MRN",
            price: 1899,
            stock: 18,
            image: "/images/Elegant Maroon Straight Kurti-4.png",
          },
          {
            size: "M",
            color: "Maroon",
            sku: "VYR-STR-004-M-MRN",
            price: 1899,
            stock: 18,
            image: "/images/Maroon Embroidered Kurti in an Elegant Courtyard.png",
          },
          {
            size: "XL",
            color: "Maroon",
            sku: "VYR-STR-004-XL-MRN",
            price: 1899,
            stock: 18,
            image: "/images/Elegant Maroon Straight Kurti-4.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Silk-Cotton Blend with Soft Mul Lining" },
          { name: "Fit", value: "Classic straight silhouette with side slits" },
          { name: "Care", value: "Cold hand wash separately" },
        ],
        tags: ["kurti", "straight-kurti", "new-arrivals", "trending"],
        seo: {
          metaTitle: "Maroon Heritage Straight Kurti | Veyora",
          metaDescription:
            "Rich maroon straight kurti with refined placket embroidery for effortless festive and evening styling.",
          keywords: ["maroon straight kurti", "embroidered kurti", "ethnic workwear"],
        },
      },
      {
        title: "Emerald Green Embroidered Anarkali Gown",
        slug: "emerald-green-embroidered-anarkali-gown",
        description:
          "Jewel-toned emerald green floor-length Anarkali gown illuminated with fine antique gold embroidery across the bodice and sleeves. Styled for heritage palace receptions and sangeet nights.",
        price: 5499,
        compareAtPrice: 6799,
        costPrice: 2500,
        sku: "VYR-ANR-005",
        stock: 30,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("heritage-wear")!,
        brandId: brands.get("elan-heritage")!,
        discount: {
          type: "percentage" as const,
          value: 19,
          label: "19% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/Emerald Green Embroidered Anarkali Gown-3.png",
            alt: "Emerald Green Embroidered Anarkali Gown front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
            alt: "Emerald Green Embroidered Anarkali Gown heritage courtyard view",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Emerald Green",
            sku: "VYR-ANR-005-S-EMR",
            price: 5499,
            stock: 10,
            image: "/images/Emerald Green Embroidered Anarkali Gown-3.png",
          },
          {
            size: "M",
            color: "Emerald Green",
            sku: "VYR-ANR-005-M-EMR",
            price: 5499,
            stock: 10,
            image: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
          },
          {
            size: "L",
            color: "Emerald Green",
            sku: "VYR-ANR-005-L-EMR",
            price: 5499,
            stock: 10,
            image: "/images/Emerald Green Embroidered Anarkali Gown-3.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Silk Georgette with Shantoon Lining" },
          { name: "Fit", value: "Floor-length flared Anarkali" },
          { name: "Craft", value: "Gold Kasab & Zari Bodice Detailing" },
          { name: "Care", value: "Dry clean only" },
        ],
        tags: ["anarkali", "festive", "featured", "bestseller", "new-arrivals"],
        seo: {
          metaTitle: "Emerald Green Embroidered Anarkali Gown | Élan Heritage",
          metaDescription:
            "Statement emerald green embroidered Anarkali gown crafted in silk georgette for weddings and festive soirées.",
          keywords: ["emerald green anarkali", "ethnic gown", "festive couture"],
        },
      },
      {
        title: "Ivory Resham Embroidered Kurta Set",
        slug: "ivory-resham-embroidered-kurta-set",
        description:
          "Serene ivory Chanderi kurta set accented with intricate tone-on-tone resham threadwork, scalloped organza sleeves, matching tapered pants, and a diaphanous embroidered dupatta.",
        price: 3299,
        compareAtPrice: 3999,
        costPrice: 1500,
        sku: "VYR-KRS-006",
        stock: 36,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("ivory-couture")!,
        brandId: brands.get("kora-minimal")!,
        images: [
          {
            url: "/images/Ivory embroidered kurta set-6.png",
            alt: "Ivory Resham Embroidered Kurta Set full silhouette",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Elegant Ivory Embroidery Portrait-4.png",
            alt: "Ivory Resham Embroidered Kurta Set embroidery closeup",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Ivory",
            sku: "VYR-KRS-006-S-IVR",
            price: 3299,
            stock: 12,
            image: "/images/Ivory embroidered kurta set-6.png",
          },
          {
            size: "M",
            color: "Ivory",
            sku: "VYR-KRS-006-M-IVR",
            price: 3299,
            stock: 12,
            image: "/images/Elegant Ivory Embroidery Portrait-4.png",
          },
          {
            size: "L",
            color: "Ivory",
            sku: "VYR-KRS-006-L-IVR",
            price: 3299,
            stock: 12,
            image: "/images/Ivory embroidered kurta set-6.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Chanderi Silk & Organza" },
          { name: "Fit", value: "Tailored straight kurta with cigarette pants" },
          { name: "Craft", value: "Tonal Resham & Pearl Embroidery" },
          { name: "Care", value: "Dry clean recommended" },
        ],
        tags: ["kurta-set", "ivory", "new-arrivals", "trending", "bestseller"],
        seo: {
          metaTitle: "Ivory Resham Embroidered Kurta Set | Kora Minimal",
          metaDescription:
            "Minimalist ivory Chanderi kurta set with tonal resham embroidery and organza dupatta.",
          keywords: ["ivory kurta set", "resham embroidery", "minimal ethnic wear"],
        },
      },
      {
        title: "Lavender Mirror-Work Lehenga Set",
        slug: "lavender-mirror-work-lehenga-set",
        description:
          "Dreamy pastel lavender lehenga set crafted in organza-silk, shimmering with delicate silver zari, pearl accents, and mirror-work motifs. Designed for daytime sangeets and summer weddings.",
        price: 6999,
        compareAtPrice: 8499,
        costPrice: 3200,
        sku: "VYR-LHG-007",
        stock: 21,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("pastel-edit")!,
        brandId: brands.get("veyora-atelier")!,
        discount: {
          type: "percentage" as const,
          value: 18,
          label: "18% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/Lavender Embroidered Lehenga Set-5.png",
            alt: "Lavender Mirror-Work Lehenga Set front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Lavender Lehenga in an Arched Interior-3.png",
            alt: "Lavender Mirror-Work Lehenga Set arched courtyard portrait",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Pastel Lavender",
            sku: "VYR-LHG-007-S-LAV",
            price: 6999,
            stock: 7,
            image: "/images/Lavender Embroidered Lehenga Set-5.png",
          },
          {
            size: "M",
            color: "Pastel Lavender",
            sku: "VYR-LHG-007-M-LAV",
            price: 6999,
            stock: 7,
            image: "/images/Lavender Lehenga in an Arched Interior-3.png",
          },
          {
            size: "L",
            color: "Pastel Lavender",
            sku: "VYR-LHG-007-L-LAV",
            price: 6999,
            stock: 7,
            image: "/images/Lavender Embroidered Lehenga Set-5.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Silk Organza with Crepe Lining" },
          { name: "Fit", value: "Flared A-line lehenga with fitted blouse" },
          { name: "Craft", value: "Silver Zari, Cutdana & Mirror Handwork" },
          { name: "Care", value: "Dry clean only" },
        ],
        tags: ["lehenga", "pastel", "festive", "new-arrivals", "trending"],
        seo: {
          metaTitle: "Lavender Mirror-Work Lehenga Set | Veyora Atelier",
          metaDescription:
            "Pastel lavender embroidered lehenga choli with mirror work and silver zari detailing.",
          keywords: ["lavender lehenga", "pastel wedding lehenga", "sangeet outfit"],
        },
      },
      {
        title: "Mustard Floral Cotton Straight Kurti",
        slug: "mustard-floral-cotton-straight-kurti",
        description:
          "Sunlit mustard yellow straight kurti printed with artisanal Rajasthani botanical blooms on breathable 60s cambric cotton. Finished with subtle gotta detailing on the neckline for all-day comfort.",
        price: 1499,
        compareAtPrice: 1899,
        costPrice: 650,
        sku: "VYR-FLR-008",
        stock: 75,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("floral-wear")!,
        brandId: brands.get("studio-jaipur")!,
        images: [
          {
            url: "/images/Mustard Floral Straight Kurti-6.png",
            alt: "Mustard Floral Cotton Straight Kurti front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Mustard Floral Kurti Catalogue-1.png",
            alt: "Mustard Floral Cotton Straight Kurti catalogue look",
            isPrimary: false,
            order: 1,
          },
          {
            url: "/images/Elegant Mustard Kurti Courtyard Portrait-5.png",
            alt: "Mustard Floral Cotton Straight Kurti courtyard portrait",
            isPrimary: false,
            order: 2,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Mustard Yellow",
            sku: "VYR-FLR-008-S-MUS",
            price: 1499,
            stock: 25,
            image: "/images/Mustard Floral Straight Kurti-6.png",
          },
          {
            size: "M",
            color: "Mustard Yellow",
            sku: "VYR-FLR-008-M-MUS",
            price: 1499,
            stock: 25,
            image: "/images/Mustard Floral Kurti Catalogue-1.png",
          },
          {
            size: "L",
            color: "Mustard Yellow",
            sku: "VYR-FLR-008-L-MUS",
            price: 1499,
            stock: 25,
            image: "/images/Elegant Mustard Kurti Courtyard Portrait-5.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "100% Pure Cambric Cotton" },
          { name: "Fit", value: "Regular straight fit" },
          { name: "Care", value: "Machine wash cold gentle cycle" },
        ],
        tags: ["kurti", "floral", "daily-wear", "bestseller", "trending"],
        seo: {
          metaTitle: "Mustard Floral Cotton Straight Kurti | Studio Jaipur",
          metaDescription:
            "Breathable pure cotton mustard floral straight kurti crafted for haldi ceremonies and everyday elegance.",
          keywords: ["mustard floral kurti", "cotton straight kurti", "haldi outfit"],
        },
      },
      {
        title: "Royal Navy Zardozi Kurta Set",
        slug: "royal-navy-zardozi-kurta-set",
        description:
          "Midnight navy silk-velvet blend kurta set accented with gold zardozi motifs along the neckline and sleeves. Paired with straight silk trousers and a contrasting zari-woven dupatta.",
        price: 4299,
        compareAtPrice: 5199,
        costPrice: 1950,
        sku: "VYR-NVY-009",
        stock: 33,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("royal-navy")!,
        brandId: brands.get("elan-heritage")!,
        discount: {
          type: "percentage" as const,
          value: 17,
          label: "17% OFF",
          isActive: true,
        },
        images: [
          {
            url: "/images/Navy Embroidered Kurta Set-7.png",
            alt: "Royal Navy Zardozi Kurta Set full view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Serene Palace Portrait in Navy Embroidery-5.png",
            alt: "Royal Navy Zardozi Kurta Set palace portrait",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Midnight Navy",
            sku: "VYR-NVY-009-S-NVY",
            price: 4299,
            stock: 11,
            image: "/images/Navy Embroidered Kurta Set-7.png",
          },
          {
            size: "M",
            color: "Midnight Navy",
            sku: "VYR-NVY-009-M-NVY",
            price: 4299,
            stock: 11,
            image: "/images/Serene Palace Portrait in Navy Embroidery-5.png",
          },
          {
            size: "XL",
            color: "Midnight Navy",
            sku: "VYR-NVY-009-XL-NVY",
            price: 4299,
            stock: 11,
            image: "/images/Navy Embroidered Kurta Set-7.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Silk-Blend with Cotton Lining" },
          { name: "Fit", value: "Tailored festive silhouette" },
          { name: "Craft", value: "Hand-done Zardozi & Thread Embroidery" },
          { name: "Care", value: "Dry clean only" },
        ],
        tags: ["kurta-set", "festive", "featured", "new-arrivals", "bestseller"],
        seo: {
          metaTitle: "Royal Navy Zardozi Kurta Set | Élan Heritage",
          metaDescription:
            "Midnight navy embroidered kurta set with gold zardozi detailing for festive evenings and cocktail receptions.",
          keywords: ["navy kurta set", "zardozi kurta", "festive eveningwear"],
        },
      },
      {
        title: "Plum Heritage Courtyard Embroidered Kurti",
        slug: "plum-heritage-courtyard-embroidered-kurti",
        description:
          "Regal deep plum kurti tailored in soft silk-viscose with heritage jaali embroidery along the yoke and cuffs. Effortless elegance for festive pujas and family celebrations.",
        price: 2199,
        compareAtPrice: 2699,
        costPrice: 980,
        sku: "VYR-HRT-010",
        stock: 45,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("heritage-wear")!,
        brandId: brands.get("veyora-atelier")!,
        images: [
          {
            url: "/images/Elegant Plum Kurti in Heritage Courtyard-2.png",
            alt: "Plum Heritage Courtyard Embroidered Kurti portrait",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/Maroon Embroidered Kurti in an Elegant Courtyard.png",
            alt: "Plum Heritage Courtyard Embroidered Kurti detail",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Deep Plum",
            sku: "VYR-HRT-010-S-PLM",
            price: 2199,
            stock: 15,
            image: "/images/Elegant Plum Kurti in Heritage Courtyard-2.png",
          },
          {
            size: "M",
            color: "Deep Plum",
            sku: "VYR-HRT-010-M-PLM",
            price: 2199,
            stock: 15,
            image: "/images/Elegant Plum Kurti in Heritage Courtyard-2.png",
          },
          {
            size: "L",
            color: "Deep Plum",
            sku: "VYR-HRT-010-L-PLM",
            price: 2199,
            stock: 15,
            image: "/images/Elegant Plum Kurti in Heritage Courtyard-2.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Silk Viscose Blend" },
          { name: "Fit", value: "Relaxed straight cut" },
          { name: "Care", value: "Dry clean or gentle cold wash" },
        ],
        tags: ["kurti", "heritage", "new-arrivals", "trending"],
        seo: {
          metaTitle: "Plum Heritage Courtyard Embroidered Kurti | Veyora",
          metaDescription:
            "Deep plum silk-viscose embroidered kurti inspired by heritage Rajasthani courtyards.",
          keywords: ["plum kurti", "heritage embroidered kurti", "festive kurti"],
        },
      },
      {
        title: "Blush Floral Straight Everyday Kurti",
        slug: "blush-floral-straight-everyday-kurti",
        description:
          "Soft blush pink straight kurti adorned with delicate hand-block florals and contrast piping. Lightweight, breathable, and tailored for effortless workday and brunch styling.",
        price: 1599,
        compareAtPrice: 1999,
        costPrice: 700,
        sku: "VYR-STR-011",
        stock: 60,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("straight-kurtis")!,
        brandId: brands.get("studio-jaipur")!,
        images: [
          {
            url: "/images/Elegant Pink Floral Straight Kurti-3.png",
            alt: "Blush Floral Straight Everyday Kurti front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/04-pink-floral-side-detail.png",
            alt: "Blush Floral Straight Everyday Kurti side detail",
            isPrimary: false,
            order: 1,
          },
          {
            url: "/images/05-pink-floral-neckline-detail.png",
            alt: "Blush Floral Straight Everyday Kurti neckline detail",
            isPrimary: false,
            order: 2,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Blush Pink",
            sku: "VYR-STR-011-S-BLS",
            price: 1599,
            stock: 20,
            image: "/images/Elegant Pink Floral Straight Kurti-3.png",
          },
          {
            size: "M",
            color: "Blush Pink",
            sku: "VYR-STR-011-M-BLS",
            price: 1599,
            stock: 20,
            image: "/images/Elegant Pink Floral Straight Kurti-3.png",
          },
          {
            size: "L",
            color: "Blush Pink",
            sku: "VYR-STR-011-L-BLS",
            price: 1599,
            stock: 20,
            image: "/images/06-pink-floral-back-view.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Mulmul Cotton" },
          { name: "Fit", value: "Tailored straight fit" },
          { name: "Care", value: "Gentle cold machine wash" },
        ],
        tags: ["kurti", "floral", "daily-wear", "new-arrivals"],
        seo: {
          metaTitle: "Blush Floral Straight Everyday Kurti | Studio Jaipur",
          metaDescription:
            "Lightweight blush pink floral cotton straight kurti for daily office and casual ethnic wear.",
          keywords: ["blush pink kurti", "everyday cotton kurti", "floral straight kurti"],
        },
      },
      {
        title: "Azure Blue Floral Mulmul Kurti",
        slug: "azure-blue-floral-mulmul-kurti",
        description:
          "Cool azure blue mulmul kurti printed with crisp white and sage botanical motifs. Designed for summer comfort with three-quarter sleeves and delicate neckline pin-tucks.",
        price: 1699,
        compareAtPrice: 2099,
        costPrice: 750,
        sku: "VYR-FLR-012",
        stock: 48,
        trackQuantity: true,
        status: "active" as const,
        categoryId: categories.get("kurta-sets")!,
        brandId: brands.get("kora-minimal")!,
        images: [
          {
            url: "/images/02-blue-floral-front-view.png",
            alt: "Azure Blue Floral Mulmul Kurti front view",
            isPrimary: true,
            order: 0,
          },
          {
            url: "/images/03-green-floral-front-view.png",
            alt: "Sage Green Floral Mulmul Kurti alternate colorway",
            isPrimary: false,
            order: 1,
          },
        ],
        variants: [
          {
            size: "S",
            color: "Azure Blue",
            sku: "VYR-FLR-012-S-BLU",
            price: 1699,
            stock: 16,
            image: "/images/02-blue-floral-front-view.png",
          },
          {
            size: "M",
            color: "Sage Green",
            sku: "VYR-FLR-012-M-GRN",
            price: 1699,
            stock: 16,
            image: "/images/03-green-floral-front-view.png",
          },
          {
            size: "L",
            color: "Azure Blue",
            sku: "VYR-FLR-012-L-BLU",
            price: 1699,
            stock: 16,
            image: "/images/02-blue-floral-front-view.png",
          },
        ],
        attributes: [
          { name: "Fabric", value: "Pure Breathable Mulmul Cotton" },
          { name: "Fit", value: "Relaxed straight silhouette" },
          { name: "Care", value: "Gentle cold hand wash" },
        ],
        tags: ["kurti", "floral", "bestseller", "new-arrivals", "trending"],
        seo: {
          metaTitle: "Azure Blue Floral Mulmul Kurti | Kora Minimal",
          metaDescription:
            "Breezy azure blue and sage green floral mulmul cotton kurtis crafted for summer comfort.",
          keywords: ["blue floral kurti", "mulmul cotton kurti", "summer ethnic wear"],
        },
      },
    ];

    // Clean slate for fashion catalog and inventory
    await Product.deleteMany({});
    await Inventory.deleteMany({});
    await StockMovement.deleteMany({});

    const seededProducts: Array<{ _id: mongoose.Types.ObjectId; slug: string }> = [];

    for (const p of productsToSeed) {
      const product = await Product.findOneAndUpdate(
        { slug: p.slug },
        { $set: p },
        { upsert: true, new: true }
      );
      seededProducts.push({ _id: product._id, slug: product.slug });

      // Seed Main Inventory for Product
      const mainOnHand = p.stock;
      const mainInv = await Inventory.findOneAndUpdate(
        { sku: p.sku },
        {
          $set: {
            productId: product._id,
            productTitle: product.title,
            variantId: null,
            variantName: undefined,
            sku: p.sku,
            onHand: mainOnHand,
            reserved: 0,
            lowStockThreshold: 5,
            status: mainOnHand > 5 ? "in_stock" : "low_stock",
            trackQuantity: true,
          },
        },
        { upsert: true, new: true }
      );

      await StockMovement.create({
        inventoryId: mainInv._id,
        productId: product._id,
        variantId: null,
        sku: p.sku,
        type: "restock",
        quantity: mainOnHand,
        previousOnHand: 0,
        newOnHand: mainOnHand,
        previousReserved: 0,
        newReserved: 0,
        reason: "Initial Indian & contemporary clothing inventory intake",
        referenceId: `SEED-${p.sku}`,
        userId: adminUser._id,
        userName: `${adminUser.firstName} ${adminUser.lastName}`,
      });

      // Seed Variant Inventories
      if (p.variants && p.variants.length > 0) {
        for (const variant of p.variants) {
          const varDoc = product.variants.find((v) => v.sku === variant.sku) as
            ((typeof product.variants)[number] & { _id?: mongoose.Types.ObjectId }) | undefined;
          const varDocId = varDoc?._id ?? null;
          const varOnHand = variant.stock || 15;
          const varInv = await Inventory.findOneAndUpdate(
            { sku: variant.sku },
            {
              $set: {
                productId: product._id,
                productTitle: product.title,
                variantId: varDocId,
                variantName: `${variant.size ?? ""} / ${variant.color ?? ""}`.trim(),
                sku: variant.sku,
                onHand: varOnHand,
                reserved: 0,
                lowStockThreshold: 5,
                status: varOnHand > 5 ? "in_stock" : "low_stock",
                trackQuantity: true,
              },
            },
            { upsert: true, new: true }
          );

          await StockMovement.create({
            inventoryId: varInv._id,
            productId: product._id,
            variantId: varDocId,
            sku: variant.sku,
            type: "restock",
            quantity: varOnHand,
            previousOnHand: 0,
            newOnHand: varOnHand,
            previousReserved: 0,
            newReserved: 0,
            reason: "Initial variant intake",
            referenceId: `SEED-${variant.sku}`,
            userId: adminUser._id,
            userName: `${adminUser.firstName} ${adminUser.lastName}`,
          });
        }
      }
    }
    logger.info(
      { count: productsToSeed.length },
      "Seeded 12 fashion products and variant inventories"
    );

    // 4b. Seed Curated Lookbook Collections
    const productIdsBySlug = new Map(seededProducts.map((p) => [p.slug, p._id]));
    const collectionData = [
      {
        name: "Festive Heritage Edit",
        slug: "festive-heritage-edit",
        tagline: "Zardozi silks & palace silhouettes",
        description:
          "Hand-embroidered bridal lehengas, emerald Anarkalis, and royal navy kurta sets curated for weddings and grand celebrations.",
        season: "Festive 2026",
        image: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
        status: "active" as const,
        productIds: [
          productIdsBySlug.get("embroidered-burgundy-bridal-lehenga-set")!,
          productIdsBySlug.get("emerald-green-embroidered-anarkali-gown")!,
          productIdsBySlug.get("royal-navy-zardozi-kurta-set")!,
        ].filter(Boolean),
      },
      {
        name: "Jaipur Floral Diaries",
        slug: "jaipur-floral-diaries",
        tagline: "Breathable mulmul & botanical prints",
        description:
          "Sunlit mustard, blush pink, and azure blue floral kurtis crafted in pure breathable cottons.",
        season: "Spring / Summer",
        image: "/images/01-pink-floral-front-view.png",
        status: "active" as const,
        productIds: [
          productIdsBySlug.get("jaipur-pink-floral-chanderi-kurti-set")!,
          productIdsBySlug.get("mustard-floral-cotton-straight-kurti")!,
          productIdsBySlug.get("blush-floral-straight-everyday-kurti")!,
          productIdsBySlug.get("azure-blue-floral-mulmul-kurti")!,
        ].filter(Boolean),
      },
      {
        name: "Pastel & Ivory Soirée",
        slug: "pastel-ivory-soiree",
        tagline: "Soft lavender, rose & tonal resham",
        description:
          "Understated pastel lehengas, dusty rose Anarkalis, and ivory Chanderi sets for daytime weddings and intimate celebrations.",
        season: "Wedding Edit",
        image: "/images/Lavender Lehenga in an Arched Interior-3.png",
        status: "active" as const,
        productIds: [
          productIdsBySlug.get("lavender-mirror-work-lehenga-set")!,
          productIdsBySlug.get("dusty-rose-zari-embroidered-anarkali-set")!,
          productIdsBySlug.get("ivory-resham-embroidered-kurta-set")!,
        ].filter(Boolean),
      },
      {
        name: "Courtyard Classics",
        slug: "courtyard-classics",
        tagline: "Jewel-toned straight kurtis",
        description:
          "Deep maroon and heritage plum embroidered kurtis tailored for refined everyday and evening wear.",
        season: "All Season",
        image: "/images/Maroon Embroidered Kurti in an Elegant Courtyard.png",
        status: "active" as const,
        productIds: [
          productIdsBySlug.get("maroon-heritage-straight-kurti")!,
          productIdsBySlug.get("plum-heritage-courtyard-embroidered-kurti")!,
        ].filter(Boolean),
      },
      {
        name: "Royal Bridal Trousseau",
        slug: "royal-bridal-trousseau",
        tagline: "Heirloom bridal & sangeet ensembles",
        description:
          "Statement bridal lehengas and couture Anarkalis crafted with antique zari, cutdana, and mirror handwork.",
        season: "Bridal 2026",
        image: "/images/Embroidered Burgundy Lehenga Set-8.png",
        status: "active" as const,
        productIds: [
          productIdsBySlug.get("embroidered-burgundy-bridal-lehenga-set")!,
          productIdsBySlug.get("lavender-mirror-work-lehenga-set")!,
          productIdsBySlug.get("dusty-rose-zari-embroidered-anarkali-set")!,
        ].filter(Boolean),
      },
    ];

    await Collection.deleteMany({});
    for (const col of collectionData) {
      await Collection.create(col);
    }
    logger.info({ count: collectionData.length }, "Seeded curated fashion collections");

    // 5. Seed Initial Curated Product Reviews
    const customerUser = await User.findOne({ email: "customer@veyora.local" });
    const firstProduct = await Product.findOne({ slug: "jaipur-pink-floral-chanderi-kurti-set" });

    if (customerUser && firstProduct) {
      await Review.deleteMany({});
      await Review.create([
        {
          productId: firstProduct._id,
          userId: customerUser._id,
          rating: 5,
          title: "Artisanal perfection and exquisite drape",
          comment:
            "The pure Chanderi hand feel and delicate floral embroidery surpassed all expectations. Truly couture-grade tailoring.",
          status: "approved",
          isVerifiedPurchase: true,
          helpfulCount: 5,
        },
        {
          productId: firstProduct._id,
          userId: adminUser._id,
          rating: 4,
          title: "Vibrant colors and comfortable fit",
          comment:
            "Ordered for a family celebration. The neckline detailing and scalloped dupatta look effortless in person.",
          status: "approved",
          isVerifiedPurchase: true,
          helpfulCount: 2,
        },
      ]);
      await reviewService.recalculateProductRating(firstProduct._id);
      logger.info("Seeded curated product reviews");
    }

    // 6. Seed Storefront Hero Slides, Promotional Banners & Homepage Config
    await HeroSlide.deleteMany({});
    await HeroSlide.create([
      {
        title: "Ethnic Wear For Every You",
        subtitle: "Traditional Meets Trendy",
        description:
          "Handcrafted kurti sets, bridal lehengas, and heritage Anarkalis tailored for comfort and celebrations.",
        desktopImage: "/images/Elegant Maroon Ethnic Fashion Portrait.png",
        mobileImage: "/images/Elegant Maroon Ethnic Fashion Portrait.png",
        altText: "Veyora Ethnic Wear Bridal & Festive Collection",
        scriptTag: "Ethnic Style Redefined",
        ctaLabel: "Shop Now",
        ctaUrl: "/shop",
        position: 0,
        isActive: true,
      },
      {
        title: "Heritage Courtyard Couture",
        subtitle: "The Festive Edit",
        description:
          "Jewel-toned emerald Anarkalis, antique zari borders, and flowing silhouettes for wedding soirées.",
        desktopImage: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
        mobileImage: "/images/Emerald Elegance in a Heritage Courtyard-2.png",
        altText: "Veyora Emerald Anarkali Heritage Courtyard Edit",
        scriptTag: "Grace in Every Thread",
        ctaLabel: "Explore Collections",
        ctaUrl: "/collections",
        position: 1,
        isActive: true,
      },
      {
        title: "Pastel & Mirror-Work Magic",
        subtitle: "Sangeet & Daytime Weddings",
        description:
          "Luminous lavender organza lehengas and ivory resham kurta sets crafted for sunlit celebrations.",
        desktopImage: "/images/Lavender Lehenga in an Arched Interior-3.png",
        mobileImage: "/images/Lavender Lehenga in an Arched Interior-3.png",
        altText: "Veyora Lavender Lehenga Wedding Collection",
        scriptTag: "Handcrafted Luxury",
        ctaLabel: "Explore Pastel Edit",
        ctaUrl: "/category/pastel-edit",
        position: 2,
        isActive: true,
      },
    ]);
    logger.info("Seeded 3 storefront hero slides");

    await PromotionalBanner.deleteMany({});
    await PromotionalBanner.create([
      {
        title: "Up to 22% Off Festive Edit",
        subtitle: "Limited Time",
        description:
          "Complimentary shipping on curated kurti sets, Anarkalis, and bridal lehengas.",
        desktopImage: "/images/Serene Palace Portrait in Navy Embroidery-5.png",
        mobileImage: "/images/Serene Palace Portrait in Navy Embroidery-5.png",
        altText: "Veyora Royal Navy Zardozi Festive Offer",
        ctaLabel: "Shop Festive Sale",
        ctaUrl: "/shop",
        offerText: "Up to 22% Off",
        badgeText: "Festive Offer",
        position: 0,
        isActive: true,
      },
      {
        title: "Jaipur Floral Diaries",
        subtitle: "New Season",
        description: "Breathable pure cotton & Chanderi kurtis starting at ₹1,499.",
        desktopImage: "/images/Mustard Floral Kurti Catalogue-1.png",
        mobileImage: "/images/Mustard Floral Kurti Catalogue-1.png",
        altText: "Jaipur Floral Cotton Kurti Collection",
        ctaLabel: "Explore Floral",
        ctaUrl: "/category/floral-wear",
        offerText: "Starting ₹1,499",
        badgeText: "New Arrivals",
        position: 1,
        isActive: true,
      },
    ]);
    logger.info("Seeded 2 storefront promotional banners");

    await HomepageConfig.findOneAndUpdate(
      { key: "default" },
      {
        $set: {
          key: "default",
          sections: [
            { id: "hero", type: "hero", position: 0, isActive: true },
            {
              id: "categories",
              type: "categories",
              eyebrow: "SHOP BY CATEGORY",
              title: "Explore Our Collections",
              viewAllHref: "/categories",
              position: 1,
              isActive: true,
            },
            {
              id: "trending",
              type: "products",
              eyebrow: "TRENDING NOW",
              title: "Popular Picks",
              viewAllHref: "/shop",
              productFilter: "trending",
              limit: 8,
              position: 2,
              isActive: true,
            },
            { id: "promotional-banner", type: "promotional-banner", position: 3, isActive: true },
            {
              id: "featured-collections",
              type: "featured-collections",
              eyebrow: "CURATED LOOKBOOKS",
              title: "Featured Collections",
              viewAllHref: "/collections",
              limit: 6,
              position: 4,
              isActive: true,
            },
            {
              id: "new-arrivals",
              type: "new-arrivals",
              eyebrow: "JUST LANDED",
              title: "New Arrivals",
              viewAllHref: "/new-arrivals",
              productFilter: "new-arrivals",
              limit: 8,
              position: 5,
              isActive: true,
            },
            {
              id: "best-sellers",
              type: "top-selling",
              eyebrow: "BEST SELLERS",
              title: "Top Selling",
              viewAllHref: "/shop",
              productFilter: "bestseller",
              limit: 8,
              position: 6,
              isActive: true,
            },
            {
              id: "featured-brands",
              type: "featured-brands",
              eyebrow: "OUR ATELIERS",
              title: "Featured Ateliers",
              limit: 4,
              position: 7,
              isActive: true,
            },
            {
              id: "recently-viewed",
              type: "recently-viewed",
              eyebrow: "PICK UP WHERE YOU LEFT OFF",
              title: "Recently Viewed",
              limit: 8,
              position: 8,
              isActive: true,
            },
          ],
          trustBenefits: [
            {
              id: "benefit-fabric",
              title: "Premium Fabric",
              subtitle: "For Lasting Comfort",
              icon: "gem",
              position: 0,
              isActive: true,
            },
            {
              id: "benefit-designs",
              title: "Artisanal Designs",
              subtitle: "For Every Occasion",
              icon: "sparkles",
              position: 1,
              isActive: true,
            },
            {
              id: "benefit-fit",
              title: "Perfect Fit",
              subtitle: "Tailored Silhouettes",
              icon: "ruler",
              position: 2,
              isActive: true,
            },
            {
              id: "benefit-delivery",
              title: "Fast & Secure Delivery",
              subtitle: "Across India",
              icon: "truck",
              position: 3,
              isActive: true,
            },
          ],
        },
      },
      { upsert: true, new: true }
    );
    logger.info("Seeded storefront homepage config");

    logger.info("Veyora Fashion database seeding completed successfully!");
  } finally {
    await mongoose.disconnect();
    logger.info("MongoDB disconnected after seeding.");
  }
}

// Direct execution support
if (require.main === module) {
  runDatabaseSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      logger.fatal({ err }, "Database seeding failed");
      process.exit(1);
    });
}
