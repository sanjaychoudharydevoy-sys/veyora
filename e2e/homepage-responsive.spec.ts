import { expect, test } from "@playwright/test";

const VIEWPORTS = [
  { width: 320, height: 568, label: "small-mobile-320" },
  { width: 360, height: 640, label: "mobile-360" },
  { width: 375, height: 812, label: "mobile-375" },
  { width: 390, height: 844, label: "mobile-390" },
  { width: 414, height: 896, label: "mobile-414" },
  { width: 430, height: 932, label: "large-mobile-430" },
  { width: 640, height: 900, label: "sm-640" },
  { width: 768, height: 1024, label: "tablet-768" },
  { width: 1024, height: 768, label: "laptop-1024" },
  { width: 1280, height: 800, label: "desktop-1280" },
  { width: 1440, height: 900, label: "desktop-1440" },
  { width: 1600, height: 900, label: "large-desktop-1600" },
  { width: 1920, height: 1080, label: "full-hd-1920" },
] as const;

test.describe("Homepage Responsive UI/UX Audit", () => {
  for (const vp of VIEWPORTS) {
    test(`renders cleanly with zero horizontal overflow at ${vp.label} (${vp.width}x${vp.height})`, async ({
      page,
    }) => {
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          consoleErrors.push(msg.text());
        }
      });

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/", { waitUntil: "networkidle" });

      // Wait for main content
      await expect(page.locator("main#main-content")).toBeVisible();
      await expect(page.locator("footer")).toBeVisible();

      // Check horizontal overflow
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          innerWidth: window.innerWidth,
        };
      });
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      // Check navbar mode
      if (vp.width < 768) {
        await expect(
          page.getByRole("button", { name: "Open mobile navigation drawer" })
        ).toBeVisible();
      } else {
        const navLinks = page.locator('header nav[aria-label="Main Navigation"] a');
        const count = await navLinks.count();
        expect(count).toBeGreaterThan(0);
        // Ensure no nav link wraps onto two lines
        for (let i = 0; i < count; i++) {
          const box = await navLinks.nth(i).boundingBox();
          expect(box).not.toBeNull();
          if (box) {
            expect(box.height).toBeLessThanOrEqual(48);
          }
        }
      }

      // Filter out expected network/API noise if any, check for React hydration errors
      const hydrationErrors = consoleErrors.filter(
        (e) => e.toLowerCase().includes("hydration") || e.toLowerCase().includes("did not match")
      );
      expect(hydrationErrors).toEqual([]);
    });
  }

  test("mobile navigation drawer and footer accordion interactions work at 375px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/", { waitUntil: "networkidle" });

    // Open mobile drawer
    const menuBtn = page.getByRole("button", { name: "Open mobile navigation drawer" });
    await menuBtn.click();
    await expect(page.getByRole("button", { name: /Search couture garments/i })).toBeVisible();

    // Close drawer via Escape
    await page.keyboard.press("Escape");

    // Test footer accordion toggle
    const shopHeading = page.locator("#shop-footer-heading");
    await expect(shopHeading).toHaveAttribute("aria-expanded", "false");
    await shopHeading.click();
    await expect(shopHeading).toHaveAttribute("aria-expanded", "true");
  });

  test("supports light and dark themes cleanly", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/", { waitUntil: "networkidle" });

    const themeBtn = page.getByRole("button", { name: "Toggle theme" });
    await expect(themeBtn).toBeVisible();
    await themeBtn.click();

    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    expect(isDark).toBe(true);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    );
    expect(overflow).toBe(true);
  });
});
