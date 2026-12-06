import { ObjectId } from "mongodb";
import { CheckoutClient, type CheckoutInitialUser } from "@/components/checkout/CheckoutClient";
import { getSettings } from "@/lib/settings";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Checkout",
  description: "Complete your ArtCanvas order with secure Razorpay payment.",
};

export default async function CheckoutPage() {
  const [settings, session] = await Promise.all([getSettings(), getSession()]);

  let initialUser: CheckoutInitialUser | null = null;
  if (session) {
    initialUser = {
      name: session.name,
      email: session.email,
      isLoggedIn: true,
    };
    try {
      if (ObjectId.isValid(session.id)) {
        const db = await getDb();
        const userDoc = await db
          .collection("users")
          .findOne(
            { _id: new ObjectId(session.id) },
            { projection: { name: 1, email: 1, phone: 1, address: 1, city: 1, state: 1, postalCode: 1 } }
          );
        if (userDoc) {
          initialUser = {
            name: String(userDoc.name || session.name),
            email: String(userDoc.email || session.email),
            phone: typeof userDoc.phone === "string" ? userDoc.phone : "",
            address: typeof userDoc.address === "string" ? userDoc.address : "",
            city: typeof userDoc.city === "string" ? userDoc.city : "",
            state: typeof userDoc.state === "string" ? userDoc.state : "",
            postalCode: typeof userDoc.postalCode === "string" ? userDoc.postalCode : "",
            isLoggedIn: true,
          };
        }
      }
    } catch {}
  }

  return (
    <CheckoutClient
      freeShippingThreshold={settings.freeShippingThreshold}
      shippingFee={settings.shippingFee}
      initialUser={initialUser}
    />
  );
}
