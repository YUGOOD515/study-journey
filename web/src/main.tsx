import { render } from "preact";
import { App } from "./app/App";
import { ErrorBoundary } from "./app/Recovery";
import { StoreProvider } from "./app/store";
import "./styles.css";

render(
  <StoreProvider>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StoreProvider>,
  document.getElementById("app")!,
);
