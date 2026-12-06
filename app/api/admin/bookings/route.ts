import { NextRequest } from "next/server";
import { connectToDatabase } from "@/lib/db/connect";
import { Booking } from "@/models/Booking";
import { Product } from "@/models/Product";
import { User } from "@/models/User";
import { bookingCreateSchema } from "@/lib/validations/booking";
import { generateBookingNumber } from "@/lib/admin/booking-number";
import { findBookingConflicts } from "@/lib/admin/booking-availability";
import { requireApiRole } from "@/lib/api/require-role";
import { ADMIN_ROLES } from "@/lib/auth/roles";
import { recordAuditLog } from "@/lib/audit/log";
import { apiSuccess, apiError, apiErrorFromUnknown } from "@/lib/api/response";
import { escapeRegex } from "@/lib/utils";
import { getBookingsSummary } from "@/lib/admin/bookings-summary";
import { bookingAttentionFilter, isBookingAttention } from "@/lib/admin/attention-filters";
import { ensureBookingStatusUpdatedAt } from "@/lib/admin/booking-activity-backfill";
import { securityIncludingExcess } from "@/lib/admin/booking-status";
import { parsePageSize } from "@/lib/admin/page-size";

export async function GET(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  await connectToDatabase();
  await ensureBookingStatusUpdatedAt();

  const searchParams = request.nextUrl.searchParams;
  const all = searchParams.get("all") === "true";
  const page = Math.max(1, Number(searchParams.get("page") ?? "1"));
  const pageSize = parsePageSize(searchParams.get("pageSize"), 200);
  const status = searchParams.get("status");
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const search = searchParams.get("search")?.trim();
  // Defaults to latest activity first (newest created or most recently
  // status-changed) when the caller doesn't specify — matches the admin
  // list's own default (see bookings-client.tsx).
  const sortBy = searchParams.get("sortBy") || "latestActivity";
  const sortDir = searchParams.get("sortDir") === "asc" ? 1 : -1;
  // "view" (trash/active) is intentionally separate from "status" above —
  // status is the booking lifecycle (inquiry/confirmed/...), this is purely
  // whether the booking has been moved to Trash.
  const view = searchParams.get("view") === "trash" ? "trash" : "active";

  const filter: Record<string, unknown> = {
    deletedAt: view === "trash" ? { $ne: null } : null,
  };
  // "new" is a virtual tab collapsing the two pre-confirmation statuses —
  // there's no single stored value for it.
  if (status === "new") {
    filter.status = { $in: ["inquiry", "pending_payment"] };
  } else if (status && status !== "all") {
    filter.status = status;
  }
  // "From" is the pickup date and "To" is the return date: a booking matches
  // when it's picked up on/after From and returned on/before To. (This used
  // to match any booking whose rental merely overlapped the window, so a
  // dress picked up weeks earlier still showed up — and in the Excel export.)
  // Either side works alone too. Dates are date-only ("2026-12-05" → midnight
  // UTC, the same way rental dates are stored); To covers that whole day.
  if (from) {
    filter.rentalStartDate = { $gte: new Date(from) };
  }
  if (to) {
    filter.rentalEndDate = { $lt: new Date(new Date(to).getTime() + 24 * 60 * 60 * 1000) };
  }
  // Dashboard "Needs Attention" cards (?attention=returns_overdue, …).
  const attention = searchParams.get("attention");
  if (isBookingAttention(attention)) {
    filter.$and = [bookingAttentionFilter(attention)];
  }
  if (search) {
    // Matches booking/bill number directly, plus customer name/email/phone
    // and dress name/code via id lookups — one box searches everything.
    const regex = new RegExp(escapeRegex(search), "i");
    const [matchingCustomers, matchingProducts] = await Promise.all([
      User.find({ $or: [{ name: regex }, { email: regex }, { phone: regex }] })
        .select("_id")
        .lean(),
      Product.find({ $or: [{ name: regex }, { sku: regex }] })
        .select("_id")
        .lean(),
    ]);
    filter.$or = [
      { bookingNumber: regex },
      { billNumber: regex },
      { customer: { $in: matchingCustomers.map((c) => c._id) } },
      { "items.product": { $in: matchingProducts.map((p) => p._id) } },
    ];
  }

  const SORTABLE_FIELDS: Record<string, string> = {
    bookingNumber: "bookingNumber",
    billNumber: "billNumber",
    bookingDate: "bookingDate",
    rentalStartDate: "rentalStartDate",
    rentalEndDate: "rentalEndDate",
    totalAmount: "totalAmount",
    securityDeposit: "securityDeposit",
    advancePaid: "advancePaid",
    status: "status",
    createdAt: "createdAt",
    deletedAt: "deletedAt",
    latestActivity: "statusUpdatedAt",
  };
  const sortField = SORTABLE_FIELDS[sortBy] ?? "statusUpdatedAt";

  // bookingDate is a date-only value (midnight), so many bookings tie on it —
  // break ties by creation time (then _id) so the newest always comes first
  // and pagination stays stable.
  const baseQuery = Booking.find(filter)
    .populate("customer", "name email phone")
    .populate("items.product", "name images sku")
    .sort({ [sortField]: sortDir, createdAt: -1, _id: -1 });

  // Tab counts (and the earnings summary) ignore the "status" filter itself
  // so every tab can show its own count regardless of which one is active —
  // they still respect search/date/trash-view filters.
  const countFilter: Record<string, unknown> = { ...filter };
  delete countFilter.status;

  const [bookings, total, summaryAgg, statusAgg] = await Promise.all([
    all ? baseQuery.lean() : baseQuery.skip((page - 1) * pageSize).limit(pageSize).lean(),
    Booking.countDocuments(filter),
    // Earnings summary is computed over every booking matching the current
    // filter (not just the current page) so it reflects the store's real
    // totals, not just what's visible in the table.
    getBookingsSummary(filter),
    Booking.aggregate([
      { $match: countFilter },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  // Deposit held isn't counted as due (see lib/admin/bookings-summary.ts).
  const summary = summaryAgg;

  const rawStatusCounts: Record<string, number> = {};
  for (const row of statusAgg as { _id: string; count: number }[]) {
    rawStatusCounts[row._id] = row.count;
  }
  const statusCounts = {
    all: Object.values(rawStatusCounts).reduce((sum, count) => sum + count, 0),
    new: (rawStatusCounts.inquiry ?? 0) + (rawStatusCounts.pending_payment ?? 0),
    confirmed: rawStatusCounts.confirmed ?? 0,
    in_use: rawStatusCounts.in_use ?? 0,
    returned: rawStatusCounts.returned ?? 0,
    cancelled: rawStatusCounts.cancelled ?? 0,
  };

  // Older bookings predate the bookingDate/advancePaid fields, so a plain
  // .lean() read can leave them missing on the stored document — normalize
  // here instead of letting every consumer guess.
  const normalizedBookings = bookings.map((booking) => ({
    ...booking,
    bookingDate: booking.bookingDate ?? booking.createdAt ?? new Date(),
    advancePaid: booking.advancePaid ?? 0,
  }));

  return apiSuccess({
    bookings: normalizedBookings,
    pagination: all
      ? { page: 1, pageSize: total || 1, total, totalPages: 1 }
      : { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    summary,
    statusCounts,
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const auth = await requireApiRole(ADMIN_ROLES);
  if ("error" in auth) return auth.error;

  try {
    const body = await request.json();
    const input = bookingCreateSchema.parse(body);

    await connectToDatabase();

    // Bill numbers are required and must be unique — the client is bulk-
    // importing ~880 historical bookings, so this guards against a manually
    // typed number colliding with an existing record.
    const duplicateBill = await Booking.findOne({ billNumber: input.billNumber, deletedAt: null })
      .select("bookingNumber")
      .lean();
    if (duplicateBill) {
      return apiError(
        `Bill number ${input.billNumber} is already used by booking ${duplicateBill.bookingNumber}`,
        409
      );
    }

    const rentalStartDate = new Date(input.rentalStartDate);
    const rentalEndDate = new Date(input.rentalEndDate);

    const items = [];

    for (const inputItem of input.items) {
      const product = await Product.findById(inputItem.product).lean();
      if (!product) {
        return apiError("One of the selected dresses could not be found", 404);
      }

      const conflicts = await findBookingConflicts(inputItem.product, rentalStartDate, rentalEndDate);
      if (conflicts.length > 0) {
        const conflict = conflicts[0];
        return apiError(
          `${product.name} is already booked (${conflict.bookingNumber}) from ${conflict.rentalStartDate.toDateString()} to ${conflict.rentalEndDate.toDateString()}`,
          409
        );
      }

      // Size/quantity aren't collected in the booking form — one unit of the
      // product's first listed size. Color and rent are editable per line in
      // the form and fall back to the product's own values when omitted.
      const quantity = 1;
      const size = product.variants[0]?.size ?? "Custom";
      const color = inputItem.color || product.color;
      const pricePerDay = inputItem.pricePerDay ?? product.rentalPricePerDay;
      // Flat rent for the whole booking — not multiplied by rental days.
      const rentalFee = pricePerDay * quantity;

      items.push({
        product: inputItem.product,
        color,
        size,
        quantity,
        pricePerDay,
        rentalFee,
        wearerName: inputItem.wearerName || undefined,
        measurements: inputItem.measurements,
      });
    }

    // Security deposit is no longer collected at booking time — it's set
    // later, at Pickup, when the dress actually changes hands (see
    // pickup-booking-dialog.tsx and the "confirmed"/"in_use" transitions in
    // app/api/admin/bookings/[id]/route.ts). `input.securityDeposit` is kept
    // here only so a bulk historical import can still set one directly.
    // Anything paid upfront beyond the rent is held as security (e.g. rent
    // ₹1,700, paid ₹2,000 → ₹300 security) so it shows on the booking and is
    // refunded at Return instead of silently vanishing into "advance".
    const rentTotal = items.reduce((sum, item) => sum + item.rentalFee, 0);
    const securityDeposit = securityIncludingExcess(
      rentTotal,
      input.advancePaid ?? 0,
      input.securityDeposit ?? 0
    );
    const totalAmount = rentTotal + securityDeposit;
    const bookingNumber = await generateBookingNumber();

    const booking = await Booking.create({
      bookingNumber,
      billNumber: input.billNumber,
      bookingDate: new Date(input.bookingDate),
      customer: input.customer,
      items,
      rentalStartDate,
      rentalEndDate,
      // No longer collected in the form — defaults to the pickup date.
      eventDate: input.eventDate ? new Date(input.eventDate) : rentalStartDate,
      // Any advance received means the customer has committed — skip the
      // "inquiry" stage and go straight to Confirmed instead of making
      // staff manually flip it after every booking with a deposit.
      status: (input.advancePaid ?? 0) > 0 ? "confirmed" : "inquiry",
      securityDeposit,
      totalAmount,
      advancePaid: input.advancePaid ?? 0,
      advancePaymentMethod: input.advancePaymentMethod || undefined,
      measurements: input.measurements,
      deliveryAddress: input.deliveryAddress,
      notes: input.notes || undefined,
    });

    await recordAuditLog({
      entityType: "Booking",
      entityId: String(booking._id),
      action: "create",
      actor: auth.user,
      snapshot: booking.toObject() as unknown as Record<string, unknown>,
    });

    const populated = await Booking.findById(booking._id)
      .populate("customer", "name email phone")
      .populate("items.product", "name images")
      .lean();

    return apiSuccess({ booking: populated }, 201);
  } catch (error) {
    return apiErrorFromUnknown(error);
  }
}
