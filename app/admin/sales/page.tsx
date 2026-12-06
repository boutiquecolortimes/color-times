import type { Metadata } from "next";
import { connectToDatabase } from "@/lib/db/connect";
import { Sale } from "@/models/Sale";
import { Product } from "@/models/Product";
import { User } from "@/models/User";
import { SalesClient } from "@/components/admin/sales-client";
import { getSalesListSummary } from "@/lib/admin/list-summaries";
import { DEFAULT_PAGE_SIZE } from "@/lib/admin/page-size";

export const metadata: Metadata = { title: "Sale" };

const PAGE_SIZE = DEFAULT_PAGE_SIZE;

export default async function AdminSalesPage() {
  await connectToDatabase();

  // Same filter as the list API: booking-settlement ledger entries
  // (source "booking") aren't real outright sales and stay hidden.
  const activeFilter = { deletedAt: null, source: "manual" as const };

  const [sales, total, products, customers, listSummary] = await Promise.all([
    Sale.find(activeFilter)
      .populate("product", "name images sku")
      .sort({ createdAt: -1 })
      .limit(PAGE_SIZE)
      .lean(),
    Sale.countDocuments(activeFilter),
    // Already sold outright, or currently out on an active rental (booked /
    // reserved / picked up by a renter) — either way it's not available to
    // sell right now. Once the rental item comes back ("returned") or the
    // booking is cancelled, Product.status resets to "available" and it
    // reappears here.
    Product.find({ deletedAt: null, status: { $nin: ["sold", "booked", "reserved", "picked_up"] } })
      .sort({ name: 1 })
      .select("name sku")
      .limit(500)
      .lean(),
    User.find({ role: "customer", deletedAt: null })
      .select("name email phone addresses")
      .sort({ name: 1 })
      .limit(500)
      .lean(),
    getSalesListSummary(activeFilter),
  ]);

  const initialSales = sales.map((sale) => ({
    _id: String(sale._id),
    billNumber: sale.billNumber,
    saleDate: sale.saleDate.toISOString(),
    customerName: sale.customerName,
    customerPhone: sale.customerPhone,
    customerAddress: sale.customerAddress,
    product: sale.product
      ? {
          _id: String((sale.product as unknown as { _id: unknown })._id),
          name: (sale.product as unknown as { name: string }).name,
          sku: (sale.product as unknown as { sku: string }).sku,
        }
      : null,
    details: sale.details,
    totalAmount: sale.totalAmount,
    // Sales created before advancePayment/dueAmount existed on the schema
    // don't have these stored on the document — .lean() reads don't
    // backfill schema defaults, so fall back the same way bookings do.
    advancePayment: sale.advancePayment ?? 0,
    dueAmount: sale.dueAmount ?? 0,
  }));

  return (
    <SalesClient
      initialSales={initialSales}
      initialSummary={listSummary.summary}
      initialPaymentCounts={listSummary.paymentCounts}
      initialPagination={{
        page: 1,
        pageSize: PAGE_SIZE,
        total,
        totalPages: Math.ceil(total / PAGE_SIZE),
      }}
      products={products.map((product) => ({
        _id: String(product._id),
        name: product.name,
        sku: product.sku,
      }))}
      customers={customers.map((customer) => {
        const address =
          customer.addresses?.find((a) => a.isDefault) ?? customer.addresses?.[0] ?? null;
        return {
          _id: String(customer._id),
          name: customer.name,
          email: customer.email,
          phone: customer.phone,
          address: address
            ? `${address.line1}, ${address.city}, ${address.state} ${address.postalCode}`
            : undefined,
        };
      })}
    />
  );
}
