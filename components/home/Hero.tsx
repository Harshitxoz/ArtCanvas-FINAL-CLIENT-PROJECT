import Image from "next/image";
import Link from "next/link";

export function Hero({
  headline,
  subheadline,
  heroImageUrl,
}: {
  headline?: string;
  subheadline?: string;
  heroImageUrl?: string;
}) {
  const title = headline?.trim() ? headline.trim() : "Bring Art Into Your Life";
  const subtitle = subheadline?.trim()
    ? subheadline.trim()
    : "Discover original hand-painted canvases and premium prints that make your space feel like yours.";
  const src = heroImageUrl?.trim() ? heroImageUrl.trim() : "/images/hero.png";

  return (
    <section className="relative w-full overflow-hidden bg-[#e9dfd2]">
      <div className="relative min-h-[620px] md:min-h-[460px] lg:min-h-[580px]">
        <Image
          src={src}
          alt="Mountain artwork displayed in a warm modern interior"
          width={1376}
          height={768}
          priority
          sizes="100vw"
          className="block h-[620px] w-full object-cover md:h-[460px] lg:h-auto"
          style={{ objectPosition: "center 30%" }}
        />

        {/* Mobile readability gradient */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#171411]/75 via-[#171411]/30 to-transparent md:hidden"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#171411]/40 via-transparent to-transparent md:hidden"
        />

        {/* Tablet/Desktop readability gradient */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 hidden bg-gradient-to-r from-[#eee5da]/75 via-[#eee5da]/25 to-transparent md:block"
        />

        {/* Single unified content block (ensures single <h1> in DOM across all viewports) */}
        <div className="absolute inset-0 flex items-end px-4 pb-6 sm:px-6 sm:pb-8 md:items-center md:px-0 md:pb-0">
          <div className="mx-auto w-full max-w-7xl md:px-10 lg:px-12">
            <div className="max-w-xl md:max-w-[520px]">
              <p className="text-[10px] font-bold uppercase leading-4 tracking-[0.18em] text-[#d4a574] sm:text-[11px] sm:tracking-[0.2em] md:mb-3 md:text-[11px] md:tracking-[0.28em] md:text-[#a96218] lg:mb-4 lg:text-xs">
                Original Artwork · Made to Be Remembered
              </p>
              <h1 className="mt-3 break-words text-[clamp(1.5rem,7.2vw,1.9rem)] font-semibold leading-[1.12] tracking-[-0.02em] text-white drop-shadow-md md:mt-0 md:max-w-[520px] md:text-[32px] md:leading-[1.04] md:tracking-[-0.03em] md:text-[#171411] md:drop-shadow-none lg:text-[56px] lg:leading-[0.96] lg:tracking-[-0.045em]">
                {title}
              </h1>
              <p className="mt-3.5 text-[15px] leading-7 text-white/90 drop-shadow-sm sm:text-base md:mt-4 md:max-w-[500px] md:text-[15px] md:text-[#2e2924]/78 md:drop-shadow-none lg:mt-5 lg:text-[17px] lg:leading-8">
                {subtitle}
              </p>

              <div className="mt-6 flex flex-col gap-3 md:mt-5 md:flex-row md:flex-wrap lg:mt-7">
                <Link
                  href="/shop"
                  className="flex w-full items-center justify-center gap-2 rounded-full bg-[#a96218] px-5 py-3.5 text-center text-sm font-semibold text-white shadow-lg transition hover:bg-[#8f5315] active:scale-[0.98] md:w-auto md:py-3 md:shadow-md md:hover:-translate-y-0.5 lg:px-6 lg:py-3.5"
                >
                  Shop Artwork <span aria-hidden="true">→</span>
                </Link>
                <Link
                  href="/hand-painted"
                  className="flex w-full items-center justify-center gap-2 rounded-full border-2 border-white/40 bg-white/15 px-5 py-3.5 text-center text-sm font-semibold text-white backdrop-blur-sm transition hover:bg-white/25 active:scale-[0.98] md:w-auto md:border md:border-black/15 md:bg-white/35 md:py-3 md:text-[#171411] md:backdrop-blur-[2px] md:hover:bg-white/55 lg:px-6 lg:py-3.5"
                >
                  Explore Originals
                </Link>
              </div>

              <div className="mt-5 grid grid-cols-3 gap-0 rounded-b-2xl border border-white/10 bg-black/20 p-3 backdrop-blur-sm md:mt-6 md:max-w-[470px] md:rounded-none md:border-x-0 md:border-b-0 md:border-t md:border-black/10 md:bg-transparent md:p-0 md:pt-4 md:backdrop-blur-none lg:mt-8">
                <div className="min-w-0 pr-1 md:pr-4">
                  <div className="text-[12px] font-semibold text-white md:text-[13px] md:text-[#171411]">Original</div>
                  <div className="mt-0.5 text-[10px] leading-4 text-white/70 md:mt-1 md:text-[11px] md:text-[#2e2924]/65">
                    Hand-painted art
                  </div>
                </div>
                <div className="min-w-0 border-l border-white/20 px-1 md:border-black/10 md:px-4">
                  <div className="text-[12px] font-semibold text-white md:text-[13px] md:text-[#171411]">Secure</div>
                  <div className="mt-0.5 text-[10px] leading-4 text-white/70 md:mt-1 md:text-[11px] md:text-[#2e2924]/65">
                    Payments
                  </div>
                </div>
                <div className="min-w-0 border-l border-white/20 pl-1 md:border-black/10 md:pl-4">
                  <div className="text-[12px] font-semibold text-white md:text-[13px] md:text-[#171411]">Careful</div>
                  <div className="mt-0.5 text-[10px] leading-4 text-white/70 md:mt-1 md:text-[11px] md:text-[#2e2924]/65">
                    Packaging
                  </div>
                </div>
              </div>

              <div className="mt-5 hidden max-w-[360px] font-serif text-[17px] italic leading-relaxed text-[#a96218] md:block lg:mt-6 lg:text-xl">
                “Art turns houses into homes.”
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
