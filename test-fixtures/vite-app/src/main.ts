import { count } from "./counter";

const app = document.querySelector<HTMLDivElement>("#app");
if (app !== null) {
  app.innerHTML = `
    <h1>ekatools vite fixture</h1>
    <button id="counter" type="button">count is ${count()}</button>
  `;
  const button = app.querySelector<HTMLButtonElement>("#counter");
  button?.addEventListener("click", () => {
    button.textContent = `count is ${count() + 1}`;
  });
}

if (import.meta.hot !== undefined) {
  import.meta.hot.accept((newModule) => {
    if (newModule === undefined) return;
    const button = app?.querySelector<HTMLButtonElement>("#counter");
    if (button !== null && button !== undefined) {
      button.textContent = `count is ${newModule.count()}`;
    }
  });
}
