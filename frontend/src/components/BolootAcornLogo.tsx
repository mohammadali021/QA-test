interface Props {
  className?: string;
}

export default function BolootAcornLogo({ className = "h-20 w-20" }: Props) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <defs>
        <linearGradient id="boloot-nut" x1="32" y1="28" x2="32" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.92" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.72" />
        </linearGradient>
        <linearGradient id="boloot-cap" x1="32" y1="10" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="1" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.85" />
        </linearGradient>
      </defs>

      <path
        d="M32 4c0 3.2-.4 5.2 0 7.2"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity="0.9"
      />

      <path
        d="M34 7.5c4.5-2.2 9.2-.6 10.5 2.8-3.2 1.4-7.2.4-10.5-2.8Z"
        fill="currentColor"
        opacity="0.55"
      />
      <path
        d="M35 8.2c2.8-.2 5.4.6 7.2 1.8"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.35"
      />

      <path
        d="M18.5 30.5
           C17 36 17.5 43.5 21.5 50
           C25.2 56 29.8 59.5 32 60.5
           C34.2 59.5 38.8 56 42.5 50
           C46.5 43.5 47 36 45.5 30.5
           C41 28.8 36.5 28 32 28
           C27.5 28 23 28.8 18.5 30.5Z"
        fill="url(#boloot-nut)"
      />

      <path
        d="M24 34c1.5 6 2.2 12.5 1.2 19"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.18"
      />

      <path
        d="M32 11.5
           C21 11.5 13.5 17.5 12 25.5
           C11.4 28.2 12.2 30.5 14 32
           C19.5 29.8 25.5 28.5 32 28.5
           C38.5 28.5 44.5 29.8 50 32
           C51.8 30.5 52.6 28.2 52 25.5
           C50.5 17.5 43 11.5 32 11.5Z"
        fill="url(#boloot-cap)"
      />

      <g stroke="currentColor" strokeWidth="1" strokeLinecap="round" opacity="0.28">
        <path d="M16 22c5-3.5 10.5-5.5 16-5.5s11 2 16 5.5" />
        <path d="M15 26c5.5-3 11.5-4.5 17-4.5s11.5 1.5 17 4.5" />
        <path d="M15.5 29.5c5.2-2.2 10.8-3.3 16.5-3.3s11.3 1.1 16.5 3.3" />
        <path d="M22 15.5c-1.5 4-2.2 8-2.2 12" />
        <path d="M27 13.8c-1 4.2-1.4 8.5-1.2 13" />
        <path d="M32 13.2c0 4.5 0 9 0 14" />
        <path d="M37 13.8c1 4.2 1.4 8.5 1.2 13" />
        <path d="M42 15.5c1.5 4 2.2 8 2.2 12" />
      </g>

      <path
        d="M14.5 31.2c5.5-2 11.5-3 17.5-3s12 1 17.5 3"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.35"
      />

      <ellipse cx="32" cy="59.2" rx="2.2" ry="1.4" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

