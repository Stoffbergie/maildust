import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "~/lib/utils";

const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-default items-center justify-center gap-1.5 whitespace-nowrap rounded-md border font-medium outline-none transition-[background-color,color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    defaultVariants: { size: "default", variant: "outline" },
    variants: {
      size: {
        default: "h-7 px-2.5 text-[13px]",
        sm: "h-6 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-8 px-3.5 text-[13px]",
        icon: "size-7",
        "icon-sm": "size-6 [&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground shadow-xs hover:bg-primary/90 active:bg-primary/85",
        outline:
          "border-input bg-background text-foreground shadow-xs hover:bg-accent active:bg-muted dark:bg-white/[0.04] dark:hover:bg-white/[0.08]",
        ghost:
          "border-transparent text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground active:bg-foreground/[0.09] data-[pressed]:bg-foreground/[0.08] data-[pressed]:text-foreground",
        destructive:
          "border-transparent bg-destructive text-white shadow-xs hover:bg-destructive/90",
        link: "h-auto border-transparent px-0 text-primary hover:underline",
      },
    },
  },
);

type ButtonProps = useRender.ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

function Button({ className, variant, size, render, ...props }: ButtonProps) {
  const defaultProps = {
    className: cn(buttonVariants({ size, variant }), className),
    "data-slot": "button",
    type: render === undefined ? ("button" as const) : undefined,
  };
  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export { Button, buttonVariants };
