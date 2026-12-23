{
  const search = document.getElementById("dictionary-search");
  const empty = document.getElementById("dictionary-empty");
  const tables = Array.from(document.querySelectorAll("details"), (table) => ({
    table,
    text: table.textContent.toLowerCase(),
  }));

  function filter() {
    const query = search.value.trim().toLowerCase();
    let matches = 0;
    for (const { table, text } of tables) {
      const match = text.includes(query);
      table.hidden = !match;
      if (match) {
        matches++;
        if (query) table.open = true;
      }
    }
    empty.hidden = matches > 0;
  }

  function reveal(hash) {
    const table = document.getElementById(hash.slice(1));
    if (!(table instanceof HTMLDetailsElement)) return;
    if (table.hidden) {
      search.value = "";
      filter();
    }
    table.open = true;
  }

  search.addEventListener("input", filter);
  document.addEventListener("click", (event) => {
    const link = event.target.closest?.('a[href^="#table-"]');
    if (link) reveal(link.hash);
  });
  window.addEventListener("hashchange", () => reveal(location.hash));
  reveal(location.hash);
}
