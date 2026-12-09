const healthBadge = document.getElementById("health-badge");
const itemForm = document.getElementById("item-form");
const itemInput = document.getElementById("item-input");
const itemsList = document.getElementById("items-list");
const emptyState = document.getElementById("empty-state");
const errorBanner = document.getElementById("error-banner");
const refreshBtn = document.getElementById("refresh-btn");

function showError(message) {
  if (!message) {
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = message;
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    if (res.ok && data.database === "connected") {
      healthBadge.className = "badge badge-ok";
      healthBadge.textContent = "API & PostgreSQL Connected";
    } else {
      healthBadge.className = "badge badge-error";
      healthBadge.textContent = `DB ${data.database || "unavailable"}`;
    }
  } catch {
    healthBadge.className = "badge badge-error";
    healthBadge.textContent = "API Unreachable";
  }
}

function renderItems(items) {
  itemsList.innerHTML = "";
  emptyState.hidden = items.length > 0;

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "item-row";

    const label = document.createElement("label");
    label.className = "item-label";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(item.completed);
    checkbox.addEventListener("change", () => toggleItem(item.id, checkbox.checked));

    const titleSpan = document.createElement("span");
    titleSpan.className = `item-title${item.completed ? " completed" : ""}`;
    titleSpan.textContent = item.title;

    label.append(checkbox, titleSpan);

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "delete-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", () => deleteItem(item.id));

    li.append(label, deleteBtn);
    itemsList.appendChild(li);
  }
}

async function loadItems() {
  try {
    showError("");
    const res = await fetch("/api/items");
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to load tasks");
    }
    renderItems(data.items || []);
  } catch (err) {
    showError(err.message);
  }
}

async function toggleItem(id, completed) {
  try {
    showError("");
    const res = await fetch(`/api/items/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed }),
    });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || "Failed to update task");
    }
    await loadItems();
  } catch (err) {
    showError(err.message);
  }
}

async function deleteItem(id) {
  try {
    showError("");
    const res = await fetch(`/api/items/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || "Failed to delete task");
    }
    await loadItems();
  } catch (err) {
    showError(err.message);
  }
}

itemForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const title = itemInput.value.trim();
  if (!title) return;

  try {
    showError("");
    const res = await fetch("/api/items", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to create task");
    }
    itemInput.value = "";
    await loadItems();
  } catch (err) {
    showError(err.message);
  }
});

refreshBtn.addEventListener("click", () => {
  checkHealth();
  loadItems();
});

checkHealth();
loadItems();
