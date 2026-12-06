import { Schema, model, models, type Document, type Model, type Types } from "mongoose";
import { measurementsSchema, type MeasurementValues } from "@/models/shared/measurements";

export type BookingStatus =
  | "inquiry"
  | "pending_payment"
  | "confirmed"
  | "in_use"
  | "returned"
  | "cancelled";

export type ReturnCondition = "good" | "minor_damage" | "major_damage" | "missing_items";

export const RETURN_CONDITIONS: ReturnCondition[] = [
  "good",
  "minor_damage",
  "major_damage",
  "missing_items",
];

export interface BookingItem {
  product: Types.ObjectId;
  color: string;
  size: string;
  quantity: number;
  pricePerDay: number;
  rentalFee: number;
  // Who's actually wearing this specific dress, and their measurements —
  // lets one booking cover multiple people (e.g. 5 girls, 5 dresses), each
  // tracked against their own item instead of one shared measurement set.
  wearerName?: string;
  measurements?: MeasurementValues;
}

export interface IBooking extends Document {
  _id: Types.ObjectId;
  bookingNumber: string;
  billNumber: string;
  bookingDate: Date;
  customer: Types.ObjectId;
  items: BookingItem[];
  rentalStartDate: Date;
  rentalEndDate: Date;
  eventDate: Date;
  status: BookingStatus;
  securityDeposit: number;
  totalAmount: number;
  advancePaid: number;
  // Portion of advancePaid that was collected at pickup (the "due paid").
  // advancePaid stays the running total of everything paid so all existing
  // balance math keeps working; this lets screens split it back into
  // Advance Paid (before pickup) vs Due Paid (at pickup).
  pickupPaid?: number;
  // Free text, not an enum — matches the admin-editable payment methods
  // list (Settings module "payment-methods"), so new options don't need a
  // schema change.
  advancePaymentMethod?: string;
  measurements?: MeasurementValues;
  deliveryAddress?: string;
  notes?: string;
  returnCondition?: ReturnCondition;
  returnNotes?: string;
  returnedAt?: Date | null;
  /** When the dress was handed over (status → Picked Up). */
  pickedUpAt?: Date | null;
  dryCleaningRequired?: boolean;
  stitchingRequired?: boolean;
  damageCharges?: number;
  pendingRentAmount?: number;
  // Rent given back at Return (already deducted from items' rentalFee).
  rentRefundAmount?: number;
  // Part of the advance handed back when the booking was cancelled (0 =
  // no-refund policy applied). Earnings for a cancelled booking are
  // advancePaid − cancelRefundAmount.
  cancelRefundAmount?: number;
  // Deposit on file before a rent-refund Return raised it — restored on Undo Return.
  depositBeforeRentRefund?: number | null;
  depositRefundAmount?: number;
  depositRefunded?: boolean;
  // When the remaining deposit was actually handed back — at Return, or
  // later via "Mark deposit refunded" (or the invoice's refund action).
  depositRefundedAt?: Date | null;
  finalSettlementAmount?: number;
  settledAt?: Date | null;
  // Unguessable token for the public /review/[token] page — generated the
  // first time staff sends a review request for this booking (see
  // app/api/admin/bookings/[id]/review-request/route.ts). Left unset until
  // then; a booking that never had a review requested has no token at all.
  reviewToken?: string;
  reviewRequestedAt?: Date | null;
  // Set once the "booking confirmed" WhatsApp (with the invoice PDF) has
  // been sent, so re-syncing the invoice never messages the customer twice.
  confirmationNotifiedAt?: Date | null;
  deletedAt?: Date | null;
  // When the booking last entered its current status — set on creation and
  // bumped on every status change (confirm, pickup, return, cancel, undo).
  // Drives the admin list's default "latest activity" ordering, so a booking
  // that just moved stage rises to the top. Kept separate from updatedAt,
  // which also changes on unrelated edits (notes, reminders, review links).
  statusUpdatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const bookingItemSchema = new Schema<BookingItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true, index: true },
    color: { type: String, trim: true, default: "" },
    size: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, default: 1 },
    pricePerDay: { type: Number, required: true, min: 0 },
    rentalFee: { type: Number, required: true, min: 0 },
    wearerName: { type: String, trim: true },
    measurements: { type: measurementsSchema, default: undefined },
  },
  { _id: false }
);

