const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp, buildDbConfig } = require("../server");

function createMockPool(rows = []) {
  const store = [...rows];
  let nextId = store.length ? Math.max(...store.map((r) => r.id)) + 1 : 1;

  return {
    async query(sql, params = []) {
      const normalized = sql.trim();
      if (normalized.startsWith("CREATE TABLE IF NOT EXISTS items")) {
        return { rows: [], rowCount: 0 };
      }
      if (normalized.startsWith("SELECT NOW()")) {
        return { rows: [{ server_time: "2026-12-09T00:00:00.000Z" }], rowCount: 1 };
      }
      if (normalized.startsWith("SELECT id, title, completed, created_at FROM items")) {
        return { rows: [...store].sort((a, b) => b.id - a.id), rowCount: store.length };
      }
      if (normalized.startsWith("INSERT INTO items")) {
        const item = {
          id: nextId++,
          title: params[0],
          completed: false,
          created_at: "2026-12-09T00:00:00.000Z",
        };
        store.push(item);
        return { rows: [item], rowCount: 1 };
      }
      if (normalized.startsWith("UPDATE items SET completed")) {
        const [completed, id] = params;
        const item = store.find((r) => r.id === id);
        if (!item) return { rows: [], rowCount: 0 };
        item.completed = completed;
        return { rows: [item], rowCount: 1 };
      }
      if (normalized.startsWith("DELETE FROM items")) {
        const [id] = params;
        const idx = store.findIndex((r) => r.id === id);
        if (idx === -1) return { rows: [], rowCount: 0 };
        const [removed] = store.splice(idx, 1);
        return { rows: [{ id: removed.id }], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${normalized}`);
    },
    async end() {},
  };
}

test("buildDbConfig disables SSL for localhost and enables it for remote hosts", () => {
  const originalHost = process.env.DB_HOST;
  const originalSsl = process.env.DB_SSL;

  try {
    delete process.env.DB_SSL;
    process.env.DB_HOST = "localhost";
    assert.equal(buildDbConfig().ssl, false);

    process.env.DB_HOST = "my-rds.cluster.us-east-1.rds.amazonaws.com";
    assert.deepEqual(buildDbConfig().ssl, { rejectUnauthorized: false });
  } finally {
    if (originalHost === undefined) delete process.env.DB_HOST;
    else process.env.DB_HOST = originalHost;
    if (originalSsl === undefined) delete process.env.DB_SSL;
    else process.env.DB_SSL = originalSsl;
  }
});

test("REST endpoints /health, /api/health, and /api/items CRUD work end-to-end", async () => {
  const { app } = createApp({ pool: createMockPool() });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { status: "ok", service: "backend" });

    const apiHealthRes = await fetch(`${base}/api/health`);
    assert.equal(apiHealthRes.status, 200);
    const apiHealth = await apiHealthRes.json();
    assert.equal(apiHealth.database, "connected");

    const createRes = await fetch(`${base}/api/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Deploy 3-tier app" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.item.title, "Deploy 3-tier app");
    assert.equal(created.item.completed, false);

    const listRes = await fetch(`${base}/api/items`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.items.length, 1);

    const patchRes = await fetch(`${base}/api/items/${created.item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: true }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).item.completed, true);

    const deleteRes = await fetch(`${base}/api/items/${created.item.id}`, {
      method: "DELETE",
    });
    assert.equal(deleteRes.status, 200);
    assert.equal((await deleteRes.json()).deletedId, created.item.id);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
