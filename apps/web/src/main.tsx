import { RouterProvider } from "@tanstack/react-router";
import React from "react";
import ReactDOM from "react-dom/client";

import "./index.css";

import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import { getRouter } from "./router";
import { applySavedInterfaceFont } from "./state/interfaceFont";
import { startPlaceMemory } from "./state/placeMemory";
import { startTheme } from "./state/theme";

startTheme();
const fontApplied = applySavedInterfaceFont();
startPlaceMemory();
const router = getRouter();

function renderApp() {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <AppAtomRegistryProvider>
        <RouterProvider router={router} />
      </AppAtomRegistryProvider>
    </React.StrictMode>,
  );
}

void fontApplied.finally(renderApp);
