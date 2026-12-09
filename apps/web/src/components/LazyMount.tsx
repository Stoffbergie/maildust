import { lazy, Suspense, useState, type ComponentType, type ReactNode } from "react";

/** Lazy-loads a named zero-prop React component export without a default-export shim. */
export function lazyNamed<Key extends string>(
  loader: () => Promise<Record<Key, ComponentType>>,
  name: Key,
) {
  return lazy(() => loader().then((module) => ({ default: module[name] })));
}

/**
 * Defers loading a lazy overlay until it first becomes active, then keeps it mounted so closing
 * transitions finish without unmounting mid-animation.
 */
export function LazyMount({
  active,
  children,
}: {
  readonly active: boolean;
  readonly children: ReactNode;
}) {
  const [mounted, setMounted] = useState(active);
  if (active && !mounted) setMounted(true);
  if (!mounted) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}
