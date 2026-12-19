import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "@/hubkit/hubkit.css";
import "./globals.css";

const sans = Plus_Jakarta_Sans({ variable: "--font-hub", subsets: ["latin"] });

export const metadata: Metadata = { title: "AI Chat · adua.my.id" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: kelas sb-collapsed dan data-theme/data-font dipasang skrip sebelum React jalan.
    <html lang="id" className={sans.variable} suppressHydrationWarning>
      <head>
        {/* Pasang sidebar terlipat, tema, dan ukuran font sebelum render pertama supaya tidak berkedip. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var d=document.documentElement;if(localStorage.getItem("sidebar-collapsed")==="1")d.classList.add("sb-collapsed");var t=localStorage.getItem("chat-theme");if(t==="light")d.dataset.theme="light";var f=localStorage.getItem("chat-font");if(f==="s"||f==="l"||f==="xl")d.dataset.font=f}catch(e){}`,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
