// Every word the tour ("Show me around") says, and the Example planet's name.
import { modifier } from "../data/platform";
import { TOUR_STOPS } from "../state/app-state";

export type TourStopId = "sun" | "planet" | "search" | "rail" | "status";

export interface TourStop {
  id: TourStopId;
  title: string;
  text: string;
  /** Said instead of `text` when the stop shows the Example planet (no project yet). */
  exampleText?: string;
}

export const TOUR: readonly TourStop[] = [
  {
    id: "sun",
    title: "About me",
    text: "The cloud at the centre holds your personal memories. Click it to read or organize them.",
  },
  {
    id: "planet",
    title: "A project and its memories",
    text: "A star is a project. Its planets are topics, and the moons are memories. Drag to rotate and scroll to zoom.",
    exampleText:
      "Each new project adds a star to your galaxy. This example goes away when the tour ends.",
  },
  {
    id: "search",
    title: "Search everything",
    text: `Find any memory, project or session. Press ${modifier} K from anywhere.`,
  },
  {
    id: "rail",
    title: "The sidebar",
    text: "Open a project for its knowledge and handoffs. Find original memories under Knowledge → More → All memories and personal notes in You & General.",
  },
  {
    id: "status",
    title: "Status",
    text: "When an agent needs you or a job is running, a short note shows here, above Settings. Click it for the details.",
  },
];

if (TOUR.length !== TOUR_STOPS) throw new Error("The tour's copy and TOUR_STOPS disagree");

export const TOUR_COPY = {
  /** The palette command and the Settings button that start the tour. */
  command: "Show me around",
  commandKeywords: "tour help guide onboarding",
  /** Settings → About's row. */
  settingsTitle: "Tour",
  settingsText: "A short tour of search, the sidebar and the status.",
  settingsButton: "Show me around",
  /** The popover's controls. */
  next: "Next",
  back: "Back",
  done: "Done",
  close: "Close the tour",
  /** The popover's dialog name for screen readers. */
  dialog: "Tour",
  count: (n: number, of: number) => `${n} of ${of}`,
  /** The Example planet's name in the space. */
  example: "Example",
} as const;
