import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { Product } from "@/models/Product";
import "@/models/Category";
import { productSchema } from "@/lib/validations/product";
import { requireApiRole } from "@/lib/api/require-role";
import { ADMIN_ROLES } from "@/lib/auth/roles";
import { recordAuditLog } from "@/lib/audit/log";
import { apiSuccess, apiError, apiErrorFromUnknown } from "@/lib/api/response";
import { buildWordSearchClauses } from "@/lib/utils";
import { isProductAttention } from "@/lib/admin/attention-filters";
import { lowStockProductIds } from "@/lib/admin/low-stock";
import { PRODUCT_STATUSES, type ProductStatus } from "@/models/Product";
import { parsePageSize } from "@/lib/admin/page-size";

const SORTABLE_FIELDS = new Set([
  "name",
  "sku",
  "rentalPricePerDay",
  "retailValue",
  "status",
  "createdAt",
  "updatedAt",
  "deletedAt",
]);

export async function GET(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  await connectToDatabase();

  const searchParams = request.nextUrl.searchParams;
  const all = searchParams.get("all") === "true";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const pageSize = parsePageSize(searchParams.get("pageSize"));
  const search = searchParams.get("search")?.trim();
  const category = searchParams.get("category");
  const status = searchParams.get("status") ?? "active";
  const sortField = searchParams.get("sortBy") ?? "createdAt";
  const sortDir = searchParams.get("sortDir") === "asc" ? 1 : -1;

  const filter: Record<string, unknown> = {};

  if (status === "trash") {
    filter.deletedAt = { $ne: null };
  } else if (status === "archived") {
    filter.deletedAt = null;
    filter.archivedAt = { $ne: null };
  } else {
    // "active" and "all" both exclude trashed items; "all" includes archived
    filter.deletedAt = null;
    if (status === "active") {
      filter.archivedAt = null;
    }
  }

  // Booking item picker: only what can actually be rented right now —
  // not archived, not sold outright. Website visibility (isActive) is
  // deliberately ignored; hidden dresses are still rentable in the shop.
  if (searchParams.get("bookable") === "true") {
    filter.archivedAt = null;
    filter.status = { $ne: "sold" };
  }

  if (search) {
    // Partial, case-insensitive match across product code (SKU), name, and
    // other descriptive fields — $text only did whole-word stemmed matches
    // on name/description/tags and never covered SKU, so typing a code or
    // half a dress name returned nothing.
    // Each word is matched on its own, in any order, so "chiku blue"
    // finds "Chiku Pink Blue Flower" and "chiku lehenga" matches on the
    // dress type too.
    filter.$and = buildWordSearchClauses(search, [
      "name",
      "sku",
      "designer",
      "dressType",
      "color",
      "fabric",
      "work",
      "tags",
    ]);
  }
  if (category) {
    filter.category = category;
  }

  // Filter by the product's own status: Active/Inactive (website
  // visibility) or its rental status (Available, Reserved, Dry Cleaning…).
  const productState = searchParams.get("productState");
  if (productState === "active") {
    filter.isActive = true;
  } else if (productState === "inactive") {
    filter.isActive = false;
  } else if (productState && PRODUCT_STATUSES.includes(productState as ProductStatus)) {
    // "booked" is a legacy value shown as Reserved — keep them together.
    filter.status =
      productState === "reserved" ? { $in: ["reserved", "booked"] } : productState;
  }

  // Dashboard "Low Stock Items" card (?attention=low_stock).
  if (isProductAttention(searchParams.get("attention"))) {
    filter._id = { $in: await lowStockProductIds() };
  }

  const sort: Record<string, 1 | -1> = {
    [SORTABLE_FIELDS.has(sortField) ? sortField : "createdAt"]: sortDir,
  };

  const baseQuery = Product.find(filter).populate("category", "name slug").sort(sort);

  const [products, total] = await Promise.all([
    all ? baseQuery.lean() : baseQuery.skip((page - 1) * pageSize).limit(pageSize).lean(),
    Product.countDocuments(filter),
  ]);

  return apiSuccess({
    products,
    pagination: all
      ? { page: 1, pageSize: total || 1, total, totalPages: 1 }
      : { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const input = productSchema.parse(body);

    await connectToDatabase();

    const existing = await Product.findOne({
      $or: [{ slug: input.slug }, { sku: input.sku }],
    }).lean();
    if (existing) {
      // Trashed (soft-deleted) products still hold their code/slug, since
      // the uniqueness check isn't scoped to deletedAt — surface that so an
      // admin isn't stuck wondering why a "deleted" product blocks re-use.
      const message = existing.deletedAt
        ? "A product with this code or slug already exists in Trash — open Products, filter by Trash, and permanently delete it to reuse this code"
        : "A product with this code or slug already exists";
      return apiError(message, 409);
    }

    // Retail value and security deposit aren't on the Pricing tab anymore —
    // auto-derive them from the rental price (same formula Quick Add used to
    // use) so booking deposits and invoices keep working unchanged.
    const retailValue = input.retailValue ?? Math.round(input.rentalPricePerDay * 12);
    const securityDeposit = input.securityDeposit ?? Math.round(input.rentalPricePerDay * 2);

    // Images/sizes can be filled in later — don't block Save if the admin
    // hasn't visited those tabs yet. No uploaded photo shows the store logo
    // (not a stock dress photo) everywhere this product's image is used.
    const images = input.images.length > 0 ? input.images : ["/logo.png"];
    const variants =
      input.variants.length > 0 ? input.variants : [{ size: "M" as const, quantityInStock: 0 }];

    const product = await Product.create({
      ...input,
      images,
      variants,
      retailValue,
      securityDeposit,
    });

    await recordAuditLog({
      entityType: "Product",
      entityId: String(product._id),
      action: "create",
      actor: auth.user,
      snapshot: product.toObject() as unknown as Record<string, unknown>,
    });

    return apiSuccess({ product }, 201);
  } catch (error) {
    return apiErrorFromUnknown(error);
  }
}
