import type { Metadata } from "next"
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google"

import { Providers } from "@/app/_components/providers"
import { TooltipProvider } from "@/components/ui/tooltip"

import "./globals.css"

/**
 * IBM Plex. Its drafting lineage belongs next to floor plans and site maps, and
 * it stays legible at the 11–13px this interface actually lives at.
 *
 * The mono is not decoration: confidence, dimensions and counts are set in it so
 * they line up into columns you can scan. Proportional figures do not.
 */
const sans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-plex-sans",
  display: "swap",
})

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
  display: "swap",
})

export const metadata: Metadata = {
  title: "Brochure Extractor",
  description: "Pull images out of real-estate brochures and sort them",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // next-themes sets the class before paint; suppress the expected mismatch.
    <html lang="en" suppressHydrationWarning className={`${sans.variable} ${mono.variable}`}>
      <body className="bg-background text-foreground antialiased">
        <Providers>
          <TooltipProvider>{children}</TooltipProvider>
        </Providers>
      </body>
    </html>
  )
}
