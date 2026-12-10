// With open sign-up the page has no form, so both lookups can be empty.
// Sends the invite form without leaving the page. Without scripts, the form posts and the server sends back /#asked.
const ask = document.querySelector(".ask");
const form = document.querySelector(".ask-form");

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  const fields = Object.fromEntries(new FormData(form));
  button.disabled = true;
  ask.classList.remove("failed", "busy");
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (response.status === 429) {
      ask.classList.add("busy");
      return;
    }
    if (response.status !== 202) throw new Error(String(response.status));
    ask.querySelector(".thanks-name").textContent = `, ${fields.name.trim().split(/\s+/)[0]}`;
    ask.querySelector(".sending-email").textContent = fields.email.trim();
    ask.querySelector(".sending").hidden = false;
    ask.querySelector(".fix").hidden = false;
    ask.classList.add("done");
    ask.querySelector(".thanks").focus();
  } catch {
    ask.classList.add("failed");
  } finally {
    button.disabled = false;
  }
});

ask?.querySelector(".fix a")?.addEventListener("click", () => {
  ask.classList.remove("done");
  form.querySelector("input[name=email]").focus();
});
