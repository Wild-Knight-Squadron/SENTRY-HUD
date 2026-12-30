// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: filtered contact lists editor (HUD-8, ticket 1419).
 *
 * Classic script for the control window: create, change, delete and save
 * the filtered contact lists (org, reputation, conduct, playstyle reports
 * and handle) plus the cross-view rule that includes or excludes players
 * on one other list or on all other lists. Every change goes through the
 * narrow sentryHudLists bridge (invoke channels only); the main process
 * persists the book, rebuilds the rows and pushes them to the overlay.
 *
 * The rule catalog (fields + operators + the cross-view targets) comes
 * from the main process (contact-lists:catalog), so the editor never
 * hard-codes the filter surface. The cross-view rule is cycle-safe by
 * construction: it is evaluated against the OTHER lists' base memberships
 * in the main process, so a list may reference another list (or all other
 * lists) without the references ever recursing.
 *
 * Synthetic fixtures only in tests; the editor itself does no network.
 */
"use strict";

(function () {
  const api = window.sentryHudLists || null;
  if (!api) return;

  const $ = (id) => document.getElementById(id);
  const section = $("lists-editor");
  if (!section) return;
  const bookEl = $("lists-book");
  const addBtn = $("lists-add");
  const saveBtn = $("lists-save");
  const refreshBtn = $("lists-refresh");
  const errorEl = $("lists-error");

  let catalog = { props: [] };
  let book = { lists: [], selected: "" };
  let selectedId = "";
  let pendingError = null;

  function showError(msg) {
    pendingError = msg || null;
    if (!errorEl) return;
    if (pendingError) {
      errorEl.textContent = pendingError;
      errorEl.hidden = false;
    } else {
      errorEl.hidden = true;
    }
  }

  function propById(id) {
    return catalog.props.find((p) => p && p.f === id) || null;
  }

  // v0.1.6 (issue #28 part 2): the rule field menu source. A catalog with
  // `fields` (every canonical catalog key with its group and type-derived
  // operators) is preferred; a legacy props-only catalog keeps working.
  function fieldMenu() {
    return Array.isArray(catalog.fields) && catalog.fields.length ? catalog.fields : catalog.props;
  }

  function fieldEntry(id) {
    const fields = fieldMenu();
    return fields.find((p) => p && p.f === id) || null;
  }

  // Catalog groups in menu order (group key -> label).
  function fieldGroups() {
    const order = [];
    const labels = new Map();
    for (const f of fieldMenu()) {
      if (!f || typeof f.group !== "string" || !f.group) continue;
      if (!labels.has(f.group)) {
        labels.set(f.group, typeof f.groupLabel === "string" && f.groupLabel ? f.groupLabel : f.group);
        order.push(f.group);
      }
    }
    return order.map((g) => ({ group: g, label: labels.get(g) }));
  }

  function labelForProp(id) {
    const p = fieldEntry(id);
    return p ? p.label : id;
  }

  function otherLists(exceptId) {
    return book.lists.filter((v) => v && v.id !== exceptId);
  }

  function makeId() {
    // A fresh, normalizer-valid id (lowercase, [a-z0-9_-], <=64).
    let n = 1;
    while (book.lists.some((v) => v && v.id === "list-" + n)) n += 1;
    return "list-" + n;
  }

  const FALL_OFF_STEPS = [1, 2, 5, 10, 15, 30, 45, 60];

  function fallOffLabel(mins) {
    if (mins === 1) return "1 minute";
    if (mins === 60) return "1 hour (60 min)";
    return String(mins) + " minutes";
  }

  function makeFallOffSelect(className, currentValue, onChange) {
    const sel = document.createElement("select");
    sel.className = className;
    const steps = Array.isArray(catalog.fallOffSteps) && catalog.fallOffSteps.length
      ? catalog.fallOffSteps
      : FALL_OFF_STEPS;
    const cur = Number(currentValue) || 10;
    const allSteps = steps.indexOf(cur) === -1 ? steps.concat([cur]).sort((a, b) => a - b) : steps;
    for (const mins of allSteps) {
      const opt = document.createElement("option");
      opt.value = String(mins);
      opt.textContent = fallOffLabel(mins);
      sel.appendChild(opt);
    }
    sel.value = String(cur);
    sel.addEventListener("change", () => onChange(Number(sel.value) || 10));
    return sel;
  }

  function blankList() {
    return {
      id: makeId(),
      name: "New list",
      filters: { join: "any", items: [{ f: "handle", op: "contains", value: "" }] },
      fields: ["org", "rep"],
      show: true,
      limit: 8,
      sort: "handle",
      dir: "asc",
      crossView: { mode: "off", target: "" },
      fallOffMinutes: Number(book.defaultFallOffMinutes) || 10,
      groupBy: "",
    };
  }

  function selectList(id) {
    selectedId = id;
    render();
  }

  function addList() {
    const v = blankList();
    book.lists.push(v);
    selectedId = v.id;
    render();
  }

  function removeList(id) {
    book.lists = book.lists.filter((v) => v && v.id !== id);
    if (book.selected === id) book.selected = "";
    if (selectedId === id) selectedId = book.lists.length ? book.lists[0].id : "";
    render();
  }

  // --- the selected list's editor form ---

  function fieldRow(rule, group, onChange) {
    const wrap = document.createElement("div");
    wrap.className = "cl-rule";

    const fieldSel = document.createElement("select");
    fieldSel.className = "cl-field";
    // v0.1.6 (issue #28 part 2): group the field menu by catalog group
    // (optgroups with the catalog group labels) when the catalog serves
    // groups; a legacy props-only catalog stays a flat menu.
    const grouped = fieldMenu().some((f) => f && typeof f.group === "string" && f.group);
    if (grouped) {
      let currentOg = null;
      for (const p of fieldMenu()) {
        if (!p) continue;
        const g = typeof p.group === "string" && p.group ? p.group : "";
        if (!g) {
          const opt = document.createElement("option");
          opt.value = p.f;
          opt.textContent = p.label;
          fieldSel.appendChild(opt);
          continue;
        }
        if (!currentOg || currentOg.dataset.group !== g) {
          currentOg = document.createElement("optgroup");
          currentOg.label = typeof p.groupLabel === "string" && p.groupLabel
            ? p.groupLabel
            : g;
          currentOg.dataset.group = g;
          fieldSel.appendChild(currentOg);
        }
        const opt = document.createElement("option");
        opt.value = p.f;
        opt.textContent = p.label;
        currentOg.appendChild(opt);
      }
    } else {
      for (const p of fieldMenu()) {
        const opt = document.createElement("option");
        opt.value = p.f;
        opt.textContent = p.label;
        fieldSel.appendChild(opt);
      }
    }
    fieldSel.value = rule.f;
    fieldSel.addEventListener("change", () => {
      rule.f = fieldSel.value;
      // Reset the operator + value to the new field's first operator.
      const p = fieldEntry(rule.f);
      if (p && p.ops.length) {
        rule.op = p.ops[0].op;
        // SENTRY-HUD-Source#71: a field with a fixed choice list (Stance)
        // defaults to its first choice instead of empty text.
        rule.value = p.kind === "num" ? "50" : p.kind === "bool" ? "true"
          : Array.isArray(p.choices) && p.choices.length ? String(p.choices[0].value) : "";
      }
      onChange();
      render();
    });
    wrap.appendChild(fieldSel);

    const opSel = document.createElement("select");
    opSel.className = "cl-op";
    const p = fieldEntry(rule.f);
    const ops = p && Array.isArray(p.ops) ? p.ops : [];
    for (const o of ops) {
      const opt = document.createElement("option");
      opt.value = o.op;
      opt.textContent = o.label;
      opSel.appendChild(opt);
    }
    opSel.value = rule.op;
    opSel.addEventListener("change", () => {
      rule.op = opSel.value;
      // SENTRY-HUD-Source#71: switching a Stance rule between the single
      // and multi value forms keeps one valid choice instead of a comma
      // list the single select cannot show (and vice versa keeps every
      // picked term).
      const choices = p && Array.isArray(p.choices) ? p.choices.filter((c) => c && c.value) : [];
      if (choices.length) {
        const allowed = choices.map((c) => String(c.value).toLowerCase());
        const terms = String(rule.value == null ? "" : rule.value)
          .split(",").map((t) => t.trim().toLowerCase()).filter((t) => allowed.includes(t));
        if (rule.op === "one") {
          rule.value = terms.length ? terms.join(", ") : String(choices[0].value);
        } else {
          rule.value = terms.length ? terms[0] : String(choices[0].value);
        }
      }
      onChange();
    });
    wrap.appendChild(opSel);

    const needsValue = !["known", "unknown"].includes(rule.op);
    if (needsValue) {
      // v0.1.6 (issue #28 part 2): the value control follows the field
      // type - bool fields get a Yes/No select, every other type a text
      // input (num values stay plain text inputs the rule validates).
      // SENTRY-HUD-Source#71 (Nameplate Stance part 2): a field with a
      // fixed choice list (Stance) gets a picker instead - a select for
      // "is"/"is not", one checkbox per choice for "is one of" (stored
      // in the same comma-separated value string).
      const choices = p && Array.isArray(p.choices) ? p.choices.filter((c) => c && c.value) : [];
      if (choices.length && rule.op === "one") {
        const box = document.createElement("div");
        box.className = "cl-stance-choices";
        const picked = String(rule.value == null ? "" : rule.value)
          .split(",").map((t) => t.trim().toLowerCase());
        for (const c of choices) {
          const lab = document.createElement("label");
          lab.className = "cl-stance-choice";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = picked.includes(String(c.value).toLowerCase());
          cb.addEventListener("change", () => {
            const cur = String(rule.value == null ? "" : rule.value)
              .split(",").map((t) => t.trim()).filter((t) => t);
            const v = String(c.value);
            const i = cur.findIndex((t) => t.toLowerCase() === v.toLowerCase());
            if (cb.checked && i === -1) cur.push(v);
            if (!cb.checked && i !== -1) cur.splice(i, 1);
            rule.value = cur.join(", ");
            onChange();
          });
          lab.appendChild(cb);
          const txt = document.createElement("span");
          txt.textContent = " " + String(c.label == null ? c.value : c.label);
          lab.appendChild(txt);
          box.appendChild(lab);
        }
        wrap.appendChild(box);
      } else if (choices.length && ["eq", "neq"].includes(rule.op)) {
        const val = document.createElement("select");
        val.className = "cl-value";
        for (const c of choices) {
          const opt = document.createElement("option");
          opt.value = String(c.value);
          opt.textContent = String(c.label == null ? c.value : c.label);
          val.appendChild(opt);
        }
        const cur = String(rule.value == null ? "" : rule.value).trim().toLowerCase();
        val.value = choices.some((c) => String(c.value).toLowerCase() === cur) ? cur : String(choices[0].value);
        rule.value = val.value;
        val.addEventListener("change", () => { rule.value = val.value; onChange(); });
        wrap.appendChild(val);
      } else if (p && p.kind === "bool") {
        const val = document.createElement("select");
        val.className = "cl-value";
        for (const [v, label] of [["true", "Yes"], ["false", "No"]]) {
          const opt = document.createElement("option");
          opt.value = v;
          opt.textContent = label;
          val.appendChild(opt);
        }
        val.value = String(rule.value == null ? "true" : rule.value);
        val.addEventListener("change", () => { rule.value = val.value; onChange(); });
        wrap.appendChild(val);
      } else {
        const val = document.createElement("input");
        val.type = "text";
        val.className = "cl-value";
        val.value = String(rule.value == null ? "" : rule.value);
        val.addEventListener("input", () => { rule.value = val.value; onChange(); });
        wrap.appendChild(val);
      }
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "cl-remove";
    del.textContent = "Remove";
    del.addEventListener("click", () => {
      group.items = group.items.filter((r) => r !== rule);
      onChange();
      render();
    });
    wrap.appendChild(del);
    return wrap;
  }

  function groupEditor(group, depth) {
    const wrap = document.createElement("div");
    wrap.className = "cl-group";

    const joinSel = document.createElement("select");
    joinSel.className = "cl-join";
    for (const j of ["all", "any"]) {
      const opt = document.createElement("option");
      opt.value = j;
      opt.textContent = j === "all" ? "Match all" : "Match any";
      joinSel.appendChild(opt);
    }
    joinSel.value = group.join;
    joinSel.addEventListener("change", () => { group.join = joinSel.value; render(); });
    wrap.appendChild(joinSel);

    for (const item of group.items) {
      if (item && Array.isArray(item.items)) {
        wrap.appendChild(groupEditor(item, depth + 1));
      } else {
        wrap.appendChild(fieldRow(item, group, () => { /* value edits update in place */ }));
      }
    }

    if (depth < 4) {
        const addRule = document.createElement("button");
        addRule.type = "button";
        addRule.className = "cl-add-rule";
        addRule.textContent = "Add rule";
        addRule.addEventListener("click", () => {
          const p = fieldMenu()[0];
          const f = p ? p.f : "handle";
          const op = p && p.ops.length ? p.ops[0].op : "contains";
          group.items.push({ f, op, value: p && p.kind === "num" ? "50" : p && p.kind === "bool" ? "true" : "" });
          render();
        });
      wrap.appendChild(addRule);
    }
    return wrap;
  }

  function crossViewEditor(list) {
    const wrap = document.createElement("div");
    wrap.className = "cl-cross";

    const label = document.createElement("span");
    label.className = "cl-label";
    label.textContent = "Players";
    wrap.appendChild(label);

    const modeSel = document.createElement("select");
    modeSel.className = "cl-cross-mode";
    for (const m of [["off", "any"], ["in", "on"], ["notIn", "NOT on"]]) {
      const opt = document.createElement("option");
      opt.value = m[0];
      opt.textContent = m[1];
      modeSel.appendChild(opt);
    }
    modeSel.value = list.crossView && list.crossView.mode ? list.crossView.mode : "off";
    modeSel.addEventListener("change", () => {
      list.crossView = list.crossView || { mode: "off", target: "" };
      list.crossView.mode = modeSel.value;
      render();
    });
    wrap.appendChild(modeSel);

    const targetSel = document.createElement("select");
    targetSel.className = "cl-cross-target";
    const allOpt = document.createElement("option");
    allOpt.value = "*";
    allOpt.textContent = "all other lists";
    targetSel.appendChild(allOpt);
    for (const o of otherLists(list.id)) {
      const opt = document.createElement("option");
      opt.value = o.id;
      opt.textContent = o.name || o.id;
      targetSel.appendChild(opt);
    }
    targetSel.value = list.crossView && list.crossView.target ? list.crossView.target : "*";
    targetSel.disabled = modeSel.value === "off";
    targetSel.addEventListener("change", () => {
      list.crossView = list.crossView || { mode: "off", target: "" };
      list.crossView.target = targetSel.value;
    });
    wrap.appendChild(targetSel);

    const note = document.createElement("span");
    note.className = "cl-note";
    note.textContent = modeSel.value === "off"
      ? ""
      : "compared against the other lists' own rules (cycle-safe)";
    wrap.appendChild(note);
    return wrap;
  }

  function selectedList() {
    return book.lists.find((v) => v && v.id === selectedId) || null;
  }

  function formEditor(list) {
    const wrap = document.createElement("div");
    wrap.className = "cl-form";

    // Name
    const nameRow = document.createElement("div");
    nameRow.className = "cl-row";
    const nameLabel = document.createElement("span");
    nameLabel.className = "cl-label";
    nameLabel.textContent = "Name";
    nameRow.appendChild(nameLabel);
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "cl-name";
    nameInput.value = String(list.name == null ? "" : list.name);
    nameInput.addEventListener("input", () => { list.name = nameInput.value; });
    nameRow.appendChild(nameInput);
    wrap.appendChild(nameRow);

    // Show in overlay
    const showRow = document.createElement("label");
    showRow.className = "cl-row";
    const showBox = document.createElement("input");
    showBox.type = "checkbox";
    showBox.checked = list.show === true;
    showBox.addEventListener("change", () => { list.show = showBox.checked; render(); });
    showRow.appendChild(showBox);
    const showText = document.createElement("span");
    showText.textContent = " Show this list in the overlay";
    showRow.appendChild(showText);
    wrap.appendChild(showRow);

    // Per-list observed-name fall-off time
    const fallOffRow = document.createElement("div");
    fallOffRow.className = "cl-row";
    const fallOffLabelEl = document.createElement("span");
    fallOffLabelEl.className = "cl-label";
    fallOffLabelEl.textContent = "Observed name fall-off";
    fallOffRow.appendChild(fallOffLabelEl);
    fallOffRow.appendChild(makeFallOffSelect(
      "cl-falloff",
      list.fallOffMinutes || book.defaultFallOffMinutes || 10,
      (mins) => { list.fallOffMinutes = mins; }
    ));
    wrap.appendChild(fallOffRow);

    // v0.1.6 (issue #28 part 2): optional per-list grouping. The selector
    // offers none plus every catalog key; the choice is saved with the
    // book and drives the grouped Observed Players tab.
    const groupByRow = document.createElement("div");
    groupByRow.className = "cl-row";
    const groupByLabelEl = document.createElement("span");
    groupByLabelEl.className = "cl-label";
    groupByLabelEl.textContent = "Group by";
    groupByRow.appendChild(groupByLabelEl);
    const groupBySel = document.createElement("select");
    groupBySel.className = "cl-groupby";
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "None";
    groupBySel.appendChild(noneOpt);
    const grouped = Array.isArray(catalog.fields) && catalog.fields.length > 0;
    if (grouped) {
      let currentOg = null;
      for (const p of catalog.fields) {
        if (!p) continue;
        const g = typeof p.group === "string" && p.group ? p.group : "";
        if (g) {
          if (!currentOg || currentOg.dataset.group !== g) {
            currentOg = document.createElement("optgroup");
            currentOg.label = typeof p.groupLabel === "string" && p.groupLabel
              ? p.groupLabel
              : g;
            currentOg.dataset.group = g;
            groupBySel.appendChild(currentOg);
          }
        } else {
          currentOg = null;
        }
        const opt = document.createElement("option");
        opt.value = p.f;
        opt.textContent = p.label;
        (currentOg || groupBySel).appendChild(opt);
      }
    } else {
      // Legacy props-only catalog: the legacy row fields stay groupable.
      for (const p of catalog.props) {
        const opt = document.createElement("option");
        opt.value = p.f;
        opt.textContent = p.label;
        groupBySel.appendChild(opt);
      }
    }
    groupBySel.value = typeof list.groupBy === "string" ? list.groupBy : "";
    groupBySel.addEventListener("change", () => {
      list.groupBy = groupBySel.value;
    });
    groupByRow.appendChild(groupBySel);
    wrap.appendChild(groupByRow);

    // Filters
    const fHead = document.createElement("h3");
    fHead.textContent = "Filters";
    wrap.appendChild(fHead);
    wrap.appendChild(groupEditor(list.filters, 0));

    // Cross-view rule
    const cHead = document.createElement("h3");
    cHead.textContent = "Include / exclude by other lists";
    wrap.appendChild(cHead);
    wrap.appendChild(crossViewEditor(list));

    // Fields shown on each row
    const fieldsHead = document.createElement("h3");
    fieldsHead.textContent = "Shown on each row";
    wrap.appendChild(fieldsHead);
    // SENTRY-HUD-Source#72: the selected fields draw in their SAVED order
    // with Move up / Move down controls (the Name Tags pattern). Newly
    // checked boxes still append to the end of list.fields.
    const fieldsNote = document.createElement("p");
    fieldsNote.className = "cl-note";
    fieldsNote.textContent = "The fields show on each row in this order. Use the arrows to reorder; Save lists keeps the order.";
    wrap.appendChild(fieldsNote);
    // The refresh hook keeps the ordered list in sync with the checkboxes
    // (review finding 1): checking or unchecking a box re-renders the
    // ordered list immediately, including items added from an empty
    // selection, so a newly added item can be reordered right away.
    let refreshFieldsOrder = () => {};
    const fieldsOrdered = orderedListEditor(list, "fields", "cl-selected-fields", () => {
      refreshFieldsOrder();
    });
    wrap.appendChild(fieldsOrdered.element);
    refreshFieldsOrder = fieldsOrdered.refresh;
    const fieldList = document.createElement("ul");
    fieldList.className = "cl-fields";
    for (const f of catalog.props) {
      const li = document.createElement("li");
      li.className = "cl-field-item";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = Array.isArray(list.fields) && list.fields.indexOf(f.f) !== -1;
      box.addEventListener("change", () => {
        const next = Array.isArray(list.fields) ? list.fields.slice() : [];
        const i = next.indexOf(f.f);
        if (box.checked && i === -1) next.push(f.f);
        if (!box.checked && i !== -1) next.splice(i, 1);
        list.fields = next;
        refreshFieldsOrder();
      });
      li.appendChild(box);
      const lab = document.createElement("span");
      lab.textContent = f.label;
      li.appendChild(lab);
      fieldList.appendChild(li);
    }
    // Issue #69: the local sighting times join the compact-row pickers.
    // They are local HUD data (the observed-player book), never fetched;
    // a row that was never observed shows nothing on the compact row.
    for (const extra of [{ f: "player.firstSeen", label: "First seen" }, { f: "player.lastSeen", label: "Last seen" }]) {
      if (catalog.props.some((p) => p && p.f === extra.f)) continue;
      const li = document.createElement("li");
      li.className = "cl-field-item";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = Array.isArray(list.fields) && list.fields.indexOf(extra.f) !== -1;
      box.addEventListener("change", () => {
        const next = Array.isArray(list.fields) ? list.fields.slice() : [];
        const i = next.indexOf(extra.f);
        if (box.checked && i === -1) next.push(extra.f);
        if (!box.checked && i !== -1) next.splice(i, 1);
        list.fields = next;
        refreshFieldsOrder();
      });
      li.appendChild(box);
      const lab = document.createElement("span");
      lab.textContent = extra.label;
      li.appendChild(lab);
      fieldList.appendChild(li);
    }
    wrap.appendChild(fieldList);

    // v0.1.6 (issue #27): columns of this list's expanded table view.
    wrap.appendChild(tableColumnsEditor(list));

    return wrap;
  }

  // --- v0.1.6 (issue #27): expanded table column picker ---

  const TABLE_GROUP_ORDER = ["player", "reputation", "intel", "mainOrg", "affiliateOrgs", "orgs"];
  const TABLE_GROUP_LABELS = {
    player: "Player",
    reputation: "Player reputation",
    intel: "Private intel (signed in)",
    mainOrg: "Main org",
    affiliateOrgs: "Affiliate orgs",
    orgs: "Any org",
  };

  function tableColumnChoices() {
    const lt = window.SentryHudListTable;
    if (lt && typeof lt.columnChoices === "function") return lt.columnChoices();
    const entries = Array.isArray(catalog.catalog) ? catalog.catalog : [];
    return entries
      .filter((e) => e && e.key && e.type !== "image" && e.key !== "player.handle")
      .map((e) => ({ key: e.key, label: e.label || e.key, group: e.group || "player", auth: e.auth === true }));
  }

  // --- SENTRY-HUD-Source#72: ordered "selected" list with Move up/down ---
  //
  // One <ul> per picker showing the currently selected ids of a list's
  // saved array (list.fields or list.tableColumns) in their SAVED order,
  // each with a Move up / Move down button (the Name Tags cw-move pattern,
  // class cl-move). Move up is disabled on the first item and Move down on
  // the last; the moved item's button keeps keyboard focus so repeated
  // moves are easy. The order persists through the existing Save lists
  // button (no new settings keys; normalizeColumns()/columns() keep the
  // saved order). Newly checked boxes elsewhere still append to the end.

  // The display label of one saved id: the editor's props catalog first
  // (legacy ids), then the shared list-table labelFor (catalog keys).
  function selectedLabel(id) {
    const p = propById(id);
    if (p) return p.label;
    const lt = window.SentryHudListTable;
    if (lt && typeof lt.labelFor === "function") return lt.labelFor(id);
    return String(id);
  }

  function orderedListEditor(list, key, className, onExternalChange) {
    const wrap = document.createElement("div");
    wrap.className = "cl-ordered " + className;
    const ul = document.createElement("ul");
    ul.className = "cl-fields cl-ordered-list";
    wrap.appendChild(ul);
    const empty = document.createElement("p");
    empty.className = "cl-note cl-ordered-empty";
    empty.textContent = key === "tableColumns"
      ? "No columns selected. The player name always shows as the first column."
      : "No fields selected. The row shows the player name only.";
    wrap.appendChild(empty);
    // The checkbox handlers call this after they change the saved array, so
    // the ordered list always mirrors it (review finding 1). The move
    // handlers call it too; the guard keeps that from recursing.
    let rendering = false;

    function renderOrdered() {
      rendering = true;
      try {
        renderOrderedBody();
      } finally {
        rendering = false;
      }
    }

    function renderOrderedBody() {
      ul.textContent = "";
      const arr = Array.isArray(list[key]) ? list[key] : [];
      empty.hidden = arr.length > 0;
      arr.forEach((id, i) => {
        const li = document.createElement("li");
        li.className = "cl-field-item cl-ordered-item";
        li.setAttribute("data-id", String(id));
        const name = document.createElement("span");
        name.className = "cl-ordered-name";
        name.textContent = " " + selectedLabel(id);
        li.appendChild(name);
        const up = document.createElement("button");
        up.type = "button";
        up.className = "cl-move cl-move-up";
        up.textContent = "\u25B2";
        up.title = "Move up";
        const label = selectedLabel(id);
        up.setAttribute("aria-label", "Move " + label + " up");
        up.disabled = i === 0;
        const down = document.createElement("button");
        down.type = "button";
        down.className = "cl-move cl-move-down";
        down.textContent = "\u25BC";
        down.title = "Move down";
        down.setAttribute("aria-label", "Move " + label + " down");
        down.disabled = i === arr.length - 1;
        const move = (delta) => {
          const cur = Array.isArray(list[key]) ? list[key] : [];
          const at = cur.indexOf(id);
          const to = at + delta;
          if (at < 0 || to < 0 || to >= cur.length) return;
          const lt = window.SentryHudListTable;
          if (lt && typeof lt.moveInList === "function") {
            list[key] = lt.moveInList(cur, id, delta);
          } else {
            const next = cur.slice();
            const tmp = next[at];
            next[at] = next[to];
            next[to] = tmp;
            list[key] = next;
          }
          renderOrdered();
          if (typeof onExternalChange === "function") onExternalChange();
          // Keep keyboard focus on the moved item's button so repeated
          // moves are easy: the item moved to index `to`, and the first
          // child is the label span, so the up button sits at index 1 and
          // the down button at index 2. At the ends one of those buttons
          // is now disabled and a disabled button drops focus in a real
          // browser (review finding 4), so focus the other, still enabled
          // button instead.
          const target = ul.children[to];
          if (target && target.children) {
            const upBtn = target.children[1];
            const downBtn = target.children[2];
            const btn = delta === -1
              ? (upBtn && upBtn.disabled ? downBtn : upBtn)
              : (downBtn && downBtn.disabled ? upBtn : downBtn);
            if (btn && typeof btn.focus === "function") btn.focus();
          }
        };
        up.addEventListener("click", () => { if (i > 0) move(-1); });
        down.addEventListener("click", () => { if (i < arr.length - 1) move(1); });
        li.appendChild(up);
        li.appendChild(down);
        ul.appendChild(li);
      });
    }

    renderOrdered();
    return {
      element: wrap,
      refresh: () => {
        if (rendering) return;
        renderOrdered();
      },
    };
  }

  function tableColumnsEditor(list) {
    const lt = window.SentryHudListTable || null;
    const box = document.createElement("div");
    box.className = "cl-table-columns";

    const head = document.createElement("h3");
    head.textContent = "Expanded table columns";
    box.appendChild(head);

    const note = document.createElement("p");
    note.className = "cl-note";
    note.textContent = "The player name is always the first column. Chosen columns show on the list widget at all times; use Expand there (interact mode) to show more rows.";
    box.appendChild(note);

    // SENTRY-HUD-Source#72: the selected columns draw in their SAVED order
    // with Move up / Move down controls. Newly checked boxes still append
    // to the end of list.tableColumns.
    let refreshColumnsOrder = () => {};
    const colsOrdered = orderedListEditor(list, "tableColumns", "cl-selected-columns", () => {
      refreshColumnsOrder();
    });
    box.appendChild(colsOrdered.element);
    refreshColumnsOrder = colsOrdered.refresh;

    const chosen = Array.isArray(list.tableColumns) ? list.tableColumns : [];
    const choices = tableColumnChoices();
    for (const group of TABLE_GROUP_ORDER) {
      const inGroup = choices.filter((c) => c.group === group);
      if (!inGroup.length) continue;
      const gHead = document.createElement("div");
      gHead.className = "cl-table-group";
      gHead.textContent = TABLE_GROUP_LABELS[group] || group;
      box.appendChild(gHead);
      const ul = document.createElement("ul");
      ul.className = "cl-fields cl-table-fields";
      for (const c of inGroup) {
        const li = document.createElement("li");
        li.className = "cl-field-item cl-table-col";
        li.setAttribute("data-key", c.key);
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = lt && typeof lt.columnsInclude === "function"
          ? lt.columnsInclude(chosen, c.key)
          : chosen.indexOf(c.key) !== -1;
        cb.addEventListener("change", () => {
          const cur = Array.isArray(list.tableColumns) ? list.tableColumns : [];
          if (lt && typeof lt.toggleColumn === "function") {
            list.tableColumns = lt.toggleColumn(cur, c.key, cb.checked);
          } else {
            const next = cur.slice();
            const i = next.indexOf(c.key);
            if (cb.checked && i === -1) next.push(c.key);
            if (!cb.checked && i !== -1) next.splice(i, 1);
            list.tableColumns = next;
          }
          refreshColumnsOrder();
        });
        li.appendChild(cb);
        const lab = document.createElement("span");
        lab.textContent = " " + c.label;
        li.appendChild(lab);
        ul.appendChild(li);
      }
      box.appendChild(ul);
    }

    const avatarRow = (cls, text, prop) => {
      const row = document.createElement("label");
      row.className = "cl-row " + cls;
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = list[prop] === true;
      cb.addEventListener("change", () => { list[prop] = cb.checked; });
      row.appendChild(cb);
      const t = document.createElement("span");
      t.textContent = " " + text;
      row.appendChild(t);
      return row;
    };
    box.appendChild(avatarRow("cl-table-player-avatar", "Show the player avatar left of the name", "tablePlayerAvatar"));
    box.appendChild(avatarRow("cl-table-org-avatar", "Show the main org avatar left of the name", "tableMainOrgAvatar"));

    const limitRow = document.createElement("div");
    limitRow.className = "cl-row";
    const limitLab = document.createElement("span");
    limitLab.className = "cl-label";
    limitLab.textContent = "Rows in expanded table";
    limitRow.appendChild(limitLab);
    const limitInput = document.createElement("input");
    limitInput.type = "number";
    limitInput.className = "cl-table-limit";
    limitInput.min = "1";
    limitInput.max = "24";
    limitInput.value = String(Number(list.tableLimit) || 20);
    limitInput.addEventListener("change", () => {
      const n = Number(limitInput.value);
      if (Number.isInteger(n)) list.tableLimit = n;
    });
    limitRow.appendChild(limitInput);
    box.appendChild(limitRow);

    return box;
  }

  function render() {
    if (!bookEl) return;
    bookEl.innerHTML = "";

    // Global overlay layout & default fall-off controls for all filter lists.
    const globalBar = document.createElement("div");
    globalBar.className = "cl-global-options";

    const layoutRow = document.createElement("div");
    layoutRow.className = "cl-row";
    const layoutLab = document.createElement("span");
    layoutLab.className = "cl-label";
    layoutLab.textContent = "Overlay widget mode";
    layoutRow.appendChild(layoutLab);
    const layoutSel = document.createElement("select");
    layoutSel.className = "cl-overlay-layout";
    const optPer = document.createElement("option");
    optPer.value = "per-list";
    optPer.textContent = "One widget per filter list";
    layoutSel.appendChild(optPer);
    const optComb = document.createElement("option");
    optComb.value = "combined";
    optComb.textContent = "One combined widget (all filter lists)";
    layoutSel.appendChild(optComb);
    layoutSel.value = book.overlayLayout === "combined" ? "combined" : "per-list";
    layoutSel.addEventListener("change", () => {
      book.overlayLayout = layoutSel.value === "combined" ? "combined" : "per-list";
    });
    layoutRow.appendChild(layoutSel);
    globalBar.appendChild(layoutRow);

    const defFallRow = document.createElement("div");
    defFallRow.className = "cl-row";
    const defFallLab = document.createElement("span");
    defFallLab.className = "cl-label";
    defFallLab.textContent = "Default fall-off (new lists)";
    defFallRow.appendChild(defFallLab);
    defFallRow.appendChild(makeFallOffSelect(
      "cl-default-falloff",
      book.defaultFallOffMinutes || 10,
      (mins) => { book.defaultFallOffMinutes = mins; }
    ));
    globalBar.appendChild(defFallRow);
    bookEl.appendChild(globalBar);

    // The list picker (one row per saved list).
    if (!book.lists.length) {
      const empty = document.createElement("p");
      empty.className = "cl-empty";
      empty.textContent = "No saved lists yet. Add one to start.";
      bookEl.appendChild(empty);
    }
    for (const v of book.lists) {
      if (!v) continue;
      const row = document.createElement("div");
      row.className = "cl-item" + (v.id === selectedId ? " cl-item-selected" : "");
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "cl-pick";
      pick.textContent = String(v.name == null ? v.id : v.name);
      pick.addEventListener("click", () => selectList(v.id));
      row.appendChild(pick);
      const shown = document.createElement("span");
      shown.className = "cl-shown";
      shown.textContent = v.show === true ? "shown" : "hidden";
      row.appendChild(shown);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "cl-remove";
      del.textContent = "Delete";
      del.addEventListener("click", () => removeList(v.id));
      row.appendChild(del);
      bookEl.appendChild(row);
    }

    // The selected list's form.
    const list = selectedList();
    if (list) {
      const formWrap = document.createElement("div");
      formWrap.className = "cl-form-wrap";
      formWrap.appendChild(formEditor(list));
      bookEl.appendChild(formWrap);
    }
  }

  function applyBook() {
    // Send the whole book; the main process normalizes it (an invalid set
    // is rejected as a unit), persists it, rebuilds the rows and pushes.
    api.set(book).then((payload) => {
      if (!payload || typeof payload !== "object") throw new Error("bad payload");
      showError(null);
      // Re-read the normalized book from the payload so the editor shows
      // exactly what was saved (ids, names, cross-view targets).
      // The payload carries the overlay shape; the book shape lives in the
      // main process, so keep the local book and just clear the error.
      render();
    }, (err) => {
      showError("Could not save the lists: " + String((err && err.message) || err));
    });
  }

  function init() {
    Promise.all([
      api.book ? api.book() : Promise.resolve({ lists: [], selected: "" }),
      api.catalog ? api.catalog() : Promise.resolve({ props: [] }),
    ]).then(([savedBook, cat]) => {
      catalog = cat && Array.isArray(cat.props) ? cat : { props: [] };
      // Load the full saved book (every list, with its filter rules and
      // cross-view rule) for editing. The overlay payload (contact-lists:
      // get) is the display shape and is never used to rebuild the book.
      book = savedBook && Array.isArray(savedBook.lists)
        ? {
            lists: savedBook.lists.map((v) => ({ ...v })),
            selected: String(savedBook.selected || ""),
            overlayLayout: savedBook.overlayLayout === "combined" ? "combined" : "per-list",
            defaultFallOffMinutes: Number(savedBook.defaultFallOffMinutes) || 10,
          }
        : { lists: [], selected: "", overlayLayout: "per-list", defaultFallOffMinutes: 10 };
      selectedId = book.lists.length ? book.lists[0].id : "";
      render();
    }, (err) => {
      showError("Could not load the lists: " + String((err && err.message) || err));
    });

    if (addBtn) addBtn.addEventListener("click", addList);
    if (saveBtn) saveBtn.addEventListener("click", applyBook);
    if (refreshBtn) refreshBtn.addEventListener("click", () => {
      api.refresh().then(() => showError(null), (err) => {
        showError("Could not refresh the lists: " + String((err && err.message) || err));
      });
    });
  }

  init();
})();
