import { Check } from "lucide-react";
import type * as React from "react";
import { useEffect, useId } from "react";

import { cn } from "~/lib/utils";
import { holdThemeCssBack } from "~/state/theme";

export interface GateProgress {
  readonly current: number;
  readonly total: number;
}

function segmentTone(index: number, current: number): string {
  if (index === current) return "bg-fg";
  if (index < current) return "bg-muted";
  return "bg-hairline-strong";
}

/** A first-run or problem screen in place of the app: optional stepper, title, lead, and body. */
export function GateScreen({
  title,
  lead,
  progress = null,
  children,
}: {
  readonly title: string;
  readonly lead?: string;
  readonly progress?: GateProgress | null;
  readonly children?: React.ReactNode;
}) {
  useEffect(holdThemeCssBack, []);
  return (
    <div className="app-drag flex h-full items-center justify-center bg-ground px-6">
      <div className="app-no-drag flex w-full max-w-[25.25rem] flex-col items-start" data-gate="">
        {progress !== null && progress.total > 1 ? (
          <div className="mb-5.5 flex items-center gap-1.5" aria-hidden="true" data-gate-stepper="">
            {Array.from({ length: progress.total }, (_, index) => (
              <span
                key={index}
                className={cn(
                  "h-0.5 w-6 rounded-full transition-colors duration-180 ease-(--ease-out-quick)",
                  segmentTone(index, progress.current),
                )}
              />
            ))}
          </div>
        ) : null}
        <h1 className="text-balance text-title text-fg">{title}</h1>
        {lead === undefined ? null : (
          <p className="mt-2 text-pretty text-ui leading-[21px] text-secondary">{lead}</p>
        )}
        {children}
      </div>
    </div>
  );
}

export function GatePlate({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="mt-5.5 w-full divide-y divide-composer-divider overflow-hidden rounded-popover border border-composer-border bg-composer">
      {children}
    </div>
  );
}

export function GateRow({ children }: { readonly children: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3 px-3.5 py-3">{children}</div>;
}

export function GateStatusCircle({
  done,
  label,
}: {
  readonly done: boolean;
  readonly label: string;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      data-checked={done ? "true" : "false"}
      className={cn(
        "inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] transition-[background-color,border-color,color] duration-150 ease-(--ease-out-quick)",
        done ? "border-fg bg-fg text-ground" : "border-icon/35 bg-transparent text-transparent",
      )}
    >
      <Check
        size={11}
        strokeWidth={3.2}
        aria-hidden="true"
        className={cn(
          "transition-[opacity,scale] duration-150 ease-(--ease-out-quick)",
          done ? "scale-100 opacity-100" : "scale-75 opacity-0",
        )}
      />
    </span>
  );
}

export function MaildustAppIcon() {
  const id = useId();
  return (
    <svg className="size-[26px] shrink-0" viewBox="0 0 512 512" aria-hidden="true">
      <defs>
        <linearGradient
          id={`${id}-bg`}
          x1="0"
          y1="0"
          x2="0"
          y2="512"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#2d2e34" />
          <stop offset="1" stopColor="#0f0f12" />
        </linearGradient>
        <linearGradient
          id={`${id}-rim`}
          x1="0"
          y1="0"
          x2="0"
          y2="512"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.34" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.12" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0.08" />
        </linearGradient>
        <linearGradient
          id={`${id}-w`}
          x1="0"
          y1="110"
          x2="0"
          y2="402"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#bfc4cf" />
        </linearGradient>
        <linearGradient
          id={`${id}-a`}
          x1="0"
          y1="110"
          x2="0"
          y2="402"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#a9baec" />
          <stop offset="1" stopColor="#7b90cf" />
        </linearGradient>
        <mask id={`${id}-m`} maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <rect width="512" height="512" fill="#ffffff" />
          <path
            d="M96 140L256 264L416 140"
            fill="none"
            stroke="#000000"
            strokeWidth="22"
            strokeLinejoin="round"
          />
          <circle cx="256" cy="492" r="202" fill="#000000" />
        </mask>
        <clipPath id={`${id}-c`}>
          <rect x="116" y="156" width="280" height="200" rx="38" />
        </clipPath>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${id}-bg)`} />
      <rect
        x="4"
        y="4"
        width="504"
        height="504"
        rx="112"
        fill="none"
        stroke={`url(#${id}-rim)`}
        strokeWidth="8"
      />
      <g transform="translate(256 256) scale(1.2) translate(-256 -256)">
        <rect
          x="116"
          y="156"
          width="280"
          height="200"
          rx="38"
          fill={`url(#${id}-w)`}
          mask={`url(#${id}-m)`}
        />
        <circle cx="256" cy="492" r="180" fill={`url(#${id}-a)`} clipPath={`url(#${id}-c)`} />
      </g>
    </svg>
  );
}

export function AppleMailAppIcon() {
  const id = useId();
  return (
    <svg className="size-[26px] shrink-0" viewBox="0 0 512 512" aria-hidden="true">
      <defs>
        <linearGradient
          id={`${id}-bg`}
          x1="0"
          y1="0"
          x2="0"
          y2="512"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#47bbff" />
          <stop offset="0.52" stopColor="#1f89fb" />
          <stop offset="1" stopColor="#1566e8" />
        </linearGradient>
        <linearGradient
          id={`${id}-rim`}
          x1="0"
          y1="0"
          x2="0"
          y2="512"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.35" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.12" />
        </linearGradient>
        <linearGradient
          id={`${id}-env`}
          x1="0"
          y1="142"
          x2="0"
          y2="372"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#eef5ff" />
        </linearGradient>
        <clipPath id={`${id}-clip`}>
          <rect x="86" y="142" width="340" height="228" rx="22" />
        </clipPath>
      </defs>
      <rect width="512" height="512" rx="116" fill={`url(#${id}-bg)`} />
      <rect
        x="4"
        y="4"
        width="504"
        height="504"
        rx="112"
        fill="none"
        stroke={`url(#${id}-rim)`}
        strokeWidth="8"
      />
      <g clipPath={`url(#${id}-clip)`}>
        <rect x="86" y="142" width="340" height="228" rx="22" fill={`url(#${id}-env)`} />
        <path
          d="M86 370 L214 256 L298 256 L426 370"
          fill="none"
          stroke="#9fc6f7"
          strokeWidth="11"
          strokeLinejoin="round"
        />
        <path
          d="M82 146 L256 286 L430 146"
          fill="none"
          stroke="#b7d5fb"
          strokeWidth="16"
          strokeLinejoin="round"
        />
        <path d="M82 142 L256 276 L430 142 Z" fill="#ffffff" />
        <path
          d="M82 142 L256 276 L430 142"
          fill="none"
          stroke="#6aa9f4"
          strokeWidth="10"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}
