import type { Metadata } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const grotesk = Space_Grotesk({ subsets: ["latin"], variable: "--font-grotesk" });

export const metadata: Metadata = {
  title: "GamePlan: Soccer Tactics Intelligence",
  description: "Machine learning that discovers soccer tactical styles, finds which tactics beat which, and generates game plans against any opponent.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${grotesk.variable}`}>
      <body className="min-h-screen">
        <Nav />
        <main className="mx-auto max-w-7xl px-4 pb-24 sm:px-6">{children}</main>
        <footer className="border-t border-line py-8 text-center text-xs text-muted">
          <p>
            GamePlan. Data:{" "}
            <a className="underline hover:text-text" href="https://github.com/statsbomb/open-data" target="_blank" rel="noreferrer">StatsBomb Open Data</a>
            {" "}(Big-5 leagues, 2015/16). Live Mode tracking:{" "}
            <a className="underline hover:text-text" href="https://github.com/metrica-sports/sample-data" target="_blank" rel="noreferrer">Metrica Sports sample data</a>. Not affiliated with StatsBomb, Metrica Sports or any club.
          </p>
        </footer>
      </body>
    </html>
  );
}
