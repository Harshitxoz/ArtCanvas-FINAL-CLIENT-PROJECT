"use client";

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl px-4 py-20 text-center">
      <h1 className="font-serif text-4xl font-bold">Something went wrong</h1>
      <p className="mt-3 text-black/60">
        We encountered an unexpected issue while loading this page. Please try again.
      </p>
      <button
        type="button"
        onClick={() => reset()}
        className="mt-6 rounded-full bg-[#9a5d19] px-6 py-3 font-semibold text-white transition hover:bg-[#7f4b12]"
      >
        Try again
      </button>
    </div>
  );
}
