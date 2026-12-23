// The open letter: live chain numbers from this node, the seal under the signature, and the rail that follows the reader.
import { $, $$, api, num, BADGE } from "/js/common.js";

const seal = $("#seal-mark");
if (seal) seal.innerHTML = BADGE(88, "SEALED NOW · SEALED AFTER Q-DAY · ");

api("/api/status").then((s) => {
  $("#l-h").textContent = num(s.height);
  $("#l-o").textContent = num(s.outputs);
  $("#l-q").textContent = num(s.quantumOutputs);
  $("#l-note").textContent = `Read from the SANCTUM node (${s.network}) as you opened this page.`;
}).catch(() => {
  $("#live").hidden = true;
  $("#l-note").textContent = "The node did not answer just now. The explorer shows the same numbers.";
});

const links = $$(".lt-rail a"), secs = links.map((a) => $(a.getAttribute("href")));
const io = new IntersectionObserver((es) => es.forEach((e) => {
  if (!e.isIntersecting) return;
  links.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id));
}), { rootMargin: "-40% 0px -55% 0px" });
secs.forEach((s) => s && io.observe(s));
