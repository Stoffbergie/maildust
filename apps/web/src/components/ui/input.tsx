import { Input as InputPrimitive } from "@base-ui/react/input";

import { cn } from "~/lib/utils";

function Input({ className, ...props }: InputPrimitive.Props) {
  return (
    <InputPrimitive
      className={cn(
        "h-7 w-full min-w-0 select-text rounded-md border border-input bg-background px-2 text-[13px] text-foreground outline-none placeholder:text-faint-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 dark:bg-white/[0.04]",
        className,
      )}
      data-slot="input"
      {...props}
    />
  );
}

export { Input };