const bookingSchema = new Schema<IBooking>(
  {
    bookingNumber: { type: String, required: true, unique: true, index: true },
    // Manual/physical bill reference number, kept separate from the
    // system-generated bookingNumber above. Required + unique — staff enter
    // it (pre-filled with a suggested sequential number, see
    // suggestNextBillNumber()) and duplicates are rejected. Sparse so the
    // unique index doesn't choke on any legacy bookings saved before this
    // field became mandatory.
    // Unique among bookings NOT in Trash only (see the partial index below),
    // so staff can re-create a booking with the same bill number after
    // moving the old one to Trash, without deleting it permanently.
    billNumber: { type: String, required: true, trim: true },
    bookingDate: { type: Date, required: true, default: Date.now, index: true },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    items: {
      type: [bookingItemSchema],
      required: true,
      validate: {
        validator: (items: BookingItem[]) => items.length > 0,
        message: "A booking requires at least one item.",
      },
    },
    rentalStartDate: { type: Date, required: true, index: true },
    rentalEndDate: { type: Date, required: true, index: true },
    eventDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ["inquiry", "pending_payment", "confirmed", "in_use", "returned", "cancelled"],
      default: "inquiry",
      index: true,
    },
    securityDeposit: { type: Number, required: true, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    advancePaid: { type: Number, required: true, min: 0, default: 0 },
    pickupPaid: { type: Number, min: 0, default: 0 },
    advancePaymentMethod: { type: String, trim: true },
    measurements: { type: measurementsSchema, default: undefined },
    deliveryAddress: { type: String, trim: true },
    notes: { type: String },
    returnCondition: { type: String, enum: RETURN_CONDITIONS },
    returnNotes: { type: String },
    returnedAt: { type: Date, default: null, index: true },
    pickedUpAt: { type: Date, default: null, index: true },
    dryCleaningRequired: { type: Boolean, default: false },
    stitchingRequired: { type: Boolean, default: false },
    damageCharges: { type: Number, min: 0, default: 0 },
    pendingRentAmount: { type: Number, min: 0, default: 0 },
    rentRefundAmount: { type: Number, min: 0, default: 0 },
    cancelRefundAmount: { type: Number, min: 0, default: 0 },
    depositBeforeRentRefund: { type: Number, min: 0, default: null },
    depositRefundAmount: { type: Number, min: 0, default: 0 },
    depositRefunded: { type: Boolean, default: false },
    depositRefundedAt: { type: Date, default: null },
    finalSettlementAmount: { type: Number, default: 0 },
    settledAt: { type: Date, default: null },
    reviewToken: { type: String, trim: true, unique: true, sparse: true },
    reviewRequestedAt: { type: Date, default: null },
    confirmationNotifiedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null, index: true },
    statusUpdatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

bookingSchema.index({ createdAt: -1 });
bookingSchema.index({ statusUpdatedAt: -1, createdAt: -1 });
bookingSchema.index({ status: 1, rentalEndDate: 1 });
// Bill numbers are unique among live bookings only. A trashed booking keeps
// its bill number but no longer blocks a new booking from using it. The old
// global unique index (billNumber_1) must be dropped once in each database:
// `npm run fix:booking-bill-index -- --apply`.
bookingSchema.index(
  { billNumber: 1 },
  {
    name: "billNumber_active_unique",
    unique: true,
    partialFilterExpression: { deletedAt: { $type: "null" }, billNumber: { $type: "string" } },
  }
);

export const Booking: Model<IBooking> =
  models.Booking ?? model<IBooking>("Booking", bookingSchema);
