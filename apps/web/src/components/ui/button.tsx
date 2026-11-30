import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "~/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-60",
  {
    defaultVariants: { variant: "outline", size: "sm" },
    variants: {
      variant: {
        outline: "border-border bg-background text-foreground hover:bg-muted",
        ghost: "border-transparent text-foreground hover:bg-muted",
      },
      size: {
        sm: "h-7 px-2.5",
      },
    },
  },
);

export function Button({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof BaseButton> & VariantProps<typeof buttonVariants>) {
  return <BaseButton className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
