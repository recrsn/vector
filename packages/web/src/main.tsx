import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { Layout } from "./App.tsx";
import { AlertsRoute } from "./routes/AlertsRoute.tsx";
import { InboxRoute } from "./routes/InboxRoute.tsx";
import { HistoryRoute, UpdatesRoute } from "./routes/OtherRoutes.tsx";
import { ScoutRunRoute } from "./routes/ScoutRunRoute.tsx";
import { ScoutWatchesRoute } from "./routes/ScoutWatchesRoute.tsx";
import { ScoutSettingsRoute } from "./routes/ScoutSettingsRoute.tsx";
import { ScoutStudioRoute } from "./routes/ScoutStudioRoute.tsx";
import { ScoutsRoute } from "./routes/ScoutsRoute.tsx";
import { TasksRoute } from "./routes/TasksRoute.tsx";
import "./styles.css";

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { index: true, element: <InboxRoute /> },
      { path: "items/:itemId", element: <InboxRoute /> },
      { path: "alerts", element: <AlertsRoute /> },
      { path: "alerts/:itemId", element: <AlertsRoute /> },
      { path: "updates", element: <UpdatesRoute /> },
      { path: "updates/:itemId", element: <UpdatesRoute /> },
      { path: "tasks", element: <TasksRoute /> },
      { path: "tasks/:taskId", element: <TasksRoute /> },
      { path: "scouts", element: <ScoutsRoute /> },
      { path: "scouts/new", element: <ScoutStudioRoute /> },
      { path: "scouts/:name", element: <ScoutsRoute /> },
      { path: "scouts/:name/setup", element: <ScoutStudioRoute /> },
      { path: "scouts/:name/settings", element: <ScoutSettingsRoute /> },
      { path: "scouts/:name/runs/:runId", element: <ScoutRunRoute /> },
      { path: "scouts/:name/watches", element: <ScoutWatchesRoute /> },
      { path: "history", element: <HistoryRoute /> },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // The app works without it; only offline start and notifications need it.
    });
  });
}
