"use client";

import { useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bell, FileText, Loader2, Pencil, Printer, Sparkles, Star, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonLink } from "@/components/ui/button-link";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BookingStatusBadge, STATUS_LABELS } from "@/components/admin/booking-status-badge";
import { ReturnBookingDialog } from "@/components/admin/return-booking-dialog";
import { ConfirmBookingDialog } from "@/components/admin/confirm-booking-dialog";
import { PickupBookingDialog } from "@/components/admin/pickup-booking-dialog";
import { CancelBookingDialog } from "@/components/admin/cancel-booking-dialog";
import { AuditLogList } from "@/components/admin/audit-log-list";
import { UndoReturnDialog } from "@/components/admin/undo-return-dialog";
import { ImagePreviewDialog } from "@/components/admin/image-preview-dialog";
import {
  ServiceOrderFormDialog,
  type ServiceOrderInitialValues,
} from "@/components/admin/service-order-form-dialog";
import { useCanEdit } from "@/components/admin/current-user-context";
import { cn, formatDate, isWalkinEmail } from "@/lib/utils";
import {
  bookingDepositUsed,
  bookingPaidBreakdown,
  bookingRemainingDue,
} from "@/lib/admin/booking-status";
import type { BookingStatus, ReturnCondition } from "@/models/Booking";

const REMINDABLE_STATUSES: BookingStatus[] = ["inquiry", "confirmed", "in_use"];

// "pending_payment" is dropped from the picker — it was never set
// automatically anywhere and just added a confusing extra option. Still
// recognized by the schema/badge for any pre-existing booking that has it.
const STATUS_OPTIONS: BookingStatus[] = [
  "inquiry",
  "confirmed",
  "in_use",
  "returned",
  "cancelled",
];

const RETURN_CONDITION_LABELS: Record<ReturnCondition, string> = {
  good: "Good — no issues",
  minor_damage: "Minor damage",
  major_damage: "Major damage",
  missing_items: "Missing items",
};

interface BookingItemDetail {
  product: { _id: string; name: string; images: string[]; sku: string } | null;
  size: string;
  quantity: number;
  pricePerDay: number;
  rentalFee: number;
  wearerName?: string;
  measurements?: {
    upperChest?: string;
    lowerChest?: string;
    sleeveLength?: string;
    armhole?: string;
    other?: string;
  };
}

interface BookingDetail {
  _id: string;
  bookingNumber: string;
  billNumber?: string;
  bookingDate: string;
  status: BookingStatus;
  customer: { name: string; email: string; phone?: string } | null;
  items: BookingItemDetail[];
  rentalStartDate: string;
  rentalEndDate: string;
  eventDate: string;
  securityDeposit: number;
  totalAmount: number;
  advancePaid?: number;
  pickupPaid?: number;
  advancePaymentMethod?: string;
  deliveryAddress?: string;
  notes?: string;
  returnCondition?: ReturnCondition;
  returnNotes?: string;
  returnedAt?: string | null;
  dryCleaningRequired?: boolean;
  stitchingRequired?: boolean;
  damageCharges?: number;
  rentRefundAmount?: number;
  pendingRentAmount?: number;
  depositRefunded?: boolean;
  depositRefundedAt?: string | null;
  depositRefundAmount?: number;
  cancelRefundAmount?: number;
  finalSettlementAmount?: number;
  // Public /review/[token] link state — reviewToken is only ever generated
  // by the "Request Review" action below, so an older or never-requested
  // booking simply has neither field set.
  reviewToken?: string;
  reviewRequestedAt?: string | null;
  createdAt: string;
}

interface InvoiceSummary {
  _id: string;
  invoiceNumber: string;
  status: string;
  total: number;
  amountDue: number;
}

interface ReviewSummary {
  _id: string;
  customerName: string;
  rating: number;
  comment?: string;
  images: string[];
  createdAt: string;
}

function formatCurrency(value: number): string {
  return `₹${value.toLocaleString("en-IN")}`;
}

async function fetchBooking(id: string): Promise<BookingDetail> {
  const res = await fetch(`/api/admin/bookings/${id}`);
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json.data.booking;
}

