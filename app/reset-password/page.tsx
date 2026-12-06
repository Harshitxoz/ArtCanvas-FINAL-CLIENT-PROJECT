"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { toast } from "sonner";

function ResetPasswordForm() {
  const params = useSearchParams();
  const router = useRouter();
  const token = params.get("token") || "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      toast.error("Reset token is missing from the URL.");
      return;
    }
    if (password !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const r = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Unable to reset password");
      toast.success("Password updated. Please sign in.");
      router.push("/login");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Password reset failed");
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <div className="mt-8 rounded-3xl bg-white p-7 shadow-sm">
        <p className="text-sm text-red-700">This password reset link is missing a valid token.</p>
        <Link
          href="/forgot-password"
          className="mt-4 inline-block rounded-full bg-[#9a5d19] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#7f4b12]"
        >
          Request a new reset link
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="mt-8 grid gap-4 rounded-3xl bg-white p-7 shadow-sm">
      <label className="text-sm font-semibold">
        New Password
        <Input
          type="password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className="mt-1 block text-xs font-normal text-black/65">
          Minimum 8 characters with at least one letter and one number.
        </span>
      </label>
      <label className="text-sm font-semibold">
        Confirm Password
        <Input
          type="password"
          required
          minLength={8}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      <Button disabled={loading}>{loading ? "Updating…" : "Update Password"}</Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <section className="mx-auto max-w-md px-4 py-14 sm:py-16">
      <h1 className="text-3xl font-bold sm:text-4xl">Reset password</h1>
      <p className="mt-2 text-black/65">Choose a strong new password for your account.</p>
      <Suspense fallback={<div className="mt-8 rounded-3xl bg-white p-7 shadow-sm text-center text-sm text-black/50">Loading…</div>}>
        <ResetPasswordForm />
      </Suspense>
    </section>
  );
}
