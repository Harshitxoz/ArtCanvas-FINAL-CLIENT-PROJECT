import { CartClient } from "@/components/cart/CartClient";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Shopping Cart",
  description: "Review your selected canvas artworks and proceed to secure checkout.",
};

export default async function CartPage() {
  const settings = await getSettings();
  return (
    <CartClient
      freeShippingThreshold={settings.freeShippingThreshold}
      shippingFee={settings.shippingFee}
    />
  );
}
