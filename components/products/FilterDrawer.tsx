"use client";
import { useEffect, useRef, useState } from "react";
import { Filter, X } from "lucide-react";
import { FilterSidebar } from "./ProductFilters";

export function FilterDrawer({
  activeCount,
  basePath = "/shop",
  lockedType,
  lockedCategory,
  categories,
}: {
  activeCount: number;
  basePath?: string;
  lockedType?: string;
  lockedCategory?: string;
  categories?: { slug: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function handleClose() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        className="inline-flex items-center gap-2 rounded-full border border-black/10 bg-white px-4 py-2.5 text-sm font-semibold hover:bg-[#9a5d19]/5 lg:hidden"
      >
        <Filter size={18} /> Filters{" "}
        {activeCount ? (
          <span className="grid h-5 min-w-[20px] place-items-center rounded-full bg-[#9a5d19] px-1 text-[10px] font-bold text-white">
            {activeCount}
          </span>
        ) : null}
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 grid h-auto max-h-full w-full place-items-start overflow-y-auto overscroll-contain bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Filters"
          onClick={handleClose}
        >
          <div className="mx-auto w-full max-w-2xl rounded-3xl bg-[#f9f5f0] p-1 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="relative rounded-2xl bg-white p-6">
              <button
                ref={closeRef}
                type="button"
                onClick={handleClose}
                className="absolute right-4 top-4 rounded-full p-1 text-black/60 hover:text-black focus-visible:outline-2 focus-visible:outline-[#9a5d19]"
                aria-label="Close filters"
              >
                <X size={20} />
              </button>
              <FilterSidebar
                idPrefix="mobile"
                basePath={basePath}
                lockedType={lockedType}
                lockedCategory={lockedCategory}
                categories={categories}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
