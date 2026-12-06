import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { CustomisationOrder } from "@/models/CustomisationOrder";
import {
  customisationOrderSchema,
  computeCustomisationDue,
} from "@/lib/validations/customisation-order";
import { requireApiRole } from "@/lib/api/require-role";
import { ADMIN_ROLES } from "@/lib/auth/roles";
import { recordAuditLog } from "@/lib/audit/log";
import { syncOrderInvoiceSafely } from "@/lib/admin/order-invoices";
import { apiSuccess, apiError, apiErrorFromUnknown } from "@/lib/api/response";
import { escapeRegex } from "@/lib/utils";
import { getCustomisationListSummary } from "@/lib/admin/list-summaries";
import { parsePageSize } from "@/lib/admin/page-size";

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
  const sortBy = searchParams.get("sortBy");
  const sortDir = searchParams.get("sortDir") === "asc" ? 1 : -1;
  const SORTABLE_FIELDS: Record<string, string> = {
    billNumber: "billNumber",
    customerName: "customerName",
    totalAmount: "totalAmount",
    dueAmount: "dueAmount",
    orderDate: "orderDate",
    status: "status",
    stitchingType: "stitchingType",
    advancePayment: "advancePayment",
  };
  const sort = sortBy && SORTABLE_FIELDS[sortBy]
    ? { [SORTABLE_FIELDS[sortBy]]: sortDir as 1 | -1 }
    : { createdAt: -1 as const };

  const search = searchParams.get("search")?.trim();
  const from = searchParams.get("from");
  const to = searchParams.get("to");

  const baseFilter: Record<string, unknown> =
    view === "trash" ? { deletedAt: { $ne: null } } : { deletedAt: null };
  if (from || to) {
    const range: Record<string, Date> = {};
    if (from) range.$gte = new Date(from);
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      range.$lte = end;
    }
    baseFilter.orderDate = range;
  }
  if (search) {
    // One box searches bill no., customer name/phone, stitching type and
    // detail — same idea as the Bookings search.
    const regex = new RegExp(escapeRegex(search), "i");
    baseFilter.$or = [
      { billNumber: regex },
      { customerName: regex },
      { customerPhone: regex },
      { stitchingType: regex },
      { detail: regex },
    ];
  }

  const filter: Record<string, unknown> = { ...baseFilter };
  if (status && status !== "all") filter.status = status;

  const baseQuery = CustomisationOrder.find(filter).sort(sort);

  const [orders, total, listSummary] = await Promise.all([
    all ? baseQuery.lean() : baseQuery.skip((page - 1) * pageSize).limit(pageSize).lean(),
    CustomisationOrder.countDocuments(filter),
    getCustomisationListSummary(baseFilter, filter),
  ]);

  return apiSuccess({
    orders,
    pagination: all
      ? { page: 1, pageSize: total || 1, total, totalPages: 1 }
      : { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    ...listSummary,
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const input = customisationOrderSchema.parse(body);

    await connectToDatabase();

    // Bill number is staff-entered (pre-filled with a suggested next
    // number, see nextSharedBillNumber()) but stays editable — same as
    // Booking and Sale — so it must be required and unique, guarded the
    // same way.
    const duplicateBill = await CustomisationOrder.findOne({
      billNumber: input.billNumber,
      deletedAt: null,
    })
      .select("_id")
      .lean();
    if (duplicateBill) {
      return apiError(
        `Bill number ${input.billNumber} is already used by another customisation order`,
        409
      );
    }

    const dueAmount = computeCustomisationDue(input);

    const order = await CustomisationOrder.create({
      billNumber: input.billNumber,
      orderDate: new Date(input.orderDate),
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerAddress: input.customerAddress,
      customer: input.customer || undefined,
      stitchingType: input.stitchingType,
      detail: input.detail,
      measurements: input.measurements ?? {},
      totalAmount: input.totalAmount,
      advancePayment: input.advancePayment,
      dueAmount,
      notes: input.notes,
      status: "pending",
    });

    await recordAuditLog({
      entityType: "CustomisationOrder",
      entityId: String(order._id),
      action: "create",
      actor: auth.user,
      snapshot: order.toObject() as unknown as Record<string, unknown>,
    });

    await syncOrderInvoiceSafely("customisation", String(order._id), auth.user, "order_created");

    return apiSuccess({ order }, 201);
  } catch (error) {
    return apiErrorFromUnknown(error);
  }
}
