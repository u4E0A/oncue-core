import { useId } from "react";

export function CueMark({ className = "h-6 w-6" }: { className?: string }) {
  const uid = useId();
  const titleId = `${uid}-title`;
  const bgId = `${uid}-bg`;
  const rimId = `${uid}-rim`;
  const barTopId = `${uid}-bar-top`;
  const barBotId = `${uid}-bar-bot`;
  const dotId = `${uid}-dot`;
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-labelledby={titleId}
      className={className}
    >
      <title id={titleId}>OnCue</title>
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E293B" />
          <stop offset="52%" stopColor="#0F172A" />
          <stop offset="100%" stopColor="#090F1D" />
        </linearGradient>
        <linearGradient id={rimId} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.03" />
        </linearGradient>
        <linearGradient id={barTopId} x1="13" y1="18.5" x2="34" y2="25.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F1F5F9" />
          <stop offset="100%" stopColor="#E2E8F0" />
        </linearGradient>
        <linearGradient id={barBotId} x1="13" y1="38.5" x2="40" y2="45.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#CBD5E1" />
          <stop offset="100%" stopColor="#94A3B8" />
        </linearGradient>
        <linearGradient id={dotId} x1="38.5" y1="15.5" x2="51.5" y2="28.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="55%" stopColor="#06B6D4" />
          <stop offset="100%" stopColor="#0891B2" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${bgId})`} />
      <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" stroke={`url(#${rimId})`} strokeWidth="1.5" />
      <rect x="13" y="18.5" width="21" height="7" rx="3.5" fill={`url(#${barTopId})`} />
      <circle cx="45" cy="22" r="10.5" fill="#22D3EE" fillOpacity="0.18" />
      <circle cx="45" cy="22" r="6.5" fill={`url(#${dotId})`} />
      <rect x="16.5" y="28.5" width="2.5" height="7" rx="1.25" fill="#38BDF8" fillOpacity="0.38" />
      <rect x="13" y="38.5" width="27" height="7" rx="3.5" fill={`url(#${barBotId})`} />
      <rect x="44" y="38.5" width="7.5" height="7" rx="3.5" fill="#22D3EE" fillOpacity="0.45" />
    </svg>
  );
}
