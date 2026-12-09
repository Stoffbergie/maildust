import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";

import { cn } from "~/lib/utils";

const Menu = MenuPrimitive.Root;
const MenuTrigger = MenuPrimitive.Trigger;
const ContextMenu = ContextMenuPrimitive.Root;
const ContextMenuTrigger = ContextMenuPrimitive.Trigger;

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
            "app-no-drag flex min-w-52 max-w-[min(22rem,calc(100vw-24px))] origin-(--transform-origin) flex-col gap-0.5 rounded-popover border border-popover-border bg-popover p-1 text-fg shadow-popover outline-none transition-[opacity,scale] duration-150 ease-(--ease-out-quick) data-starting-style:[scale:var(--motion-popover-scale)] data-starting-style:opacity-0 data-ending-style:duration-100 data-ending-style:[scale:var(--motion-popover-scale)] data-ending-style:opacity-0 data-ending-style:pointer-events-none",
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
        "flex h-option min-w-0 items-center gap-2 rounded-button px-3 text-ui outline-none data-disabled:opacity-40 data-highlighted:bg-popover-chosen",
        className,
      )}
      {...props}
    />
  );
}

/** A hairline between groups of a menu. */
function MenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      className={cn("mx-2 my-0.5 h-px bg-popover-border", className)}
      {...props}
    />
  );
}

export { ContextMenu, ContextMenuTrigger, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger };
