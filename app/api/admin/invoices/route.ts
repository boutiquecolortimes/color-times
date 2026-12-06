import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { Invoice } from "@/models/Invoice";
import "@/models/Booking";
import "@/models/Sale";
import "@/models/CustomisationOrder";
import { User } from "@/models/User";
import { Booking } from "@/models/Booking";
import { Sale } from "@/models/Sale";
import { CustomisationOrder } from "@/models/CustomisationOrder";
import { escapeRegex } from "@/lib/utils";
import { invoiceTypeFilter, getInvoiceTypeCounts } from "@/lib/admin/invoice-types";
import { invoiceSchema, computeInvoiceTotals } from "@/lib/validations/invoice";
import { generateInvoiceNumber } from "@/lib/admin/invoice-number";
import { requireApiRole } from "@/lib/api/require-role";
import { ADMIN_ROLES } from "@/lib/auth/roles";
import { recordAuditLog } from "@/lib/audit/log";
import { apiSuccess, apiError, apiErrorFromUnknown } from "@/lib/api/response";
import { invoiceAttentionFilter, isInvoiceAttention } from "@/lib/admin/attention-filters";
import { parsePageSize } from "@/lib/admin/page-size";

const SORTABLE_FIELDS = new Set(["invoiceNumber", "total", "amountDue", "amountPaid", "dueDate", "createdAt", "status", "deletedAt"]);

export async function GET(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  await connectToDatabase();

  const searchParams = request.nextUrl.searchParams;
  const all = searchParams.get("all") === "true";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const pageSize = parsePageSize(searchParams.get("pageSize"));
  const status = searchParams.get("status");
  const view = searchParams.get("view") ?? "active";
  const search = searchParams.get("search")?.trim();
  // Which part of the shop the invoice is for: booking / sale / customisation / manual.
  const type = searchParams.get("type");
  const sortBy = searchParams.get("sortBy") ?? "createdAt";
  const sortDir = searchParams.get("sortDir") === "asc" ? 1 : -1;

  const filter: Record<string, unknown> = view === "trash" ? { deletedAt: { $ne: null } } : { deletedAt: null };

  if (status && status !== "all") {
    filter.status = status;
  }
  // Dashboard "Overdue Invoices" card (?attention=overdue).
  const attention = searchParams.get("attention");
  if (isInvoiceAttention(attention)) {
    filter.$and = [invoiceAttentionFilter(attention)];
  }
  // Counts for the type tabs ignore the type tab itself.
  const baseFilter: Record<string, unknown> = { ...filter };
  delete baseFilter.status;
  if (search) {
    // One box searches invoice no., customer name/phone (linked record or
    // the name printed on the bill), and booking / sale / customisation
    // bill numbers.
    const regex = new RegExp(escapeRegex(search), "i");
    const [users, bookings, sales, orders] = await Promise.all([
      User.find({ $or: [{ name: regex }, { phone: regex }, { email: regex }] }).select("_id").lean(),
      Booking.find({ $or: [{ bookingNumber: regex }, { billNumber: regex }] }).select("_id").lean(),
      Sale.find({ billNumber: regex }).select("_id").lean(),
      CustomisationOrder.find({ billNumber: regex }).select("_id").lean(),
    ]);
    const searchOr = [
      { invoiceNumber: regex },
      { "billTo.name": regex },
      { "billTo.phone": regex },
      { customer: { $in: users.map((u) => u._id) } },
      { booking: { $in: bookings.map((b) => b._id) } },
      { sale: { $in: sales.map((x) => x._id) } },
      { customisationOrder: { $in: orders.map((o) => o._id) } },
    ];
    filter.$and = [...((filter.$and as unknown[]) ?? []), { $or: searchOr }];
    baseFilter.$and = [...((baseFilter.$and as unknown[]) ?? []), { $or: searchOr }];
  }
  if (status && status !== "all") baseFilter.status = status;
  if (type && type !== "all") {
    filter.$and = [...((filter.$and as unknown[]) ?? []), invoiceTypeFilter(type)];
  }

  const sortField = SORTABLE_FIELDS.has(sortBy) ? sortBy : "createdAt";

  const baseQuery = Invoice.find(filter)
    .populate("customer", "name email phone")
    .populate("booking", "bookingNumber")
    .populate("sale", "billNumber")
    .populate("customisationOrder", "billNumber")
    .sort({ [sortField]: sortDir });

  const [invoices, total, typeCounts] = await Promise.all([
    all ? baseQuery.lean() : baseQuery.skip((page - 1) * pageSize).limit(pageSize).lean(),
    Invoice.countDocuments(filter),
    getInvoiceTypeCounts(baseFilter),
  ]);

  // A handful of invoices predate later schema additions or were inserted
  // outside the app (bulk import) — a plain .lean() read doesn't backfill
  // schema defaults, so numeric/date fields the schema marks "required" can
  // still come back missing and crash a naive .toLocaleString()/.toISOString()
  // downstream. Normalize here the same way bookings/sales already do.
  const normalizedInvoices = invoices.map((invoice) => ({
    ...invoice,
    subtotal: invoice.subtotal ?? 0,
    discountAmount: invoice.discountAmount ?? 0,
    taxAmount: invoice.taxAmount ?? 0,
    securityDeposit: invoice.securityDeposit ?? 0,
    total: invoice.total ?? 0,
    amountPaid: invoice.amountPaid ?? 0,
    amountDue: invoice.amountDue ?? 0,
    dueDate: invoice.dueDate ?? invoice.createdAt ?? new Date(),
  }));

  return apiSuccess({
    invoices: normalizedInvoices,
    pagination: all
      ? { page: 1, pageSize: total || 1, total, totalPages: 1 }
      : { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    typeCounts,
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const input = invoiceSchema.parse(body);

    await connectToDatabase();

    if (input.booking) {
      const existing = await Invoice.findOne({
        booking: input.booking,
        deletedAt: null,
        status: { $ne: "cancelled" },
      }).lean();
      if (existing) {
        return apiError("This booking already has an active invoice", 409);
      }
    }

    const { subtotal, discountAmount, taxAmount, total } = computeInvoiceTotals(input);
    const invoiceNumber = await generateInvoiceNumber();

    const invoice = await Invoice.create({
      invoiceNumber,
      customer: input.customer,
      booking: input.booking || null,
      lineItems: input.lineItems.map((item) => ({
        ...item,
        amount: item.quantity * item.unitPrice,
      })),
      subtotal,
      discountAmount,
      taxRate: input.taxRate,
      taxAmount,
      securityDeposit: input.securityDeposit,
      total,
      amountPaid: 0,
      amountDue: total,
      status: "draft",
      dueDate: new Date(input.dueDate),
      notes: input.notes,
    });

    await recordAuditLog({
      entityType: "Invoice",
      entityId: String(invoice._id),
      action: "create",
      actor: auth.user,
      snapshot: invoice.toObject() as unknown as Record<string, unknown>,
    });

    return apiSuccess({ invoice }, 201);
  } catch (error) {
    return apiErrorFromUnknown(error);
  }
}
