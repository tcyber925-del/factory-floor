export default function Skeleton({ height = 16, className = '' }: { height?: number; className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-lg bg-[var(--hairline)] ${className}`}
      style={{ height }}
      aria-hidden="true"
    />
  );
}
