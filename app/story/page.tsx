import { Suspense } from "react";
import { StoryApp } from "@/components/story-app";
import { availableModes } from "@/lib/modes";

export const dynamic = "force-dynamic";

export const metadata = { title: "Storyboard · adua.my.id" };

export default function StoryPage() {
  // Storyboard memakai satu model per permintaan: mode "best" tidak dipakai di sini.
  return (
    <Suspense>
      <StoryApp modes={availableModes().filter((m) => m !== "best")} />
    </Suspense>
  );
}
