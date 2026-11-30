import { RouterProvider } from "@tanstack/react-router";
import React from "react";
import ReactDOM from "react-dom/client";

import "./index.css";

import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import { getRouter } from "./router";
import { startPlaceMemory } from "./state/placeMemory";

startPlaceMemory();
const router = getRouter();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppAtomRegistryProvider>
      <RouterProvider router={router} />
    </AppAtomRegistryProvider>
  </React.StrictMode>,
);
