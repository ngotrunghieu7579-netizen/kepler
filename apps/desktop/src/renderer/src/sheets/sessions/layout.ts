import { fitSize } from "../../components/sizes";

const LIST_MIN = 250;
const RAIL_MIN = 176;
const READER_MIN = 300;

/** The grid has 10px outer padding on both sides. Its columns include their
 *  trailing gutter. A smaller window fits the stored widths without rewriting them. */
export function sessionLayout(
  width: number,
  rail: number | null,
  list: number | null,
  showRail = true,
  preview = true,
) {
  const room = width - 20;
  const compact = width <= 960;
  const roomForReader = width > 640;
  const showReader = roomForReader && preview;
  const railWidth = !showRail
    ? 0
    : compact
      ? 60
      : fitSize(rail ?? 216, RAIL_MIN, Math.min(340, room - LIST_MIN - READER_MIN));
  const listMax = Math.min(640, room - railWidth - READER_MIN);
  const listWidth = showReader
    ? fitSize(list ?? (compact ? 320 : 400), LIST_MIN, listMax)
    : Math.max(0, room - railWidth);
  return {
    roomForReader,
    showReader,
    rail: {
      width: railWidth,
      min: RAIL_MIN,
      max: Math.min(340, room - (showReader ? READER_MIN + listWidth : LIST_MIN)),
      resizable: showRail && !compact,
    },
    list: { width: listWidth, min: LIST_MIN, max: listMax, resizable: showReader },
  };
}
