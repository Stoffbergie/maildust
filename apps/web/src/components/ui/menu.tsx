import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type * as React from "react";

import { cn } from "~/lib/utils";

const Menu = MenuPrimitive.Root;
const MenuTrigger = MenuPrimitive.Trigger;

function MenuPopup({
  className,
  children,
  align = "start",
  side = "bottom",
  ...props
}: MenuPrimitive.Popup.Props & {
  align?: MenuPrimitive.Positioner.Props["align"];
  side?: MenuPrimitive.Positioner.Props["side"];
}) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner align={align} side={side} sideOffset={4} className="z-[130]">
        <MenuPrimitive.Popup
          className={cn(
            "app-no-drag max-h-(--available-height) min-w-44 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-foreground shadow-[0_12px_32px_-12px_rgb(0_0_0/35%)] outline-none transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:shadow-[0_16px_40px_-12px_rgb(0_0_0/80%)]",
            className,
          )}
          {...props}
        >
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

function MenuItem({ className, ...props }: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      className={cn(
        "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-disabled:opacity-45 data-highlighted:bg-primary data-highlighted:text-primary-foreground [&_svg]:size-4 [&_svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

function MenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator className={cn("mx-2 my-1 h-px bg-border", className)} {...props} />
  );
}

function MenuGroupLabel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("px-2 pt-1.5 pb-1 font-medium text-2xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Menu, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger };
