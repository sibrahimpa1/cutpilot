/** Two strips meeting at a cut, with the playhead on it. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden>
      <path d="M1 6h7v8H1zM12 6h7v8h-7z" fill="var(--ink)" />
      <path d="M10 1v18" stroke="var(--cyan)" strokeWidth="2" />
    </svg>
  );
}
