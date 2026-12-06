"use client";
import { useState } from "react";
import Link from "next/link";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { toast } from "sonner";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const r = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Request failed");
      setSent(true);
      toast.success(d.message || "Reset instructions sent if the account exists.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to send reset link");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mx-auto max-w-md px-4 py-14 sm:py-16">
      <h1 className="text-3xl font-bold sm:text-4xl">Forgot password</h1>
      <p className="mt-2 text-black/65">
        Enter the email linked to your account and we&apos;ll send a reset link.
      </p>

      {sent ? (
        <div className="mt-8 rounded-3xl bg-white p-7 shadow-sm">
          <p className="text-sm leading-6 text-black/75">
            If an account exists for <span className="font-semibold">{email}</span>, a password reset
            link has been sent. Please check your inbox and spam folder.
          </p>
          <Link
            href="/login"
            className="mt-5 inline-block rounded-full bg-[#9a5d19] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#7f4b12]"
          >
            Back to Sign In
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-8 grid gap-4 rounded-3xl bg-white p-7 shadow-sm">
          <label className="text-sm font-semibold">
            Email
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <Button disabled={loading}>{loading ? "Sending…" : "Send Reset Link"}</Button>
          <p className="text-center text-sm text-black/65">
            Remembered your password?{" "}
            <Link className="font-semibold text-[#9a5d19]" href="/login">
              Sign in
            </Link>
          </p>
        </form>
      )}
    </section>
  );
}
