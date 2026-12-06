import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth/session";
import { SETTINGS_ROLES } from "@/lib/auth/roles";
import { connectToDatabase } from "@/lib/db/connect";
import { Booking } from "@/models/Booking";
import { getBookingsSummary } from "@/lib/admin/bookings-summary";
import { ensureBookingStatusUpdatedAt } from "@/lib/admin/booking-activity-backfill";
import "@/models/User";
import "@/models/Product";
import { BookingsClient } from "@/components/admin/bookings-client";
import { DEFAULT_PAGE_SIZE } from "@/lib/admin/page-size";

export const metadata: Metadata = { title: "Bookings" };

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

export default async function AdminBookingsPage() {
  const currentUser = await getCurrentUser();
  const canManageSettings = Boolean(currentUser && SETTINGS_ROLES.includes(currentUser.role));

  await connectToDatabase();
  await ensureBookingStatusUpdatedAt();

  const [bookings, total, summaryAgg, statusAgg] = await Promise.all([
    // Matches the client's default sort (latest activity first — newest
    // created or most recently status-changed) so the server-rendered first
    // page doesn't flash a different order before the client takes over.
    Booking.find({ deletedAt: null })
      .populate("customer", "name email phone")
      .populate("items.product", "name images")
      .sort({ statusUpdatedAt: -1, createdAt: -1, _id: -1 })
      .limit(PAGE_SIZE)
      .lean(),
    Booking.countDocuments({ deletedAt: null }),
    getBookingsSummary({ deletedAt: null }),
    Booking.aggregate([
      { $match: { deletedAt: null } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const initialBookings = bookings.map((booking) => ({
    _id: String(booking._id),
    bookingNumber: booking.bookingNumber,
    billNumber: booking.billNumber,
    // Older bookings (created before bookingDate existed on the schema) don't
    // have this field stored on the document — .lean() reads don't backfill
    // schema defaults, so fall back to when the booking record was created.
    bookingDate: (booking.bookingDate ?? booking.createdAt ?? new Date()).toISOString(),
    status: booking.status,
    rentalStartDate: booking.rentalStartDate.toISOString(),
    rentalEndDate: booking.rentalEndDate.toISOString(),
    totalAmount: booking.totalAmount,
    securityDeposit: booking.securityDeposit,
    advancePaid: booking.advancePaid ?? 0,
    pickupPaid: booking.pickupPaid ?? 0,
    damageCharges: booking.damageCharges ?? 0,
    depositRefundAmount: booking.depositRefundAmount ?? 0,
    depositRefunded: booking.depositRefunded ?? false,
    depositRefundedAt: booking.depositRefundedAt ? booking.depositRefundedAt.toISOString() : null,
    customer: booking.customer
      ? {
          name: (booking.customer as unknown as { name: string }).name,
          email: (booking.customer as unknown as { email: string }).email,
          phone: (booking.customer as unknown as { phone?: string }).phone,
        }
      : null,
    items: booking.items.map((item) => ({
      product: item.product
        ? { name: (item.product as unknown as { name: string }).name }
        : null,
    })),
  }));


  const rawStatusCounts: Record<string, number> = {};
  for (const row of statusAgg as { _id: string; count: number }[]) {
    rawStatusCounts[row._id] = row.count;
  }

  return (
    <BookingsClient
      initialBookings={initialBookings}
      initialPagination={{
        page: 1,
        pageSize: PAGE_SIZE,
        total,
        totalPages: Math.ceil(total / PAGE_SIZE),
      }}
      initialSummary={summaryAgg}
      initialStatusCounts={{
        all: Object.values(rawStatusCounts).reduce((sum, count) => sum + count, 0),
        new: (rawStatusCounts.inquiry ?? 0) + (rawStatusCounts.pending_payment ?? 0),
        confirmed: rawStatusCounts.confirmed ?? 0,
        in_use: rawStatusCounts.in_use ?? 0,
        returned: rawStatusCounts.returned ?? 0,
        cancelled: rawStatusCounts.cancelled ?? 0,
      }}
      canManageSettings={canManageSettings}
    />
  );
}
