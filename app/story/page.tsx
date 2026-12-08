import { StoryApp } from "@/components/story-app";
import { availableModes } from "@/lib/modes";

export const dynamic = "force-dynamic";

export const metadata = { title: "Storyboard" };

export default function StoryPage() {
  return <StoryApp modes={availableModes()} />;
}
