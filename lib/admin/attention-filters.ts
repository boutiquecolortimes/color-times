/**
 * Filters behind the dashboard's "Needs Attention" cards. Each card links to
 * its list with ?attention=<key>, and the list API applies the same rule the
 * dashboard counted with (lib/admin/dashboard-stats.ts uses these too), so
 * the number on the card and the rows in the list always match.
 * Framework-free: the list clients import the labels from here.
 */

export const BOOKING_ATTENTION_LABELS = {
  returns_due_today: "Returns due today",
  returns_overdue: "Returns overdue: picked up, return date has passed",
  pickups_today: "Pickups today",
  pickups_overdue: "Pickups overdue: confirmed, pickup date has passed but not picked up",
  pickups_tomorrow: "Pickups tomorrow",
  pickups_today_tomorrow: "Upcoming pickups: today and tomorrow, not yet picked up",
  pickups_upcoming: "Upcoming pickups: next 7 days (from tomorrow)",
  returns_tomorrow: "Returns due tomorrow",
  returns_upcoming: "Upcoming returns: next 7 days (from tomorrow)",
} as const;
export type BookingAttention = keyof typeof BOOKING_ATTENTION_LABELS;

/**
 * The Bookings page's "Pickup / Return" quick filter, in menu order, with
 * short labels. Pickup filters sort by pickup date, return filters by
 * return date — nearest first.
 */
export const BOOKING_QUICK_FILTERS: {
  value: BookingAttention;
  label: string;
  sortBy: "rentalStartDate" | "rentalEndDate";
}[] = [
  { value: "pickups_today", label: "Pickups today", sortBy: "rentalStartDate" },
  { value: "pickups_tomorrow", label: "Pickups tomorrow", sortBy: "rentalStartDate" },
  { value: "pickups_today_tomorrow", label: "Upcoming pickups (today + tomorrow)", sortBy: "rentalStartDate" },
  { value: "pickups_upcoming", label: "Upcoming pickups (7 days)", sortBy: "rentalStartDate" },
  { value: "pickups_overdue", label: "Pickups overdue", sortBy: "rentalStartDate" },
  { value: "returns_due_today", label: "Returns today", sortBy: "rentalEndDate" },
  { value: "returns_tomorrow", label: "Returns tomorrow", sortBy: "rentalEndDate" },
  { value: "returns_upcoming", label: "Upcoming returns (7 days)", sortBy: "rentalEndDate" },
  { value: "returns_overdue", label: "Returns overdue", sortBy: "rentalEndDate" },
];

export const INVOICE_ATTENTION_LABELS = {
  overdue: "Overdue invoices: past their due date with money still owed",
} as const;
export type InvoiceAttention = keyof typeof INVOICE_ATTENTION_LABELS;

export const PRODUCT_ATTENTION_LABELS = {
  low_stock: "Low stock: at or below the reorder threshold",
} as const;
export type ProductAttention = keyof typeof PRODUCT_ATTENTION_LABELS;

export function isBookingAttention(value: string | null | undefined): value is BookingAttention {
  return Boolean(value && value in BOOKING_ATTENTION_LABELS);
}
export function isInvoiceAttention(value: string | null | undefined): value is InvoiceAttention {
  return Boolean(value && value in INVOICE_ATTENTION_LABELS);
}
export function isProductAttention(value: string | null | undefined): value is ProductAttention {
  return Boolean(value && value in PRODUCT_ATTENTION_LABELS);
}

// The boutique runs on India time (UTC+5:30, no daylight saving).
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Today's India date as a [start, end) window for the booking date fields.
 * Rental dates come from date-only inputs ("2026-12-05" → midnight UTC), so
 * the window is that India calendar date at midnight UTC. Using the server's
 * own clock (UTC on Vercel) would put the day boundary at 5:30 AM IST.
 */
export function todayBounds(now: Date = new Date()): { start: Date; end: Date } {
  const india = new Date(now.getTime() + IST_OFFSET_MS);
  const start = new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate()));
  const end = new Date(start.getTime() + DAY_MS);
  return { start, end };
}

export function bookingAttentionFilter(key: BookingAttention, now: Date = new Date()): Record<string, unknown> {
  const { start, end } = todayBounds(now);
  switch (key) {
    // Overdue only once the date has fully passed: a return (or pickup) due
    // on the 5th is "today" on the 5th and overdue from the 6th.
    case "returns_overdue":
      return { status: "in_use", rentalEndDate: { $lt: start } };
    case "pickups_overdue":
      return { status: "confirmed", rentalStartDate: { $lt: start } };
    case "pickups_today":
      return { status: { $ne: "cancelled" }, rentalStartDate: { $gte: start, $lt: end } };
    case "returns_due_today":
      return { status: { $ne: "cancelled" }, rentalEndDate: { $gte: start, $lt: end } };
    // Still to be picked up / still out — already-collected or closed
    // bookings don't need any action, so they're left out.
    case "pickups_tomorrow":
      return {
        status: { $nin: ["cancelled", "in_use", "returned"] },
        rentalStartDate: { $gte: end, $lt: new Date(end.getTime() + DAY_MS) },
      };
    case "pickups_today_tomorrow":
      return {
        status: { $nin: ["cancelled", "in_use", "returned"] },
        rentalStartDate: { $gte: start, $lt: new Date(end.getTime() + DAY_MS) },
      };
    case "pickups_upcoming":
      return {
        status: { $nin: ["cancelled", "in_use", "returned"] },
        rentalStartDate: { $gte: end, $lt: new Date(end.getTime() + 7 * DAY_MS) },
      };
    case "returns_tomorrow":
      return {
        status: { $nin: ["cancelled", "returned"] },
        rentalEndDate: { $gte: end, $lt: new Date(end.getTime() + DAY_MS) },
      };
    case "returns_upcoming":
      return {
        status: { $nin: ["cancelled", "returned"] },
        rentalEndDate: { $gte: end, $lt: new Date(end.getTime() + 7 * DAY_MS) },
      };
  }
}

export function invoiceAttentionFilter(key: InvoiceAttention, now: Date = new Date()): Record<string, unknown> {
  switch (key) {
    case "overdue":
      return { status: { $in: ["sent", "partially_paid"] }, dueDate: { $lt: now } };
  }
}
