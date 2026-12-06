"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { LogOut, Save, KeyRound } from "lucide-react";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";

interface InitialProfile {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
}

export function AccountProfileClient({ initial }: { initial: InitialProfile }) {
  const router = useRouter();
  const [profile, setProfile] = useState(initial);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: profile.name,
          phone: profile.phone,
          address: profile.address,
          city: profile.city,
          state: profile.state,
          postalCode: profile.postalCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update profile");
      toast.success("Profile saved");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Profile update failed");
    } finally {
      setSavingProfile(false);
    }
  }

  async function updatePassword(e: React.FormEvent) {
    e.preventDefault();
    setSavingPassword(true);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update password");
      toast.success("Password updated");
      setCurrentPassword("");
      setNewPassword("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Password change failed");
    } finally {
      setSavingPassword(false);
    }
  }

  async function signOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      toast.success("Signed out");
      router.push("/login");
      router.refresh();
    } catch {
      toast.error("Failed to sign out");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="mt-8 grid gap-6">
      <form onSubmit={saveProfile} className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/8 pb-4">
          <div>
            <h2 className="font-serif text-2xl font-bold text-neutral-900">Profile &amp; Saved Shipping Details</h2>
            <p className="text-xs text-black/55">Used to prefill your checkout shipping address.</p>
          </div>
          <button
            type="button"
            onClick={signOut}
            disabled={signingOut}
            className="inline-flex items-center gap-2 rounded-full border border-black/15 px-4 py-2 text-xs font-semibold text-neutral-800 transition hover:bg-black/5 disabled:opacity-50"
          >
            <LogOut size={14} /> {signingOut ? "Signing out…" : "Sign Out"}
          </button>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-semibold">
            Full Name
            <Input
              required
              minLength={2}
              value={profile.name}
              onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
            />
          </label>
          <label className="text-sm font-semibold">
            Phone Number
            <Input
              type="tel"
              value={profile.phone}
              onChange={(e) => setProfile((p) => ({ ...p, phone: e.target.value }))}
              placeholder="+91 98765 43210"
            />
          </label>
          <label className="text-sm font-semibold sm:col-span-2">
            Street Address
            <Input
              value={profile.address}
              onChange={(e) => setProfile((p) => ({ ...p, address: e.target.value }))}
              placeholder="House/Flat no., Street, Locality"
            />
          </label>
          <label className="text-sm font-semibold">
            City
            <Input
              value={profile.city}
              onChange={(e) => setProfile((p) => ({ ...p, city: e.target.value }))}
            />
          </label>
          <label className="text-sm font-semibold">
            State
            <Input
              value={profile.state}
              onChange={(e) => setProfile((p) => ({ ...p, state: e.target.value }))}
            />
          </label>
          <label className="text-sm font-semibold">
            Postal Code
            <Input
              value={profile.postalCode}
              onChange={(e) => setProfile((p) => ({ ...p, postalCode: e.target.value }))}
            />
          </label>
        </div>

        <div className="mt-5">
          <Button type="submit" disabled={savingProfile} className="inline-flex items-center gap-2">
            <Save size={15} /> {savingProfile ? "Saving…" : "Save Profile"}
          </Button>
        </div>
      </form>

      <form onSubmit={updatePassword} className="rounded-3xl border border-black/8 bg-white p-6 shadow-sm sm:p-8">
        <h2 className="font-serif text-2xl font-bold text-neutral-900">Change Password</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-semibold">
            Current Password
            <Input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </label>
          <label className="text-sm font-semibold">
            New Password
            <Input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </label>
        </div>
        <div className="mt-5">
          <Button type="submit" disabled={savingPassword} className="inline-flex items-center gap-2">
            <KeyRound size={15} /> {savingPassword ? "Updating…" : "Update Password"}
          </Button>
        </div>
      </form>
    </div>
  );
}
