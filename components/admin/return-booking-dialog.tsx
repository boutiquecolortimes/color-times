"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ReturnCondition } from "@/models/Booking";
import { cn } from "@/lib/utils";
import { securityIncludingExcess } from "@/lib/admin/booking-status";

const CONDITION_OPTIONS: { value: ReturnCondition; label: string }[] = [
  { value: "good", label: "Good — no issues" },
  { value: "minor_damage", label: "Minor damage" },
  { value: "major_damage", label: "Major damage" },
  { value: "missing_items", label: "Missing items" },
];

interface BookingFinancials {
  totalAmount: number;
  securityDeposit: number;
  advancePaid: number;
}

function formatCurrency(value: number): string {
  return `₹${Math.round(value).toLocaleString("en-IN")}`;
}

export function ReturnBookingDialog({
  bookingId,
  open,
  onOpenChange,
  onSuccess,
}: {
  bookingId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [condition, setCondition] = useState<ReturnCondition>("good");
  const [notes, setNotes] = useState("");
  const [dryCleaningRequired, setDryCleaningRequired] = useState(false);
  const [stitchingRequired, setStitchingRequired] = useState(false);
  const [damageCharges, setDamageCharges] = useState(0);
  const [pendingRentOverride, setPendingRentOverride] = useState<number | null>(null);
  const [securityDepositOverride, setSecurityDepositOverride] = useState<number | null>(null);
  const [rentRefund, setRentRefund] = useState(0);
  const [depositRefunded, setDepositRefunded] = useState(true);
  const [showInvoicePrompt, setShowInvoicePrompt] = useState(false);
  // Money taken from the customer right now. Defaults to the full amount
  // they owe; clear it (or lower it) if they're paying later.
  const [collectedOverride, setCollectedOverride] = useState<number | null>(null);

  const { data: financials, isLoading: isLoadingFinancials } = useQuery<BookingFinancials | null>({
    queryKey: ["admin", "booking", bookingId, "financials"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/bookings/${bookingId}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      const booking = json.data.booking;
      return {
        totalAmount: booking.totalAmount,
        securityDeposit: booking.securityDeposit,
        advancePaid: booking.advancePaid ?? 0,
      };
    },
    enabled: open && Boolean(bookingId),
  });

  const rentTotal = financials ? Math.max(0, financials.totalAmount - financials.securityDeposit) : 0;
  const advancePaid = financials?.advancePaid ?? 0;
  // Rent given back (e.g. one dress not worn) lowers the rent itself.
  const effectiveRentRefund = Math.min(rentRefund, rentTotal);
  const rentAfterRefund = rentTotal - effectiveRentRefund;
  // Money paid beyond the (reduced) rent is the customer's deposit.
  const collectedBeyondRent = Math.max(0, advancePaid - rentAfterRefund);
  const securityOnFile = securityDepositOverride ?? (financials?.securityDeposit ?? 0);
  // Same rule the server applies: never settle against less than was paid beyond rent.
  const securityDeposit = securityIncludingExcess(rentAfterRefund, advancePaid, securityOnFile);
  // Raising the deposit above what was actually collected is the old
  // workaround for giving rent back — it leaves rent overstated. Flag it.
  const depositRaisedBeyondCollected =
    securityDepositOverride !== null &&
    financials !== undefined &&
    financials !== null &&
    securityOnFile > financials.securityDeposit &&
    securityOnFile > collectedBeyondRent;
  const pendingRentDefault = financials ? Math.max(0, rentAfterRefund - advancePaid) : 0;
  const pendingRentAmount = pendingRentOverride ?? pendingRentDefault;
  const amountOwed = damageCharges + pendingRentAmount;
  const netPosition = amountOwed - securityDeposit;
  const depositRefundAmount = netPosition < 0 ? -netPosition : 0;
  const finalSettlementAmount = netPosition;
  const amountToCollect = Math.max(0, finalSettlementAmount);
  const collectedNow = Math.min(collectedOverride ?? amountToCollect, amountToCollect);
  const stillDueAfterReturn = amountToCollect - collectedNow;

  function resetForm() {
    setCondition("good");
    setNotes("");
    setDryCleaningRequired(false);
    setStitchingRequired(false);
    setDamageCharges(0);
    setPendingRentOverride(null);
    setSecurityDepositOverride(null);
    setRentRefund(0);
    setDepositRefunded(true);
    setShowInvoicePrompt(false);
    setCollectedOverride(null);
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/admin/bookings/${bookingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "returned",
          returnCondition: condition,
          returnNotes: notes,
          dryCleaningRequired,
          stitchingRequired,
          securityDeposit,
          damageCharges,
          pendingRentAmount,
          rentRefund: effectiveRentRefund,
          depositRefunded,
          returnPaymentAmount: collectedNow,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data.booking;
    },
    onSuccess: () => {
      toast.success("Booking marked as returned");
      queryClient.invalidateQueries({ queryKey: ["admin", "bookings"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "booking", bookingId] });
      queryClient.invalidateQueries({ queryKey: ["admin", "products"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "service-orders"] });
      onSuccess?.();
      // Keep the dialog open one more step — ask whether to bill the
      // settlement right away instead of leaving it for someone to
      // remember to do later from the Invoices screen.
      setShowInvoicePrompt(true);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const generateInvoiceMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/invoices/from-booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      // 201 = a brand-new invoice; 200 = one already existed (e.g. generated
      // back at Confirm or Pickup) and was just resynced with the return
      // settlement — damage charges, final total, and the deposit payoff —
      // instead of failing with "already has an active invoice".
      return { invoice: json.data.invoice as { _id: string }, created: res.status === 201 };
    },
    onSuccess: ({ invoice, created }) => {
      toast.success(created ? "Invoice generated and added to Sale" : "Invoice updated with the settlement");
      queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sales"] });
      resetForm();
      onOpenChange(false);
      router.push(`/admin/invoices/${invoice._id}`);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  // "Skip for now" used to just close the dialog — the booking itself was
  // already settled by the mutation above (damage charges, deposit
  // refunded, final total), but an invoice generated earlier at Confirm or
  // Pickup was left exactly as it was, so the Invoice page could go on
  // showing the pre-return numbers (and an unrefunded deposit) forever.
  // Calling the same sync used by "Generate Invoice" — without navigating
  // there — brings that invoice in line with the settlement even when
  // nobody opens it right away.
  const syncInvoiceMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/invoices/from-booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      return json.data.invoice;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin", "invoices"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sales"] });
      resetForm();
      onOpenChange(false);
    },
    onError: (error: Error) => {
      // The booking is already settled either way — a failure here just
      // means the invoice sync didn't go through, not that Return itself
      // failed, so still close instead of trapping staff in the dialog.
      toast.error(`Booking settled, but the invoice couldn't be synced: ${error.message}`);
      resetForm();
      onOpenChange(false);
    },
  });

  function handleSkipInvoice() {
    syncInvoiceMutation.mutate();
  }

  const isBusy =
    mutation.isPending || generateInvoiceMutation.isPending || syncInvoiceMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={(next) => !isBusy && onOpenChange(next)}>
      {showInvoicePrompt ? (
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Return confirmed</DialogTitle>
            <DialogDescription>
              Generate an invoice for this booking&rsquo;s settlement now? It&rsquo;ll be pre-filled
              from the booking and also added to the Sale menu automatically.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
            {collectedNow > 0 && (
              <div className="mb-2 flex justify-between">
                <span className="text-muted-foreground">Collected at return</span>
                <span className="font-medium text-emerald-600">{formatCurrency(collectedNow)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">
                {finalSettlementAmount > 0
                  ? "Still due"
                  : // depositRefunded was just submitted along with this
                    // return, so if it's checked, the refund already
                    // happened — showing "due" here would flatly contradict
                    // what staff just did.
                    depositRefunded
                    ? "Refunded"
                    : "Refund due"}
              </span>
              <span
                className={cn(
                  "font-medium",
                  finalSettlementAmount > 0 && stillDueAfterReturn > 0
                    ? "text-destructive"
                    : "text-emerald-600"
                )}
              >
                {formatCurrency(
                  finalSettlementAmount > 0 ? stillDueAfterReturn : depositRefundAmount
                )}
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleSkipInvoice} disabled={isBusy}>
              {syncInvoiceMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Skip for now
            </Button>
            <Button
              disabled={isBusy}
              onClick={() => generateInvoiceMutation.mutate()}
            >
              {generateInvoiceMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              Generate Invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : (
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Mark as returned</DialogTitle>
          <DialogDescription>
            Record the condition, any charges, and settle the security deposit before closing out
            this booking.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="text-sm font-medium">Condition</label>
              <Select value={condition} onValueChange={(value) => setCondition(value as ReturnCondition)}>
                <SelectTrigger className="mt-2 w-full">
                  <SelectValue>
                    {(value: string) =>
                      CONDITION_OPTIONS.find((option) => option.value === value)?.label ?? value
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col justify-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={dryCleaningRequired}
                  onCheckedChange={(checked) => setDryCleaningRequired(checked === true)}
                />
                Dry cleaning required — sends to Services automatically
              </label>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={stitchingRequired}
                  onCheckedChange={(checked) => setStitchingRequired(checked === true)}
                />
                Stitching / repair required — sends to Services automatically
              </label>
            </div>
          </div>

          <div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="text-sm font-medium">Security returned (&#8377;)</label>
                <Input
                  className="mt-2"
                  type="number"
                  min={0}
                  value={securityOnFile === 0 ? "" : securityOnFile}
                  onChange={(event) =>
                    setSecurityDepositOverride(Math.max(0, Number(event.target.value) || 0))
                  }
                  disabled={isLoadingFinancials}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Damage charges (&#8377;)</label>
                <Input
                  className="mt-2"
                  type="number"
                  min={0}
                  value={damageCharges === 0 ? "" : damageCharges}
                  onChange={(event) => setDamageCharges(Math.max(0, Number(event.target.value) || 0))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Rent refund (&#8377;)</label>
                <Input
                  className="mt-2"
                  type="number"
                  min={0}
                  max={rentTotal}
                  placeholder="0"
                  value={rentRefund === 0 ? "" : rentRefund}
                  onChange={(event) => {
                    setRentRefund(Math.max(0, Number(event.target.value) || 0));
                    // Pending rent follows the reduced rent unless typed by hand.
                    setPendingRentOverride(null);
                  }}
                  disabled={isLoadingFinancials}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Pending rent (&#8377;)</label>
                <Input
                  className="mt-2"
                  type="number"
                  min={0}
                  value={pendingRentAmount}
                  onChange={(event) => setPendingRentOverride(Math.max(0, Number(event.target.value)))}
                />
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Security deposit defaults to what&rsquo;s recorded on the booking &mdash; correct it
              here if a different amount was actually collected or topped up. The
              refund/settlement below always uses this value. To give back part of the rent
              (e.g. a dress wasn&rsquo;t worn), use <strong>Rent refund</strong> &mdash; rent becomes
              &#8377;{Math.round(rentAfterRefund).toLocaleString("en-IN")}.
            </p>
            {depositRaisedBeyondCollected && (
              <p className="mt-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                Only {formatCurrency(collectedBeyondRent)} was collected beyond the rent. Raising the
                deposit to {formatCurrency(securityOnFile)} does not reduce the rent &mdash; if you are
                giving part of the rent back, enter it in Rent refund instead and leave the deposit as is.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex items-start sm:pt-1">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={depositRefunded}
                  onCheckedChange={(checked) => setDepositRefunded(checked === true)}
                />
                Refund the remaining security deposit now
              </label>
            </div>

            <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
              {isLoadingFinancials ? (
                <div className="space-y-2.5">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div key={i} className="flex justify-between">
                      <Skeleton className="h-3.5 w-32" />
                      <Skeleton className="h-3.5 w-16" />
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Security To Be Returned</span>
                    <span>{formatCurrency(securityDeposit)}</span>
                  </div>
                  {effectiveRentRefund > 0 && (
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">
                        Rent {formatCurrency(rentTotal)} &rarr; {formatCurrency(rentAfterRefund)}
                      </span>
                      <span className="text-muted-foreground">
                        &minus;{formatCurrency(effectiveRentRefund)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Damage + pending rent</span>
                    <span>{formatCurrency(amountOwed)}</span>
                  </div>
                  <div className="mt-2 flex justify-between border-t border-border pt-2 font-medium">
                    <span>
                      {finalSettlementAmount > 0 ? "Customer will pay" : "Refund to customer"}
                    </span>
                    <span
                      className={cn(
                        finalSettlementAmount > 0 ? "text-destructive" : "text-emerald-600"
                      )}
                    >
                      {formatCurrency(
                        finalSettlementAmount > 0 ? finalSettlementAmount : depositRefundAmount
                      )}
                    </span>
                  </div>
                  {amountToCollect > 0 && (
                    <>
                      <div className="mt-3 flex items-center justify-between gap-3">
                        <label htmlFor="return-collected" className="text-muted-foreground">
                          Collected now (&#8377;)
                        </label>
                        <Input
                          id="return-collected"
                          className="h-8 w-28 text-right"
                          type="number"
                          min={0}
                          max={amountToCollect}
                          placeholder="0"
                          value={collectedNow === 0 ? "" : collectedNow}
                          onChange={(event) =>
                            setCollectedOverride(Math.max(0, Number(event.target.value) || 0))
                          }
                        />
                      </div>
                      <div className="mt-1 flex justify-between text-xs">
                        <span className="text-muted-foreground">Still due after return</span>
                        <span className={cn(stillDueAfterReturn > 0 ? "text-destructive" : "text-emerald-600")}>
                          {formatCurrency(stillDueAfterReturn)}
                        </span>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div>
            <label className="text-sm font-medium">Notes (optional)</label>
            <Textarea
              className="mt-2"
              rows={2}
              placeholder="Describe any damage or missing items..."
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isBusy}>
            Cancel
          </Button>
          <Button
            disabled={isBusy || isLoadingFinancials}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            Confirm Return
          </Button>
        </DialogFooter>
      </DialogContent>
      )}
    </Dialog>
  );
}
