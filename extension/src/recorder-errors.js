// Runs in the page's own world while a test is recorded: tells recorder-bar.js
// about errors and refused requests. It passes on the message, or the method,
// address and status, and never a request's or an answer's content.
(() => {
  if (window.__voittaRecorderErrors) return;
  window.__voittaRecorderErrors = true;

  const tell = (text) => {
    window.dispatchEvent(new CustomEvent("voitta-recorder-error", { detail: String(text).slice(0, 500) }));
  };
  const address = (input) => {
    const u = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href);
    const retval = u.origin === location.origin ? u.pathname : u.origin;
    return retval;
  };

  window.addEventListener("error", (e) => { if (e.message) tell(`Error on the page: ${e.message}`); });
  window.addEventListener("unhandledrejection", (e) => tell(`Error on the page: ${e.reason?.message || e.reason}`));

  const realFetch = window.fetch;
  window.fetch = async function (input, init) {
    const method = String(init?.method || input?.method || "GET").toUpperCase();
    let res;
    try {
      res = await realFetch.call(this, input, init);
    } catch (err) {
      if (err?.name !== "AbortError") tell(`${method} ${address(input)} got no answer`);
      throw err;
    }
    if (res.status >= 400) tell(`${method} ${address(input)} answered ${res.status}`);
    return res;
  };
})();
