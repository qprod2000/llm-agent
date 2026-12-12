import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "AI Chat · adua.my.id" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: kelas sb-collapsed dipasang skrip sebelum React jalan.
    <html lang="id" suppressHydrationWarning>
      <head>
        {/* Pasang status sidebar terlipat sebelum render pertama supaya tidak berkedip. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(localStorage.getItem("sidebar-collapsed")==="1")document.documentElement.classList.add("sb-collapsed")}catch(e){}`,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
