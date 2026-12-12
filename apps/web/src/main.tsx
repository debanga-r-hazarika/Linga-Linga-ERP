import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@fontsource-variable/inter/wght.css";
import "./index.css";
import "./application.css";
import { App } from "./app";
import { AppearanceProvider } from "./appearance";
import { Loading } from "./components/ui";

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: false } },
});
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <AppearanceProvider>
          <Suspense fallback={<Loading />}>
            <App />
          </Suspense>
        </AppearanceProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
