/** The Archive mark from build/icon.svg, without the desktop tile. */
export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" focusable="false" aria-hidden="true">
      <path
        d="M42 138v-20a86 86 0 0 1 172 0v20 M85 132v-14a43 43 0 0 1 86 0v14 M128 118v59 M28 179c40 0 76 16 100 44 24-28 60-44 100-44"
        stroke="currentColor"
        strokeWidth="22"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}
