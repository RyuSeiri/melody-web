"use client";

import { useEffect } from "react";

/** Starts the DOM-driven player once the server-rendered markup is hydrated. */
export function MelodyBoot() {
  useEffect(() => {
    // Module evaluation runs once per page load, so React's double-invoked effects are harmless.
    void import("@/client/engine");
  }, []);
  return null;
}
