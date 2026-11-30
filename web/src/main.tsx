import { render } from "preact";
import { App } from "./app/App";
import { StoreProvider } from "./app/store";
import "./styles.css";

render(
  <StoreProvider>
    <App />
  </StoreProvider>,
  document.getElementById("app")!,
);
