const express = require("express");
const { Pool } = require("pg");

const PORT = Number(process.env.PORT) || 3000;

function buildDbConfig() {
  const host = process.env.DB_HOST || "localhost";
  const sslEnabled =
    process.env.DB_SSL === "true" ||
    (process.env.DB_SSL !== "false" &&
      host !== "localhost" &&
      host !== "127.0.0.1" &&
      host !== "db");

  return {
    host,
    port: Number(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME || "appdb",
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "postgres",
    ssl: sslEnabled ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    max: 10,
  };
}

function createApp({ pool = new Pool(buildDbConfig()) } = {}) {
  const app = express();
  app.use(express.json());

  let schemaReady = false;
  let schemaPromise = null;

  async function ensureSchema() {
    if (schemaReady) return;
    if (!schemaPromise) {
      schemaPromise = pool
        .query(`
          CREATE TABLE IF NOT EXISTS items (
            id SERIAL PRIMARY KEY,
            title VARCHAR(255) NOT NULL,
            completed BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          );
        `)
        .then(() => {
          schemaReady = true;
        })
        .catch((err) => {
          schemaPromise = null;
          throw err;
        });
    }
    return schemaPromise;
  }

  // ALB target group health check endpoint (must return 200 when container is up)
  app.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok", service: "backend" });
  });

  // API health check routed via ALB (/api/*) including live PostgreSQL status
  app.get("/api/health", async (_req, res) => {
    try {
      await ensureSchema();
      const result = await pool.query("SELECT NOW() AS server_time");
      res.status(200).json({
        status: "ok",
        service: "backend",
        database: "connected",
        serverTime: result.rows[0].server_time,
      });
    } catch (err) {
      res.status(503).json({
        status: "degraded",
        service: "backend",
        database: "disconnected",
        error: err.message,
      });
    }
  });

  app.get("/api/items", async (_req, res) => {
    try {
      await ensureSchema();
      const result = await pool.query(
        "SELECT id, title, completed, created_at FROM items ORDER BY id DESC"
      );
      res.json({ items: result.rows });
    } catch (err) {
      res.status(500).json({ error: "Failed to fetch items", details: err.message });
    }
  });

  app.post("/api/items", async (req, res) => {
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    if (!title) {
      return res.status(400).json({ error: "Title is required" });
    }
    if (title.length > 255) {
      return res.status(400).json({ error: "Title must be 255 characters or fewer" });
    }

    try {
      await ensureSchema();
      const result = await pool.query(
        "INSERT INTO items (title) VALUES ($1) RETURNING id, title, completed, created_at",
        [title]
      );
      res.status(201).json({ item: result.rows[0] });
    } catch (err) {
      res.status(500).json({ error: "Failed to create item", details: err.message });
    }
  });

  app.patch("/api/items/:id", async (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid item id" });
    }

    const completed = req.body?.completed;
    if (typeof completed !== "boolean") {
      return res.status(400).json({ error: "Boolean 'completed' field is required" });
    }

    try {
      await ensureSchema();
      const result = await pool.query(
        "UPDATE items SET completed = $1 WHERE id = $2 RETURNING id, title, completed, created_at",
        [completed, id]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: "Item not found" });
      }
      res.json({ item: result.rows[0] });
    } catch (err) {
      res.status(500).json({ error: "Failed to update item", details: err.message });
    }
  });

  app.delete("/api/items/:id", async (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid item id" });
    }

    try {
      await ensureSchema();
      const result = await pool.query(
        "DELETE FROM items WHERE id = $1 RETURNING id",
        [id]
      );
      if (result.rowCount === 0) {
        return res.status(404).json({ error: "Item not found" });
      }
      res.json({ deletedId: result.rows[0].id });
    } catch (err) {
      res.status(500).json({ error: "Failed to delete item", details: err.message });
    }
  });

  return { app, pool, ensureSchema };
}

if (require.main === module) {
  const { app, pool, ensureSchema } = createApp();
  ensureSchema().catch((err) => {
    console.warn("Initial schema check deferred:", err.message);
  });

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Backend API listening on port ${PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { createApp, buildDbConfig };
