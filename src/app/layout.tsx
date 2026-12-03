import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Inter } from "next/font/google";
import "./globals.css";
import { DEFAULT_MARK, markSvg } from "@/components/app/brand/mark";
import { cn } from "@/lib/utils";

// the first-paint mark: a light rain over the umbrella, drops animated by CSS
const SPLASH = markSvg({ ...DEFAULT_MARK, rain: 3 }, "s", true);

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Dryline — Jakarta",
  description:
    "Weather-aware public transport routes for Jakarta: the fastest trip vs the driest, with raincoat alerts.",
  appleWebApp: { capable: true, title: "Dryline", statusBarStyle: "default" },
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0284c7",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="id"
      // browser extensions add attributes to <html> before hydration
      suppressHydrationWarning
      className={cn(
        "h-full",
        "antialiased",
        geistSans.variable,
        geistMono.variable,
        "font-sans",
        inter.variable,
      )}
    >
      <body className="min-h-full flex flex-col">
        <div id="w-splash" aria-hidden="true">
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: our own static SVG */}
          <div dangerouslySetInnerHTML={{ __html: SPLASH }} />
          <p>Dryline</p>
          <div className="w-bar" />
        </div>
        {children}
      </body>
    </html>
  );
}
