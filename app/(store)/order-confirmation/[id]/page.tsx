import { notFound } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getSession, verifyOrderAccessToken } from "@/lib/auth";
import { formatINR, safeHttpUrl } from "@/lib/utils";
import { CheckCircle2, Clock, AlertCircle, XCircle, PackageCheck, Truck, ShieldCheck, Mail, Phone, MapPin, Lock } from "lucide-react";
import { OrderConfirmationActions } from "@/components/checkout/OrderConfirmationActions";
import { OrderTrackingStepper } from "@/components/checkout/OrderTrackingStepper";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Order Details",
  description: "View your ArtCanvas order status and tracking updates.",
};

function getOrderBanner(status: string, paymentStatus: string) {
  const s = status.toLowerCase();
  const p = paymentStatus.toLowerCase();

  if (s === "cancelled") {
    return {
      badge: "Order Cancelled",
      badgeClass: "bg-rose-100 text-rose-800",
      iconBg: "bg-rose-50 text-rose-600",
      icon: <XCircle size={36} />,
      title: "This order was cancelled",
      subtitle: "If a payment was captured, any eligible refund will be processed to your original payment method.",
    };
  }
  if (s === "refunded") {
    return {
      badge: "Refund Processed",
      badgeClass: "bg-orange-100 text-orange-800",
      iconBg: "bg-orange-50 text-orange-600",
      icon: <AlertCircle size={36} />,
      title: "Order refunded",
      subtitle: "A refund has been issued for this purchase. It typically settles within 5–7 business days.",
    };
  }
  if (p === "failed") {
    return {
      badge: "Payment Failed",
      badgeClass: "bg-rose-100 text-rose-800",
      iconBg: "bg-rose-50 text-rose-600",
      icon: <XCircle size={36} />,
      title: "Payment could not be verified",
      subtitle: "No charge was confirmed for this order. Please retry checkout or contact our studio team.",
    };
  }
  if (p !== "paid") {
    return {
      badge: "Payment Pending",
      badgeClass: "bg-amber-100 text-amber-800",
      iconBg: "bg-amber-50 text-amber-600",
      icon: <Clock size={36} />,
      title: "Awaiting payment confirmation",
      subtitle: "Your order has been created and is waiting for Razorpay payment verification before studio preparation begins.",
    };
  }
  if (s === "delivered") {
    return {
      badge: "Delivered",
      badgeClass: "bg-emerald-100 text-emerald-800",
      iconBg: "bg-emerald-50 text-emerald-600",
      icon: <CheckCircle2 size={36} />,
      title: "Your artwork has been delivered!",
      subtitle: "Thank you for collecting with ArtCanvas. We hope this piece transforms your space.",
    };
  }
  if (s === "shipped") {
    return {
      badge: "Dispatched & In Transit",
      badgeClass: "bg-blue-100 text-blue-800",
      iconBg: "bg-blue-50 text-blue-600",
      icon: <Truck size={36} />,
      title: "Your artwork is on its way!",
      subtitle: "Your order has been packed with protective corner guards and handed over to our courier partner.",
    };
  }
  return {
    badge: "Payment Verified & Confirmed",
    badgeClass: "bg-emerald-100 text-emerald-800",
    iconBg: "bg-emerald-50 text-emerald-600",
    icon: <CheckCircle2 size={36} />,
    title: "Thank you for your order!",
    subtitle: "We have received your payment. Our studio team is preparing your canvas for custom framing and secure transit.",
  };
}

