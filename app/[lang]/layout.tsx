import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { LanguageSwitcher } from "../../components/chat/language-switcher.tsx";
import { SiteHeader } from "../../components/chat/site-header.tsx";
import { getBookingUrl } from "../../lib/booking/url.ts";
import { PAGE_METADATA, resolveLocale } from "../../components/chat/copy.ts";
import { CHAT_LOCALES } from "../../lib/chat/request.ts";
import "../globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
});

/**
 * The locale is the route (S9, L34), and this is the root layout, so it is the one place that can render
 * `<html lang>` per language in the SERVED markup. One static page per locale; `/` redirects to `/en` from
 * `next.config.ts`. A segment that is not a locale is a 404, never English served under a foreign URL.
 */
export function generateStaticParams() {
  return CHAT_LOCALES.map((lang) => ({ lang }));
}

export async function generateMetadata({ params }: LayoutProps<"/[lang]">): Promise<Metadata> {
  const locale = resolveLocale((await params).lang);
  if (!locale) notFound();
  return PAGE_METADATA[locale];
}

export default async function RootLayout({ children, params }: LayoutProps<"/[lang]">) {
  const locale = resolveLocale((await params).lang);
  if (!locale) notFound();

  return (
    <html
      lang={locale}
      className={`${inter.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body className="group/body relative flex min-h-full flex-col">
        <SiteHeader locale={locale} bookingEnabled={getBookingUrl() !== undefined}>
          <LanguageSwitcher locale={locale} />
        </SiteHeader>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
