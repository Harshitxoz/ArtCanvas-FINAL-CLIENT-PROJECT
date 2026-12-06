import type { MetadataRoute } from "next";
import { getCategories, getProducts } from "@/lib/queries";

export const dynamic = "force-dynamic";

const BASE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const staticRoutes: MetadataRoute.Sitemap = [
    "",
    "/shop",
    "/hand-painted",
    "/printed-canvas",
    "/categories",
    "/art-finder",
    "/custom-artwork",
    "/about",
    "/contact",
    "/shipping",
    "/returns",
    "/privacy",
    "/terms",
  ].map((path) => ({ url: `${BASE_URL}${path}` }));

  let productRoutes: MetadataRoute.Sitemap = [];
  let categoryRoutes: MetadataRoute.Sitemap = [];
  try {
    const [products, categories] = await Promise.all([getProducts(), getCategories()]);
    productRoutes = products
      .filter((p) => Boolean(p.slug))
      .map((p) => ({
        url: `${BASE_URL}/products/${p.slug}`,
        lastModified: p.updatedAt || undefined,
      }));
    categoryRoutes = categories
      .filter((c) => Boolean(c.slug))
      .map((c) => ({
        url: `${BASE_URL}/categories/${c.slug}`,
      }));
  } catch {
    productRoutes = [];
    categoryRoutes = [];
  }

  return [...staticRoutes, ...categoryRoutes, ...productRoutes];
}