export default async function OrderConfirmationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { id } = await params;
  const { token } = await searchParams;
  if (!ObjectId.isValid(id)) return notFound();

  const [session, hasToken] = await Promise.all([
    getSession(),
    token ? verifyOrderAccessToken(token, id) : Promise.resolve(false),
  ]);

  let order = null;
  try {
    const db = await getDb();
    order = await db.collection("orders").findOne({ _id: new ObjectId(id) });
  } catch (err) {
    console.error("[ORDER_CONFIRMATION_FETCH_ERROR]", err);
  }

  if (!order) return notFound();

  const isAdmin = session?.role === "admin";
  const isOwner = Boolean(session && order.userId && String(order.userId) === session.id);

  if (!isAdmin && !isOwner && !hasToken) {
    return (
      <section className="mx-auto max-w-lg px-4 py-20 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#f6f1ea] text-[#9a5d19]">
          <Lock size={30} />
        </div>
        <h1 className="font-serif text-3xl font-bold text-neutral-900">Order Access Protected</h1>
        <p className="mt-3 text-sm leading-6 text-neutral-600">
          {session
            ? "You do not have permission to view this order."
            : "Please sign in with the account that placed this order, or open the secure link from your order confirmation email."}
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          {!session && (
            <Link
              href={`/login?redirect=${encodeURIComponent(`/order-confirmation/${id}`)}`}
              className="rounded-full bg-[#9a5d19] px-6 py-3 text-sm font-semibold text-white hover:bg-[#7f4b12]"
            >
              Sign In
            </Link>
          )}
          <Link
            href="/shop"
            className="rounded-full border border-black/15 px-6 py-3 text-sm font-semibold text-neutral-800 hover:bg-black/5"
          >
            Back to Shop
          </Link>
        </div>
      </section>
    );
  }

  const orderNumber = String(order._id).slice(-8).toUpperCase();
  const postal = order.customer.postalCode || order.customer.pincode || "";
  const banner = getOrderBanner(String(order.status || "pending"), String(order.paymentStatus || "pending"));
  const trackingHref = safeHttpUrl(order.trackingUrl);

  return (
    <div className="min-h-screen bg-[#faf8f5] py-10 px-4 sm:px-6 lg:px-8 print:bg-white print:p-0">
      <div className="mx-auto max-w-4xl">
        {/* Status-Aware Banner */}
        <div className="rounded-3xl border border-black/8 bg-white p-6 sm:p-10 shadow-sm text-center print:border-none print:shadow-none">
          <div className={`mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full ${banner.iconBg}`}>
            {banner.icon}
          </div>
          <span className={`inline-block rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wider ${banner.badgeClass}`}>
            {banner.badge}
          </span>
          <h1 className="mt-3 font-serif text-3xl font-bold tracking-tight text-neutral-900 sm:text-4xl">
            {banner.title}
          </h1>
          <p className="mt-2 text-sm text-neutral-600 sm:text-base">{banner.subtitle}</p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-4 text-xs font-medium text-neutral-600 sm:text-sm">
            <span className="rounded-lg bg-neutral-100 px-3 py-1.5 font-mono">
              Order: <strong className="text-neutral-900">#AC-{orderNumber}</strong>
            </span>
            {order.paymentId && (
              <span className="rounded-lg bg-neutral-100 px-3 py-1.5 font-mono">
                Transaction ID: <strong className="text-neutral-900">{order.paymentId}</strong>
              </span>
            )}
            <span className="rounded-lg bg-neutral-100 px-3 py-1.5">
              Date: <strong className="text-neutral-900">{new Date(order.createdAt).toLocaleDateString("en-IN", { dateStyle: "medium" })}</strong>
            </span>
          </div>

          <OrderConfirmationActions />
        </div>

        {/* Live Shipment Progress Stepper */}
        <div className="mt-8 print:hidden">
          <OrderTrackingStepper
            status={order.status}
            shippingCarrier={order.shippingCarrier}
            trackingNumber={order.trackingNumber}
            trackingUrl={trackingHref}
            estimatedDelivery={order.estimatedDelivery}
          />
        </div>

        {/* Order Details Grid */}
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          <div className="md:col-span-2 space-y-6">
            <div className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm print:border-none print:shadow-none">
              <div className="flex items-center justify-between border-b border-neutral-100 pb-4">
                <h2 className="font-serif text-xl font-bold text-neutral-900 flex items-center gap-2">
                  <PackageCheck size={20} className="text-[#9a5d19]" />
                  Purchased Artworks ({order.items.length})
                </h2>
                <span className="text-xs font-semibold uppercase tracking-wider text-neutral-700 bg-neutral-100 px-2.5 py-1 rounded-full">
                  Status: {order.status}
                </span>
              </div>

              <div className="divide-y divide-neutral-100">
                {order.items.map((item: { image?: string; title: string; slug: string; size: string; frame?: string; quantity: number; price: number }, idx: number) => (
                  <div key={idx} className="flex gap-4 py-4 items-center">
                    <div className="relative h-20 w-16 shrink-0 overflow-hidden rounded-xl bg-neutral-100 border border-neutral-200">
                      {item.image ? (
                        <Image
                          src={item.image}
                          alt={item.title}
                          fill
                          sizes="64px"
                          className="object-cover"
                        />
                      ) : (
                        <div className="grid h-full w-full place-items-center text-xs text-neutral-600">Art</div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <Link href={`/products/${item.slug}`} className="font-serif font-bold text-neutral-900 hover:underline truncate block">
                        {item.title}
                      </Link>
                      <p className="mt-1 text-xs text-neutral-500">
                        Dimensions: <span className="font-medium text-neutral-700">{item.size}</span>
                        {" • "}
                        {item.frame === "framed" ? (
                          <span className="text-[#9a5d19] font-medium">Museum Wood Frame</span>
                        ) : (
                          <span>Rolled Canvas</span>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500">
                        Qty: <span className="font-medium text-neutral-800">{item.quantity}</span>
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold text-neutral-900">{formatINR(item.price * item.quantity)}</p>
                      {item.quantity > 1 && (
                        <p className="text-[11px] text-neutral-600">{formatINR(item.price)} each</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Price Calculation Breakdown */}
              <div className="mt-4 border-t border-neutral-100 pt-4 space-y-2 text-sm">
                <div className="flex justify-between text-neutral-600">
                  <span>Subtotal</span>
                  <span>{formatINR(order.subtotal)}</span>
                </div>
                {order.discount ? (
                  <div className="flex justify-between text-emerald-600 font-medium">
                    <span>Discount {order.couponCode ? `(${order.couponCode})` : ""}</span>
                    <span>-{formatINR(order.discount)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between text-neutral-600">
                  <span>Standard Insured Shipping</span>
                  <span>{order.shipping > 0 ? formatINR(order.shipping) : "FREE"}</span>
                </div>
                <div className="flex justify-between border-t border-neutral-200 pt-3 text-base font-bold text-neutral-900">
                  <span>{order.paymentStatus === "paid" ? "Total Paid (INR)" : "Order Total (INR)"}</span>
                  <span className="text-lg text-[#9a5d19]">{formatINR(order.total)}</span>
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm print:border-none print:shadow-none">
              <h3 className="font-serif text-lg font-bold text-neutral-900 flex items-center gap-2 mb-3">
                <Truck size={18} className="text-[#9a5d19]" />
                Dispatch & Delivery Timeline
              </h3>
              <p className="text-sm text-neutral-600">
                Artwork packaging requires 1-2 studio days for protective layering and wooden corner guards.
                Pan-India delivery takes <strong>3 to 7 business days</strong>.
              </p>
              {order.trackingNumber ? (
                <div className="mt-4 rounded-xl bg-neutral-50 p-4 border border-neutral-200">
                  <p className="text-xs font-semibold uppercase text-neutral-500">Shipping Carrier</p>
                  <p className="text-sm font-bold text-neutral-900">{order.shippingCarrier || "Standard Courier"}</p>
                  <p className="mt-2 text-xs font-semibold uppercase text-neutral-500">Tracking Number</p>
                  <p className="text-sm font-mono text-neutral-900">{order.trackingNumber}</p>
                  {trackingHref && (
                    <a
                      href={trackingHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 inline-block rounded-full bg-[#9a5d19] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#834e15]"
                    >
                      Track Shipment Online →
                    </a>
                  )}
                </div>
              ) : (
                <div className="mt-4 flex items-center gap-3 rounded-xl bg-amber-50/70 border border-amber-200/60 p-3.5 text-xs text-amber-900">
                  <PackageCheck size={18} className="shrink-0 text-amber-700" />
                  <span>
                    {order.paymentStatus === "paid"
                      ? "Your order is confirmed and queued for studio inspection & framing. Tracking details will update here once dispatched."
                      : "Tracking details will appear once payment is completed and the studio dispatches your order."}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-6">
            <div className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm print:border-none print:shadow-none">
              <h3 className="font-serif text-lg font-bold text-neutral-900 flex items-center gap-2 mb-4">
                <MapPin size={18} className="text-[#9a5d19]" />
                Delivery Address
              </h3>
              <div className="space-y-2 text-sm text-neutral-700">
                <p className="font-semibold text-neutral-900">{order.customer.name}</p>
                <p className="leading-relaxed">{order.customer.address}</p>
                <p>
                  {order.customer.city}, {order.customer.state} {postal}
                </p>
              </div>

              <div className="mt-6 border-t border-neutral-100 pt-4 space-y-2 text-xs text-neutral-600">
                <div className="flex items-center gap-2">
                  <Phone size={14} className="text-neutral-400" />
                  <span>{order.customer.phone}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Mail size={14} className="text-neutral-400" />
                  <span className="truncate">{order.customer.email}</span>
                </div>
              </div>
            </div>

            <div className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm print:hidden">
              <h3 className="font-serif text-lg font-bold text-neutral-900 flex items-center gap-2 mb-3">
                <ShieldCheck size={18} className="text-emerald-700" />
                Transit Guarantee
              </h3>
              <p className="text-xs leading-relaxed text-neutral-600">
                All ArtCanvas shipments are 100% transit-insured with premium shockproof bubble wrap and corner protection.
                If any transit damage occurs, we guarantee an immediate replacement.
              </p>
              <div className="mt-4 border-t border-neutral-100 pt-3">
                <Link
                  href="/contact"
                  className="text-xs font-semibold text-[#9a5d19] hover:underline"
                >
                  Need assistance? Contact our studio →
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
