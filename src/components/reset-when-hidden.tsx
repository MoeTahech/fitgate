"use client";

import { Fragment, useLayoutEffect, useState, type ReactNode } from "react";

/**
 * Remounts its children when the route is hidden. With Cache Components, a route the user leaves
 * stays mounted inside a hidden `<Activity>` and comes back with its state and DOM values. Signed-out
 * forms wrap themselves in this so a typed or submitted email, a password, or a success view never
 * reappears for the next person on a shared browser. Layout effect cleanups run synchronously as
 * Activity hides the route, so the fresh subtree is ready before it is shown again.
 */
export function ResetWhenHidden({ children }: { children: ReactNode }) {
  const [generation, setGeneration] = useState(0);

  useLayoutEffect(() => () => setGeneration((value) => value + 1), []);

  return <Fragment key={generation}>{children}</Fragment>;
}
