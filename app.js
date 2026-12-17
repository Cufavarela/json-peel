(() => {
  "use strict";

  const els = {
    rawInput: document.getElementById("raw-input"),
    peelBtn: document.getElementById("peel-btn"),
    pasteBtn: document.getElementById("paste-btn"),
    clearBtn: document.getElementById("clear-btn"),
    sampleBtn: document.getElementById("sample-btn"),
    maxPasses: document.getElementById("max-passes"),
    deepUnwrap: document.getElementById("deep-unwrap"),
    status: document.getElementById("status"),
    copyBtn: document.getElementById("copy-btn"),
    downloadBtn: document.getElementById("download-btn"),
    viewTree: document.getElementById("view-tree"),
    viewRaw: document.getElementById("view-raw"),
    searchBar: document.getElementById("search-bar"),
    searchInput: document.getElementById("search-input"),
    matchCount: document.getElementById("match-count"),
    prevMatch: document.getElementById("prev-match"),
    nextMatch: document.getElementById("next-match"),
    treeView: document.getElementById("tree-view"),
    rawOutput: document.getElementById("raw-output"),
    emptyState: document.getElementById("empty-state"),
  };

  // Build a triple-encoded sample without hand-escaping hell.
  const SAMPLE = JSON.stringify({
    event: "webhook.received",
    payload: JSON.stringify({
      user: JSON.stringify({
        id: 42,
        name: "Ada",
        meta: JSON.stringify({ roles: ["admin", "editor"], active: true }),
      }),
      ts: "2026-03-17T18:00:00Z",
    }),
    note: "Nested stringified JSON inside payload → user → meta",
  });

  /** @type {unknown} */
  let data = null;
  let view = "tree";
  /** @type {HTMLElement[]} */
  let matches = [];
  let matchIndex = -1;

  function setStatus(message, kind = "") {
    els.status.textContent = message;
    els.status.className = `status${kind ? ` ${kind}` : ""}`;
  }

  function looksLikeJson(value) {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed) return false;
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    return (
      (first === "{" && last === "}") ||
      (first === "[" && last === "]") ||
      (first === '"' && last === '"')
    );
  }

  function tryParse(text) {
    return JSON.parse(text);
  }

  /**
   * Unwrap top-level stringified JSON up to maxPasses times.
   * Returns { value, passes, notes }.
   */
  function peelTopLevel(input, maxPasses) {
    const notes = [];
    let current = input;
    let passes = 0;

    // First pass: if the whole input is a string blob, parse it.
    if (typeof current === "string") {
      const trimmed = current.trim();
      if (!trimmed) throw new Error("Input is empty.");
      try {
        current = tryParse(trimmed);
        passes += 1;
        notes.push(`pass ${passes}: parsed top-level string`);
      } catch (err) {
        throw new Error(`Could not parse input as JSON: ${err.message}`);
      }
    }

    while (passes < maxPasses && typeof current === "string" && looksLikeJson(current)) {
      try {
        current = tryParse(current);
        passes += 1;
        notes.push(`pass ${passes}: unwrapped nested string`);
      } catch {
        notes.push(`stopped: string looked like JSON but failed to parse`);
        break;
      }
    }

    return { value: current, passes, notes };
  }

  /**
   * Recursively unwrap string values that themselves contain JSON.
   * Limited by remainingPasses to avoid runaway work.
   */
  function deepPeel(value, remainingPasses) {
    if (remainingPasses <= 0) return value;

    if (typeof value === "string" && looksLikeJson(value)) {
      try {
        const parsed = tryParse(value);
        return deepPeel(parsed, remainingPasses - 1);
      } catch {
        return value;
      }
    }

    if (Array.isArray(value)) {
      return value.map((item) => deepPeel(item, remainingPasses));
    }

    if (value && typeof value === "object") {
      const out = {};
      for (const [key, child] of Object.entries(value)) {
        out[key] = deepPeel(child, remainingPasses);
      }
      return out;
    }

    return value;
  }

  function pretty(value) {
    return JSON.stringify(value, null, 2);
  }

  function pathJoin(base, key) {
    if (base === "") return String(key);
    if (typeof key === "number" || /^\d+$/.test(String(key))) {
      return `${base}[${key}]`;
    }
    if (/^[A-Za-z_$][\w$]*$/.test(String(key))) {
      return `${base}.${key}`;
    }
    return `${base}[${JSON.stringify(String(key))}]`;
  }

  function setAtPath(root, path, nextValue) {
    if (!path) return nextValue;
    const parts = parsePath(path);
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      cursor = cursor[parts[i]];
    }
    cursor[parts[parts.length - 1]] = nextValue;
    return root;
  }

  function parsePath(path) {
    /** @type {(string|number)[]} */
    const parts = [];
    let i = 0;
    while (i < path.length) {
      if (path[i] === ".") {
        i += 1;
        continue;
      }
      if (path[i] === "[") {
        const end = path.indexOf("]", i);
        const inner = path.slice(i + 1, end);
        if (inner.startsWith('"')) {
          parts.push(JSON.parse(inner));
        } else {
          parts.push(Number(inner));
        }
        i = end + 1;
        continue;
      }
      let j = i;
      while (j < path.length && path[j] !== "." && path[j] !== "[") j += 1;
      parts.push(path.slice(i, j));
      i = j;
    }
    return parts;
  }

  function typeLabel(value) {
    if (value === null) return "null";
    if (Array.isArray(value)) return `Array(${value.length})`;
    return typeof value;
  }

  function renderValueLeaf(value, path) {
    const span = document.createElement("span");
    span.className = "val editable";
    span.tabIndex = 0;
    span.dataset.path = path;
    span.dataset.search = value === null ? "null" : String(value);

    if (value === null) {
      span.classList.add("null");
      span.textContent = "null";
    } else if (typeof value === "boolean") {
      span.classList.add("boolean");
      span.textContent = String(value);
    } else if (typeof value === "number") {
      span.classList.add("number");
      span.textContent = String(value);
    } else if (typeof value === "string") {
      span.textContent = JSON.stringify(value);
    } else {
      span.textContent = String(value);
    }

    span.addEventListener("click", (e) => {
      e.stopPropagation();
      beginEdit(span, value, path);
    });
    span.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        beginEdit(span, value, path);
      }
    });

    return span;
  }

  function beginEdit(span, original, path) {
    if (span.isContentEditable) return;
    const wasString = typeof original === "string";
    const display =
      original === null
        ? "null"
        : wasString
          ? original
          : String(original);

    span.contentEditable = "true";
    span.textContent = display;
    span.focus();

    const range = document.createRange();
    range.selectNodeContents(span);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    const finish = (commit) => {
      span.contentEditable = "false";
      span.removeEventListener("blur", onBlur);
      span.removeEventListener("keydown", onKey);
      if (!commit) {
        syncFromData();
        return;
      }
      const raw = span.textContent ?? "";
      let next;
      try {
        if (wasString) {
          next = raw;
        } else if (raw === "null") {
          next = null;
        } else if (raw === "true") {
          next = true;
        } else if (raw === "false") {
          next = false;
        } else if (raw.trim() !== "" && !Number.isNaN(Number(raw))) {
          next = Number(raw);
        } else {
          next = raw;
        }
        data = setAtPath(data, path, next);
        syncFromData();
        setStatus("Value updated", "ok");
      } catch (err) {
        setStatus(`Edit failed: ${err.message}`, "err");
        syncFromData();
      }
    };

    const onBlur = () => finish(true);
    const onKey = (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        span.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };

    span.addEventListener("blur", onBlur);
    span.addEventListener("keydown", onKey);
  }

  function renderNode(value, key, path, isRoot = false) {
    const wrap = document.createElement("div");
    wrap.className = "node";

    const row = document.createElement("div");
    row.className = "node-row";
    row.dataset.path = path;
    wrap.appendChild(row);

    const isObj = value !== null && typeof value === "object";
    const isArr = Array.isArray(value);

    if (isObj) {
      const twist = document.createElement("button");
      twist.type = "button";
      twist.className = "twist";
      twist.setAttribute("aria-expanded", "true");
      twist.textContent = "▼";
      twist.title = "Collapse / expand";
      row.appendChild(twist);

      if (!isRoot) {
        const keyEl = document.createElement("span");
        keyEl.className = "key";
        keyEl.dataset.search = String(key);
        keyEl.textContent = isArr ? String(key) : JSON.stringify(String(key));
        row.appendChild(keyEl);

        const colon = document.createElement("span");
        colon.className = "colon";
        colon.textContent = ":";
        row.appendChild(colon);
      }

      const open = document.createElement("span");
      open.className = "bracket";
      open.textContent = isArr ? "[" : "{";
      row.appendChild(open);

      const hint = document.createElement("span");
      hint.className = "type-hint";
      hint.textContent = typeLabel(value);
      row.appendChild(hint);

      const children = document.createElement("div");
      children.className = "children";

      const entries = isArr
        ? value.map((v, i) => [i, v])
        : Object.entries(value);

      if (entries.length === 0) {
        const empty = document.createElement("div");
        empty.className = "node-row";
        empty.innerHTML = `<span class="type-hint">${isArr ? "empty array" : "empty object"}</span>`;
        children.appendChild(empty);
      } else {
        for (const [childKey, childVal] of entries) {
          children.appendChild(renderNode(childVal, childKey, pathJoin(path, childKey)));
        }
      }

      wrap.appendChild(children);

      const closeRow = document.createElement("div");
      closeRow.className = "node-row";
      const close = document.createElement("span");
      close.className = "bracket";
      close.textContent = isArr ? "]" : "}";
      closeRow.appendChild(close);
      wrap.appendChild(closeRow);

      twist.addEventListener("click", (e) => {
        e.stopPropagation();
        const expanded = twist.getAttribute("aria-expanded") === "true";
        twist.setAttribute("aria-expanded", expanded ? "false" : "true");
        children.classList.toggle("collapsed", expanded);
        closeRow.hidden = expanded;
        hint.hidden = !expanded;
      });
    } else {
      const spacer = document.createElement("span");
      spacer.className = "twist";
      spacer.setAttribute("aria-hidden", "true");
      row.appendChild(spacer);

      if (!isRoot) {
        const keyEl = document.createElement("span");
        keyEl.className = "key";
        keyEl.dataset.search = String(key);
        keyEl.textContent = JSON.stringify(String(key));
        row.appendChild(keyEl);

        const colon = document.createElement("span");
        colon.className = "colon";
        colon.textContent = ":";
        row.appendChild(colon);
      }

      row.appendChild(renderValueLeaf(value, path));
      row.dataset.search = [
        key == null ? "" : String(key),
        value === null ? "null" : String(value),
      ]
        .filter(Boolean)
        .join(" ");
    }

    if (!isObj) {
      // already set
    } else {
      row.dataset.search = key == null ? typeLabel(value) : `${key} ${typeLabel(value)}`;
    }

    return wrap;
  }

  function renderTree() {
    els.treeView.replaceChildren();
    if (data === null && els.rawOutput.value === "") return;
    const root = renderNode(data, null, "", true);
    els.treeView.appendChild(root);
  }

  function showResult() {
    const ready = els.rawOutput.value.length > 0;
    els.emptyState.hidden = ready;
    els.searchBar.hidden = !ready;
    els.copyBtn.disabled = !ready;
    els.downloadBtn.disabled = !ready;

    if (!ready) {
      els.treeView.hidden = true;
      els.rawOutput.hidden = true;
      return;
    }

    if (view === "tree") {
      els.treeView.hidden = false;
      els.rawOutput.hidden = true;
      renderTree();
    } else {
      els.treeView.hidden = true;
      els.rawOutput.hidden = false;
    }

    applySearch(els.searchInput.value);
  }

  function syncFromData() {
    els.rawOutput.value = pretty(data);
    showResult();
  }

  function syncFromRaw() {
    const text = els.rawOutput.value.trim();
    if (!text) {
      data = null;
      showResult();
      return;
    }
    try {
      data = tryParse(text);
      setStatus("Raw JSON valid", "ok");
      if (view === "tree") renderTree();
      applySearch(els.searchInput.value);
    } catch (err) {
      setStatus(`Raw edit invalid: ${err.message}`, "err");
    }
  }

  function clearHighlights() {
    for (const row of els.treeView.querySelectorAll(".node-row.match, .node-row.match-active")) {
      row.classList.remove("match", "match-active");
    }
    for (const mark of els.treeView.querySelectorAll("mark.hl")) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
      parent.normalize();
    }
  }

  function applySearch(query) {
    clearHighlights();
    matches = [];
    matchIndex = -1;

    const q = query.trim().toLowerCase();
    if (!q || view !== "tree" || els.treeView.hidden) {
      els.matchCount.textContent = "";
      els.prevMatch.disabled = true;
      els.nextMatch.disabled = true;
      if (view === "raw" && q) {
        // simple raw search via selection
        const text = els.rawOutput.value;
        const idx = text.toLowerCase().indexOf(q);
        if (idx >= 0) {
          els.rawOutput.focus();
          els.rawOutput.setSelectionRange(idx, idx + q.length);
          els.matchCount.textContent = "found";
        } else {
          els.matchCount.textContent = "0 matches";
        }
      }
      return;
    }

    const rows = [...els.treeView.querySelectorAll(".node-row")];
    for (const row of rows) {
      const hay = (row.dataset.search || row.textContent || "").toLowerCase();
      if (hay.includes(q)) {
        row.classList.add("match");
        matches.push(row);
      }
    }

    els.matchCount.textContent = matches.length
      ? `${matches.length} match${matches.length === 1 ? "" : "es"}`
      : "0 matches";
    els.prevMatch.disabled = matches.length === 0;
    els.nextMatch.disabled = matches.length === 0;

    if (matches.length) goToMatch(0);
  }

  /** Scroll a match into view inside the tree pane only — never the page. */
  function scrollMatchIntoTree(el) {
    const container = els.treeView;
    const elRect = el.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    const offsetTop = elRect.top - cRect.top + container.scrollTop;
    const target =
      offsetTop - container.clientHeight / 2 + elRect.height / 2;
    container.scrollTo({
      top: Math.max(0, target),
      behavior: "smooth",
    });
  }

  function goToMatch(index) {
    if (!matches.length) return;
    matches.forEach((m) => m.classList.remove("match-active"));
    matchIndex = ((index % matches.length) + matches.length) % matches.length;
    const el = matches[matchIndex];
    el.classList.add("match-active");
    scrollMatchIntoTree(el);
    els.matchCount.textContent = `${matchIndex + 1} / ${matches.length}`;
  }

  function peel() {
    try {
      const maxPasses = Number(els.maxPasses.value) || 3;
      const input = els.rawInput.value;
      const top = peelTopLevel(input, maxPasses);
      let value = top.value;
      let deepNotes = [];

      if (els.deepUnwrap.checked) {
        const before = pretty(value);
        value = deepPeel(value, maxPasses);
        if (pretty(value) !== before) {
          deepNotes.push("deep unwrap applied to nested string values");
        }
      }

      data = value;
      els.rawOutput.value = pretty(data);
      const summary = [`${top.passes} pass${top.passes === 1 ? "" : "es"}`, ...deepNotes].join(" · ");
      setStatus(summary, "ok");
      showResult();
    } catch (err) {
      data = null;
      els.rawOutput.value = "";
      setStatus(err.message, "err");
      showResult();
    }
  }

  function setView(next) {
    view = next;
    els.viewTree.classList.toggle("active", next === "tree");
    els.viewRaw.classList.toggle("active", next === "raw");
    if (next === "raw") {
      // keep raw in sync with data
      if (data !== null || els.rawOutput.value) {
        try {
          els.rawOutput.value = pretty(data);
        } catch {
          /* keep existing */
        }
      }
    } else {
      syncFromRaw();
    }
    showResult();
  }

  // Events
  els.peelBtn.addEventListener("click", peel);
  els.rawInput.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      peel();
    }
  });

  els.pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      els.rawInput.value = text;
      setStatus("Pasted from clipboard", "ok");
    } catch {
      setStatus("Clipboard paste blocked — use Ctrl/Cmd+V", "err");
    }
  });

  els.clearBtn.addEventListener("click", () => {
    els.rawInput.value = "";
    data = null;
    els.rawOutput.value = "";
    setStatus("");
    showResult();
  });

  els.sampleBtn.addEventListener("click", () => {
    els.rawInput.value = SAMPLE;
    peel();
  });

  els.copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(els.rawOutput.value || pretty(data));
      setStatus("Copied pretty JSON", "ok");
    } catch {
      setStatus("Copy failed", "err");
    }
  });

  els.downloadBtn.addEventListener("click", () => {
    const blob = new Blob([els.rawOutput.value || pretty(data)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "peeled.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  els.viewTree.addEventListener("click", () => setView("tree"));
  els.viewRaw.addEventListener("click", () => setView("raw"));

  els.rawOutput.addEventListener("input", () => {
    // live-validate while editing raw
    window.clearTimeout(els.rawOutput._t);
    els.rawOutput._t = window.setTimeout(syncFromRaw, 250);
  });

  let searchTimer = 0;
  els.searchInput.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => applySearch(els.searchInput.value), 120);
  });

  els.prevMatch.addEventListener("click", () => goToMatch(matchIndex - 1));
  els.nextMatch.addEventListener("click", () => goToMatch(matchIndex + 1));

  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) goToMatch(matchIndex - 1);
      else goToMatch(matchIndex + 1);
    }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !els.searchBar.hidden) {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    }
  });

  // Initial empty state
  showResult();
})();
