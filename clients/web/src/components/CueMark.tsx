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
      <rect width="24" height="24" rx="6" fill="#1C1917" />
      <rect x="5.5" y="7.5" width="7" height="2" rx="1" fill="#E6E1D6" />
      <rect x="5.5" y="14.5" width="9.5" height="2" rx="1" fill="#A8A29E" />
      <circle cx="16.5" cy="8.5" r="2.6" fill="#C84B31" />
    </svg>
  );
}
