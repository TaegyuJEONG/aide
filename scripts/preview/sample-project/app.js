const q = document.getElementById("q"), list = document.getElementById("list"), none = document.getElementById("none");
function show() {
  const words = q.value.trim().toLowerCase();
  const found = window.RECIPES.filter((r) => r.name.toLowerCase().includes(words));
  list.replaceChildren(...found.map((r) => {
    const li = document.createElement("li"), time = document.createElement("span");
    li.textContent = r.name;
    time.textContent = r.minutes + " min";
    li.append(time);
    return li;
  }));
  none.hidden = found.length > 0;
}
q.addEventListener("input", show);
show();