export function BookingDetailClient({
  initialBooking,
  invoice,
  review,
}: {
  initialBooking: BookingDetail;
  invoice?: InvoiceSummary | null;
  review?: ReviewSummary | null;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const canEdit = useCanEdit();
  const [undoReturnOpen, setUndoReturnOpen] = useState(false);
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [pickupDialogOpen, setPickupDialogOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [dryCleanValues, setDryCleanValues] = useState<ServiceOrderInitialValues | null>(null);
  const [dryCleanDialogOpen, setDryCleanDialogOpen] = useState(false);
  const [previewItemIndex, setPreviewItemIndex] = useState<number | null>(null);
  const [previewImageIndex, setPreviewImageIndex] = useState(-1);
  const [reviewPreviewIndex, setReviewPreviewIndex] = useState(-1);

  const { data: booking = initialBooking } = useQuery({
    queryKey: ["admin", "booking", initialBooking._id],
    queryFn: () => fetchBooking(initialBooking._id),
    initialData: initialBooking,
  });

  const updateStatusMutation = useMutation({
    mutationFn: async (
      next: BookingStatus | { status: BookingStatus; cancelRefundAmount?: number }
    ) => {
      const body = typeof next === "string" ? { status: next } : next;
      const res = await fetch(`/api/admin/bookings/${booking._id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data.booking;
    },
    onSuccess: () => {
      toast.success("Booking status updated");
      queryClient.invalidateQueries({ queryKey: ["admin", "booking", booking._id] });
      queryClient.invalidateQueries({ queryKey: ["admin", "bookings"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remindMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/bookings/${booking._id}/remind`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data;
    },
    onSuccess: () => toast.success("Reminder sent"),
    onError: (error: Error) => toast.error(error.message),
  });

  // Generates (or reuses) the booking's review token, then either opens
  // WhatsApp with the link pre-filled (wa.me deep-link — no Meta template
  // approval needed) or falls back to copying the link when the customer
  // has no phone number on file.
  const reviewRequestMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/bookings/${booking._id}/review-request`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data as { reviewUrl: string; whatsappUrl: string | null };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "booking", booking._id] });
      if (data.whatsappUrl) {
        window.open(data.whatsappUrl, "_blank", "noopener,noreferrer");
        toast.success("Opening WhatsApp to send the review link");
      } else {
        navigator.clipboard?.writeText(data.reviewUrl).catch(() => {});
        toast.success("Review link copied — no phone number on file to open WhatsApp with");
      }
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // For deposits handed back after the Return step (the refund box was left
  // unticked then) — takes it out of "Security Held" and records the date.
  const refundDepositMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/bookings/${booking._id}/refund-deposit`, { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data.booking;
    },
    onSuccess: () => {
      toast.success("Deposit marked as refunded");
      queryClient.invalidateQueries({ queryKey: ["admin", "booking", booking._id] });
      queryClient.invalidateQueries({ queryKey: ["admin", "bookings"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // Covers bookings that never went through the Confirm dialog's invoice
  // step — e.g. created directly with an advance payment, which jumps
  // status straight to "confirmed" without generating one. Safe to call
  // any time there's no active invoice yet; the endpoint also resyncs an
  // existing one, so it doubles as a manual "fix it" action.
  const generateInvoiceMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/invoices/from-booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId: booking._id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data.invoice as { _id: string };
    },
    onSuccess: (invoice) => {
      toast.success("Invoice generated");
      queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sales"] });
      router.push(`/admin/invoices/${invoice._id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const previewItem = previewItemIndex !== null ? booking.items[previewItemIndex] : null;
  const previewImages = previewItem?.product?.images ?? [];

  function openImagePreview(itemIndex: number) {
    if (!booking.items[itemIndex]?.product?.images?.length) return;
    setPreviewItemIndex(itemIndex);
    setPreviewImageIndex(0);
  }

  // The security deposit is almost always collected and held separately
  // from rent — showing it as part of "Due" reads as money the customer
  // still owes, when it's actually just sitting with the business pending
  // the dress's return. Same split used on invoices: rent due on its own,
  // deposit shown as held (never due), and 0 once it's been refunded back.
  const rentTotal = Math.max(0, booking.totalAmount - booking.securityDeposit);
  // Once returned, unpaid rent/damage is first taken from the deposit —
  // same rule as the invoice and the Bookings list.
  const rentDue = bookingRemainingDue(booking);
  const depositUsed = bookingDepositUsed(booking);
  // advancePaid is the running total of everything paid on the booking;
  // pickupPaid is the part collected at pickup. Split it back out so the
  // billing card reads Advance Paid (before pickup) and Due Paid (at pickup).
  const { advance: advanceOnly, duePaid } = bookingPaidBreakdown(booking);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-heading text-2xl">{booking.bookingNumber}</h1>
            <BookingStatusBadge status={booking.status} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Created {formatDate(booking.createdAt)}
            {booking.billNumber && ` · Bill #${booking.billNumber}`}
          </p>
        </div>

        {/*
          Invoice link + Edit + Send Reminder + a w-48 status Select is a
          lot to fit on one line — the outer header row already wraps
          (flex-wrap on the parent), but this row itself didn't, so once it
          dropped to its own line below the title it still had no way to
          give a narrow screen room for four wide controls. flex-wrap lets
          them stack instead of clipping past the edge.
        */}
        <div className="flex flex-wrap items-center gap-2">
          {invoice && (
            <ButtonLink
              variant="outline"
              size="sm"
              href={`/admin/invoices/${invoice._id}`}
              title="View and print invoice"
            >
              <Printer className="h-4 w-4" />
              Invoice #{invoice.invoiceNumber}
            </ButtonLink>
          )}
          {/* Bookings created with an advance payment jump straight to
              "confirmed" without ever going through the Confirm dialog's
              invoice step, so they can be left with no invoice at all —
              this is the fallback for generating one after the fact. Not
              shown for inquiry/pending_payment (totals aren't finalized
              yet — use Confirm instead) or cancelled (nothing to bill). */}
          {!invoice &&
            canEdit &&
            (booking.status === "confirmed" ||
              booking.status === "in_use" ||
              booking.status === "returned") && (
              <Button
                variant="outline"
                size="sm"
                disabled={generateInvoiceMutation.isPending}
                onClick={() => generateInvoiceMutation.mutate()}
              >
                {generateInvoiceMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileText className="h-4 w-4" />
                )}
                Generate Invoice
              </Button>
            )}
          {canEdit && booking.status === "returned" && (
            <Button variant="outline" size="sm" onClick={() => setUndoReturnOpen(true)}>
              <Undo2 className="h-4 w-4" />
              Undo Return
            </Button>
          )}
          {canEdit && booking.status !== "returned" && booking.status !== "cancelled" && (
            <ButtonLink variant="outline" size="sm" href={`/admin/bookings/${booking._id}/edit`}>
              <Pencil className="h-4 w-4" />
              Edit
            </ButtonLink>
          )}
          {REMINDABLE_STATUSES.includes(booking.status) && (
            <Button
              variant="outline"
              size="sm"
              disabled={remindMutation.isPending}
              onClick={() => remindMutation.mutate()}
            >
              {remindMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Bell className="h-4 w-4" />
              )}
              {booking.status === "in_use" ? "Send Return Reminder" : "Send Reminder"}
            </Button>
          )}
          {/* Only makes sense once the dress is actually back — that's the
              experience being reviewed. */}
          {canEdit && booking.status === "returned" && !review && (
            <Button
              variant="outline"
              size="sm"
              disabled={reviewRequestMutation.isPending}
              onClick={() => reviewRequestMutation.mutate()}
            >
              {reviewRequestMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Star className="h-4 w-4" />
              )}
              {booking.reviewRequestedAt ? "Resend Review Request" : "Request Review"}
            </Button>
          )}
          <Select
            value={booking.status}
            onValueChange={(value) => {
              if (!value || value === booking.status) return;
              if (value === "returned") {
                setReturnDialogOpen(true);
                return;
              }
              if (value === "confirmed") {
                setConfirmDialogOpen(true);
                return;
              }
              if (value === "in_use") {
                setPickupDialogOpen(true);
                return;
              }
              if (value === "cancelled") {
                setCancelDialogOpen(true);
                return;
              }
              updateStatusMutation.mutate(value as BookingStatus);
            }}
          >
            <SelectTrigger className="w-48">
              <SelectValue>{(value: BookingStatus) => STATUS_LABELS[value]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  {STATUS_LABELS[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Tabs defaultValue="details">
        <TabsList>
          <TabsTrigger value="details">Details</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="details" className="mt-4 space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Customer</h2>
              <p className="mt-2 text-sm">{booking.customer?.name ?? "—"}</p>
              {booking.customer?.phone && (
                <p className="text-sm text-muted-foreground">{booking.customer.phone}</p>
              )}
              {/* Walk-in bookings get a generated placeholder email just to
                  satisfy the unique/required field — never show that as if
                  it were a real contact address. */}
              {booking.customer?.email && !isWalkinEmail(booking.customer.email) && (
                <p className="text-sm text-muted-foreground">{booking.customer.email}</p>
              )}
            </div>

            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">
                {booking.items.length > 1 ? `Dresses (${booking.items.length})` : "Dress"}
              </h2>
              <div className="mt-2 space-y-3">
                {booking.items.map((item, index) => {
                  const m = item.measurements;
                  const measurementEntries = m
                    ? ([
                        ["UC", m.upperChest],
                        ["LC", m.lowerChest],
                        ["SL", m.sleeveLength],
                        ["AH", m.armhole],
                      ] as const).filter(([, value]) => value !== undefined && value !== null)
                    : [];
                  const hasMeasurements = measurementEntries.length > 0 || Boolean(m?.other);

                  return (
                    <div key={index} className="rounded-lg border border-border/60 p-2">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          {item.product?.images?.[0] && (
                            <button
                              type="button"
                              onClick={() => openImagePreview(index)}
                              className="relative h-12 w-12 shrink-0 cursor-zoom-in overflow-hidden rounded-md"
                              aria-label={`Preview ${item.product.name} image`}
                            >
                              <Image
                                src={item.product.images[0]}
                                alt={item.product.name}
                                fill
                                sizes="48px"
                                className="object-cover"
                              />
                            </button>
                          )}
                          <div>
                            <p className="text-sm font-medium">{item.product?.name ?? "—"}</p>
                            <p className="text-xs text-muted-foreground">
                              {item.product?.sku} &middot; Size {item.size}
                              {item.quantity > 1 && ` ×${item.quantity}`}
                            </p>
                            {item.wearerName && (
                              <p className="text-xs text-muted-foreground">
                                For {item.wearerName}
                              </p>
                            )}
                          </div>
                        </div>
                        {booking.status === "returned" && item.product && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setDryCleanValues({
                                product: item.product!._id,
                                booking: booking._id,
                                description: `Post-return dry clean for booking ${booking.bookingNumber}`,
                              });
                              setDryCleanDialogOpen(true);
                            }}
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            Send to Dry Clean
                          </Button>
                        )}
                      </div>
                      {hasMeasurements && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {measurementEntries.map(([label, value]) => `${label} ${value}"`).join(" · ")}
                          {m?.other ? `${measurementEntries.length > 0 ? " · " : ""}${m.other}` : ""}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Rental Period</h2>
              <div className="mt-2 space-y-1 text-sm">
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Booking Date</span>
                  <span>{formatDate(booking.bookingDate)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Event Date</span>
                  <span>{formatDate(booking.eventDate)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Pickup Date</span>
                  <span>{formatDate(booking.rentalStartDate)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Return Date</span>
                  <span>{formatDate(booking.rentalEndDate)}</span>
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Billing</h2>
              <div className="mt-2 space-y-1 text-sm">
                {booking.items.map((item, index) => (
                  <p key={index} className="flex justify-between">
                    <span className="text-muted-foreground">
                      {item.product?.name ?? "Item"} rental fee
                    </span>
                    <span>{formatCurrency(item.rentalFee)}</span>
                  </p>
                ))}
                <p className="flex justify-between border-t border-border pt-2">
                  <span className="text-muted-foreground">
                    Advance Paid
                    {booking.advancePaymentMethod ? ` (${booking.advancePaymentMethod})` : ""}
                  </span>
                  <span>{formatCurrency(advanceOnly)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Due Paid</span>
                  <span>{formatCurrency(duePaid)}</span>
                </p>
                {booking.status === "cancelled" && (booking.cancelRefundAmount ?? 0) > 0 && (
                  <p className="flex justify-between text-amber-700">
                    <span>Refunded on cancel</span>
                    <span>&minus;{formatCurrency(booking.cancelRefundAmount ?? 0)}</span>
                  </p>
                )}
                <p className="flex justify-between font-medium">
                  <span>Total Rent</span>
                  <span>{formatCurrency(rentTotal)}</span>
                </p>
                <p className="flex justify-between">
                  <span className="text-muted-foreground">Security Paid</span>
                  <span>
                    {formatCurrency(booking.securityDeposit)}
                    {depositUsed > 0
                      ? ` (${formatCurrency(depositUsed)} used for rent/damage${
                          booking.depositRefundAmount ? `, ${formatCurrency(booking.depositRefundAmount)} refunded` : ""
                        })`
                      : booking.depositRefunded && " (Refunded)"}
                  </span>
                </p>
                <p className="flex justify-between border-t border-border pt-2 font-medium">
                  <span>Remaining Due</span>
                  <span className="text-accent">{formatCurrency(rentDue)}</span>
                </p>
              </div>
            </div>
          </div>

          {booking.deliveryAddress && (
            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Delivery Address</h2>
              <p className="mt-2 text-sm text-muted-foreground">{booking.deliveryAddress}</p>
            </div>
          )}

          {booking.notes && (
            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Notes</h2>
              <p className="mt-2 text-sm text-muted-foreground">{booking.notes}</p>
            </div>
          )}

          {(booking.returnCondition || booking.returnNotes) && (
            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Return Details</h2>
              <div className="mt-2 space-y-1 text-sm">
                {booking.returnedAt && (
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">Returned On</span>
                    <span>{formatDate(booking.returnedAt)}</span>
                  </p>
                )}
                {booking.returnCondition && (
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">Condition</span>
                    <span>{RETURN_CONDITION_LABELS[booking.returnCondition]}</span>
                  </p>
                )}
                {booking.returnNotes && (
                  <p className="mt-2 text-muted-foreground">{booking.returnNotes}</p>
                )}
                {(booking.dryCleaningRequired || booking.stitchingRequired) && (
                  <p className="text-muted-foreground">
                    Sent to Services:{" "}
                    {[
                      booking.dryCleaningRequired && "Dry cleaning",
                      booking.stitchingRequired && "Stitching / repair",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </p>
                )}
                {booking.returnedAt && (
                  <>
                    <div className="my-2 border-t border-border" />
                    {(booking.rentRefundAmount ?? 0) > 0 && (
                      <p className="flex justify-between">
                        <span className="text-muted-foreground">Rent Refund (already off the rent)</span>
                        <span>&minus;{formatCurrency(booking.rentRefundAmount ?? 0)}</span>
                      </p>
                    )}
                    <p className="flex justify-between">
                      <span className="text-muted-foreground">Damage Charges</span>
                      <span>{formatCurrency(booking.damageCharges ?? 0)}</span>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-muted-foreground">Pending Rent</span>
                      <span>{formatCurrency(booking.pendingRentAmount ?? 0)}</span>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-muted-foreground">Deposit Refunded</span>
                      <span>
                        {(booking.depositRefundAmount ?? 0) <= 0
                          ? "Nothing to refund"
                          : booking.depositRefunded
                            ? `${formatCurrency(booking.depositRefundAmount ?? 0)}${
                                booking.depositRefundedAt ? ` on ${formatDate(booking.depositRefundedAt)}` : ""
                              }`
                            : `Not yet — ${formatCurrency(booking.depositRefundAmount ?? 0)} still held`}
                      </span>
                    </p>
                    {canEdit && !booking.depositRefunded && (booking.depositRefundAmount ?? 0) > 0 && (
                      <div className="flex justify-end">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={refundDepositMutation.isPending}
                          onClick={() => refundDepositMutation.mutate()}
                        >
                          {refundDepositMutation.isPending
                            ? "Saving…"
                            : `Mark ${formatCurrency(booking.depositRefundAmount ?? 0)} deposit refunded`}
                        </Button>
                      </div>
                    )}
                    <p className="flex justify-between font-medium">
                      <span>
                        {(booking.finalSettlementAmount ?? 0) > 0
                          ? "Customer will pay"
                          : "Net refund to customer"}
                      </span>
                      <span>
                        {formatCurrency(
                          (booking.finalSettlementAmount ?? 0) > 0
                            ? (booking.finalSettlementAmount ?? 0)
                            : Math.abs(booking.finalSettlementAmount ?? 0)
                        )}
                      </span>
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          {(review || booking.reviewRequestedAt) && (
            <div className="rounded-lg border border-border bg-card p-6">
              <h2 className="font-heading text-lg">Customer Review</h2>
              {review ? (
                <div className="mt-2 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4, 5].map((value) => (
                        <Star
                          key={value}
                          className={cn(
                            "h-4 w-4",
                            value <= review.rating
                              ? "fill-current text-accent"
                              : "text-muted-foreground/40"
                          )}
                        />
                      ))}
                    </div>
                    <span className="text-sm text-muted-foreground">
                      by {review.customerName} · {formatDate(review.createdAt)}
                    </span>
                  </div>
                  {review.comment && <p className="text-sm">{review.comment}</p>}
                  {review.images.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {review.images.map((src, index) => (
                        <button
                          key={src}
                          type="button"
                          onClick={() => setReviewPreviewIndex(index)}
                          className="relative h-16 w-16 shrink-0 cursor-zoom-in overflow-hidden rounded-md"
                          aria-label={`Preview review photo ${index + 1}`}
                        >
                          <Image src={src} alt="" fill sizes="64px" className="object-cover" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-sm text-muted-foreground">
                  Review requested on {formatDate(booking.reviewRequestedAt!)} — awaiting the
                  customer&apos;s response.
                </p>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <div className="rounded-lg border border-border bg-card p-6">
            <AuditLogList entityType="Booking" entityId={booking._id} />
          </div>
        </TabsContent>
      </Tabs>

      <ReturnBookingDialog
        bookingId={booking._id}
        open={returnDialogOpen}
        onOpenChange={setReturnDialogOpen}
      />

      <ConfirmBookingDialog
        bookingId={booking._id}
        summary={{
          totalAmount: booking.totalAmount,
          advancePaid: booking.advancePaid ?? 0,
          securityDeposit: booking.securityDeposit,
        }}
        open={confirmDialogOpen}
        onOpenChange={setConfirmDialogOpen}
      />

      <CancelBookingDialog
        open={cancelDialogOpen}
        onOpenChange={setCancelDialogOpen}
        bookingNumber={booking.bookingNumber}
        customerName={booking.customer?.name}
        advancePaid={booking.advancePaid ?? 0}
        isLoading={updateStatusMutation.isPending}
        onConfirm={(refundAmount) =>
          updateStatusMutation.mutate(
            { status: "cancelled", cancelRefundAmount: refundAmount },
            { onSuccess: () => setCancelDialogOpen(false) }
          )
        }
      />

      <UndoReturnDialog
        bookingId={booking._id}
        bookingNumber={booking.bookingNumber}
        open={undoReturnOpen}
        onOpenChange={setUndoReturnOpen}
      />

      <PickupBookingDialog
        bookingId={booking._id}
        summary={{
          totalAmount: booking.totalAmount,
          advancePaid: booking.advancePaid ?? 0,
          securityDeposit: booking.securityDeposit,
        }}
        open={pickupDialogOpen}
        onOpenChange={setPickupDialogOpen}
      />

      <ServiceOrderFormDialog
        open={dryCleanDialogOpen}
        onOpenChange={setDryCleanDialogOpen}
        products={booking.items
          .filter((item) => item.product)
          .map((item) => ({
            _id: item.product!._id,
            name: item.product!.name,
            sku: item.product!.sku,
          }))}
        editingOrder={null}
        initialValues={dryCleanValues}
      />

      {previewItem?.product && previewImages.length > 0 && (
        <ImagePreviewDialog
          images={previewImages}
          index={previewImageIndex}
          onIndexChange={setPreviewImageIndex}
          onOpenChange={(open) => {
            if (!open) {
              setPreviewImageIndex(-1);
              setPreviewItemIndex(null);
            }
          }}
          title={previewItem.product.name}
        />
      )}

      {review && review.images.length > 0 && (
        <ImagePreviewDialog
          images={review.images}
          index={reviewPreviewIndex}
          onIndexChange={setReviewPreviewIndex}
          onOpenChange={(open) => !open && setReviewPreviewIndex(-1)}
          title="Customer Review Photos"
        />
      )}
    </div>
  );
}
