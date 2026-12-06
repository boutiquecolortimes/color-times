"use client";

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

function formatCurrency(value: number): string {
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

// Shown before any booking is moved to "Cancelled". Per the boutique's
// terms (printed on every invoice) the advance is not refunded when a
// booking is cancelled, so the refund defaults to ₹0. Staff can still
// enter an amount being handed back (a goodwill or partial refund) — it's
// capped at the advance paid and comes off the booking's earnings. Staff
// must tick the acknowledgement either way, so the cancel is deliberate
// rather than a stray click in the status dropdown.
export function CancelBookingDialog({
  open,
  onOpenChange,
  bookingNumber,
  customerName,
  advancePaid,
  isLoading = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookingNumber: string;
  customerName?: string;
  advancePaid: number;
  isLoading?: boolean;
  /** Called with the amount refunded to the customer (0 = no refund). */
  onConfirm: (refundAmount: number) => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [refundInput, setRefundInput] = useState("");

  const advance = Math.max(0, advancePaid);
  const enteredRefund = Math.max(0, Number(refundInput) || 0);
  const refundTooHigh = enteredRefund > advance;
  const refundAmount = Math.min(enteredRefund, advance);
  const keptAmount = advance - refundAmount;
  const isRefunding = refundAmount > 0;

  function reset() {
    setAcknowledged(false);
    setRefundInput("");
  }

  function handleOpenChange(next: boolean) {
    if (isLoading) return;
    if (!next) reset();
    onOpenChange(next);
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel booking {bookingNumber}?</AlertDialogTitle>
          <AlertDialogDescription>
            {customerName ? `${customerName}'s booking` : "This booking"} will be cancelled and
            the dress released for other bookings. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div
          className={
            isRefunding
              ? "flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
              : "flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900"
          }
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            {advance <= 0 ? (
              <p className="font-medium">No advance has been recorded on this booking.</p>
            ) : isRefunding ? (
              <p className="font-medium">
                {formatCurrency(refundAmount)} of the {formatCurrency(advance)} advance will be
                refunded{keptAmount > 0 ? ` — ${formatCurrency(keptAmount)} kept` : " — full advance returned"}.
              </p>
            ) : (
              <p className="font-medium">Advance of {formatCurrency(advance)} will NOT be refunded.</p>
            )}
            <p>
              As per booking terms, a booked dress cannot be cancelled — if cancelled, the
              advance deposit is not returned.
            </p>
            <p lang="hi">
              ड्रेस बुक हो जाने के बाद उसे कैंसिल नहीं किया जाएगा यदि कैंसिल किया जाता है तो
              एडवांस जमा रुपये वापस नहीं होगें।
            </p>
          </div>
        </div>

        {advance > 0 && (
          <div className="space-y-1.5">
            <label htmlFor="cancel-refund-amount" className="text-sm font-medium">
              Refund to customer (&#8377;)
            </label>
            <Input
              id="cancel-refund-amount"
              type="number"
              inputMode="numeric"
              min={0}
              max={advance}
              placeholder="0 — no refund"
              value={refundInput}
              onChange={(event) => {
                setRefundInput(event.target.value);
                setAcknowledged(false);
              }}
              disabled={isLoading}
              aria-invalid={refundTooHigh || undefined}
            />
            <div className="flex items-center justify-between gap-2 text-xs">
              {refundTooHigh ? (
                <span className="text-destructive">
                  Can&apos;t refund more than the {formatCurrency(advance)} advance paid.
                </span>
              ) : (
                <span className="text-muted-foreground">
                  Leave empty for no refund. Max {formatCurrency(advance)}.
                </span>
              )}
              <button
                type="button"
                className="shrink-0 font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
                onClick={() => {
                  setRefundInput(String(advance));
                  setAcknowledged(false);
                }}
                disabled={isLoading}
              >
                Refund full advance
              </button>
            </div>
          </div>
        )}

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-red-600"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
            disabled={isLoading || refundTooHigh}
          />
          <span>
            {isRefunding
              ? `I confirm ${formatCurrency(refundAmount)} has been refunded to the customer.`
              : `I confirm the customer has been told the advance${
                  advance > 0 ? ` of ${formatCurrency(advance)}` : ""
                } will not be refunded.`}
          </span>
        </label>

        <AlertDialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={isLoading}>
            Keep Booking
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              onConfirm(refundAmount);
              reset();
            }}
            disabled={isLoading || !acknowledged || refundTooHigh}
          >
            {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
            {isRefunding ? `Cancel & Refund ${formatCurrency(refundAmount)}` : "Cancel Booking — No Refund"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
