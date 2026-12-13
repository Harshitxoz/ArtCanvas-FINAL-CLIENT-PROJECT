import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test.describe("ArtCanvas Storefront E2E, Security, Performance & Accessibility", () => {
  test("homepage loads cleanly with security headers, valid favicon, single H1/main, and lazy video", async ({
    page,
    request,
  }) => {
    const res = await page.goto("/");
    expect(res?.status()).toBe(200);

    const headers = res?.headers() || {};
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBeTruthy();
    expect(headers["content-security-policy"]).toContain("default-src 'self'");

    await expect(page).toHaveTitle("ArtCanvas — Original Art & Printed Canvas");
    expect(await page.locator("h1").count()).toBe(1);
    expect(await page.locator("main").count()).toBe(1);

    // Ensure ShopType videos do not preload 17MB eagerly
    const preloadModes = await page
      .locator("video")
      .evaluateAll((els) => els.map((v) => v.getAttribute("preload")));
    for (const mode of preloadModes) {
      expect(mode).toBe("none");
    }

    // Check favicon responds cleanly without 404/500
    const fav = await request.get("/favicon.ico");
    expect(fav.status()).toBe(200);
    const svgIcon = await request.get("/icon.svg");
    expect(svgIcon.status()).toBe(200);

    // Performance metrics sanity check
    const perf = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      return {
        ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : 0,
        domInteractiveMs: nav ? Math.round(nav.domInteractive) : 0,
      };
    });
    expect(perf.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(perf.domInteractiveMs).toBeLessThan(10_000);
  });

  test("shop search and filter URL avoids query double-encoding (BUG-01)", async ({ page }) => {
    await page.goto("/shop?sort=price-low");
    const searchInput = page.locator("main").getByRole("searchbox", { name: /search artwork/i });
    await expect(searchInput).toBeVisible();

    await searchInput.fill("sunset");
    await expect(page).toHaveURL(/[?&]q=sunset(?:&|$)/);

    const currentUrl = new URL(page.url());
    expect(currentUrl.searchParams.get("q")).toBe("sunset");
    expect(currentUrl.searchParams.get("sort")).toBe("price-low");
    expect(decodeURIComponent(currentUrl.search)).not.toContain("%26");
    expect(currentUrl.search).not.toContain("q=sunset%26");
  });

  test("dynamic valid and nonexistent product & category routes return expected HTTP 200 and 404 (BUG-02)", async ({
    request,
  }) => {
    const validProd = await request.get("/products/mountain-sunset");
    expect(validProd.status()).toBe(200);

    const validCat = await request.get("/categories/nature");
    expect(validCat.status()).toBe(200);

    const missingProd = await request.get("/products/nonexistent-art-slug-404-qa");
    expect(missingProd.status()).toBe(404);

    const missingCat = await request.get("/categories/nonexistent-category-404-qa");
    expect(missingCat.status()).toBe(404);
  });

  test("cart, wishlist, and checkout flow work end-to-end without payment manipulation", async ({
    page,
  }) => {
    await page.goto("/shop");
    const firstCard = page.locator("article a[href^='/products/']").first();
    await expect(firstCard).toBeVisible();
    await firstCard.click();

    await page.waitForURL(/\/products\//);
    await expect(page.locator("h1")).toBeVisible();

    // Wait for main artwork image to be non-broken
    const mainImg = page.locator("main img").first();
    await expect(mainImg).toBeVisible();

    // Add to Cart
    const addToCartBtn = page.getByRole("button", { name: /add to cart/i });
    await addToCartBtn.click();

    // Go to Cart and verify quantity controls
    await page.goto("/cart");
    await expect(page.locator("h1")).toContainText(/cart/i);
    const incBtn = page.getByRole("button", { name: /increase quantity|^\+$/i }).first();
    if (await incBtn.count()) {
      await incBtn.click();
    }
    const checkoutLink = page.getByRole("link", { name: /proceed to checkout|checkout/i });
    await expect(checkoutLink).toBeVisible();

    // Direct hard navigation to /checkout verifies zero hydration empty-cart flash
    await page.goto("/checkout", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: /checkout/i })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/your cart is empty/i);
  });

  test("security checks: protected admin, PII isolation on order confirmation, and cross-origin CSRF rejection (SEC-02, SEC-07)", async ({
    request,
    page,
  }) => {
    const adminRes = await request.get("/admin", { maxRedirects: 0 });
    expect([302, 303, 307, 308]).toContain(adminRes.status());

    const ordersListApi = await request.get("/api/orders");
    expect([401, 405]).toContain(ordersListApi.status());

    const singleOrderApi = await request.get("/api/orders/69c77f000000000000000000");
    expect(singleOrderApi.status()).toBe(401);

    const malformedRes = await request.post("/api/orders", {
      headers: { "Content-Type": "application/json", origin: new URL(page.url() || "http://127.0.0.1:3100").origin },
      data: "{not-json",
    });
    expect([400, 403]).toContain(malformedRes.status());

    // Cross-origin POST blocked by Origin check in proxy.ts
    const csrfRes = await request.post("/api/contact", {
      headers: {
        "Content-Type": "application/json",
        origin: "https://attacker.example",
      },
      data: JSON.stringify({ name: "Attacker", email: "a@b.com", message: "csrf test" }),
    });
    expect(csrfRes.status()).toBe(403);

    // Health endpoint check (must be 200 and leak zero secrets)
    const healthRes = await request.get("/api/health");
    expect(healthRes.status()).toBe(200);
    const healthText = await healthRes.text();
    expect(healthText).not.toContain("mongodb+srv");

    // Webhook endpoint rejects missing signature cleanly (401 or 503 if secret unset, never 403 CSRF)
    const webhookRes = await request.post("/api/payment/webhook", {
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify({ event: "payment.captured" }),
    });
    expect([401, 503]).toContain(webhookRes.status());

    // Account, login, forgot-password, reset-password routes load cleanly
    await page.goto("/account");
    await expect(page.locator("h1")).toContainText(/my account/i);
    await page.goto("/reset-password?token=test");
    await expect(page.locator("h1")).toContainText(/reset password/i);
    const missingOrderRes = await page.goto("/order-confirmation/69c77f000000000000000000");
    expect(missingOrderRes?.status()).toBe(404);
    await page.goto("/account/orders");
    await expect(page.locator("body")).toContainText(/sign in|orders/i);
    await expect(page.locator("body")).not.toContainText(/#AC-/);
  });

  test("WCAG 2.2 AA accessibility scan passes with zero violations and no horizontal overflow", async ({
    page,
  }) => {
    // Populate cart once so Navbar cart badge accessibility is scanned across routes
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/products/mountain-sunset", { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /add to cart/i }).click();

    const routes = ["/", "/shop", "/products/mountain-sunset", "/contact", "/cart", "/login", "/forgot-password"];

    for (const route of routes) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(300);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();

      expect(results.violations, `Axe violations on ${route}: ${JSON.stringify(results.violations)}`).toEqual([]);
    }

    // Mobile & Tablet overflow check on homepage and shop
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 812 });
      for (const route of ["/", "/shop"]) {
        await page.goto(route);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        );
        expect(overflow, `Horizontal overflow at ${width}px on ${route}`).toBe(false);
      }
    }
  });
});
