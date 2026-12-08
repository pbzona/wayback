import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { When } from "@/components/visuals";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Wayback",
  description: "Open any past production deployment of a Vercel project by date.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        <header className="border-b border-gray-300">
          <div className="mx-auto flex h-14 w-full max-w-[720px] items-center justify-between px-6">
            <Link href="/" className="flex items-center gap-2 no-underline">
              <span className="h-2 w-2 rounded-full bg-amber-700" aria-hidden />
              <span className="text-heading-16">Wayback</span>
            </Link>
            <span className="text-label-13-mono text-gray-900">
              <When />
              {".wayback.<your domain>"}
            </span>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[720px] flex-1 px-6 py-10">{children}</main>
      </body>
    </html>
  );
}
