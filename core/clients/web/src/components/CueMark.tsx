import { useId } from "react";

export function CueMark({ className = "h-6 w-6" }: { className?: string }) {
  const id = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-labelledby={id}
      className={className}
    >
      <title id={id}>OnCue</title>
      <rect width="24" height="24" rx="6" fill="#0F172A" />
      <rect x="5.5" y="7.5" width="7" height="2" rx="1" fill="#E2E8F0" />
      <rect x="5.5" y="14.5" width="9.5" height="2" rx="1" fill="#94A3B8" />
      <circle cx="16.5" cy="8.5" r="2.6" fill="#06B6D4" />
    </svg>
  );
}
