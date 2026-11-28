import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { documentQuery, foldDocumentText } from "./documentQuery.js";

const MAX_DOCUMENTS_PER_PROJECT = 20;
const EVIDENCE_LIMIT = 5;
const METADATA = "id, project_id AS projectId, name, size, created_at AS createdAt, owner";

export function createProjectDocumentStore(filename) {
  let database;
  function db() {
    if (database) return database;
    if (filename !== ":memory:") mkdirSync(path.dirname(filename), { recursive: true });
    const connection = new DatabaseSync(filename);
    try {
      connection.exec(`
        PRAGMA busy_timeout = 2000;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS documents (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
          sha256 TEXT NOT NULL, owner TEXT NOT NULL, size INTEGER NOT NULL,
          created_at TEXT NOT NULL, content BLOB NOT NULL,
          UNIQUE(project_id, name_key)
        );
        CREATE TABLE IF NOT EXISTS chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          kind TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS document_chunks ON chunks(document_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunk_search USING fts5(search_text);
        CREATE TRIGGER IF NOT EXISTS delete_chunk_search AFTER DELETE ON chunks BEGIN
          DELETE FROM chunk_search WHERE rowid = old.id;
        END;
      `);
    } catch (error) {
      connection.close();
      throw error;
    }
    database = connection;
    return database;
  }

  function list(projectId) {
    return db().prepare(`SELECT ${METADATA} FROM documents WHERE project_id = ? ORDER BY created_at DESC, id`)
      .all(projectId);
  }

  function add(projectId, { owner, name, content, chunks }) {
    const connection = db();
    const nameKey = name.normalize("NFC").toLowerCase();
    const sha256 = createHash("sha256").update(content).digest("hex");
    connection.exec("BEGIN IMMEDIATE");
    try {
      const existing = connection.prepare(`SELECT ${METADATA}, sha256 FROM documents WHERE project_id = ? AND name_key = ?`)
        .get(projectId, nameKey);
      if (existing) {
        const { sha256: previousHash, ...document } = existing;
        return previousHash === sha256 ? { document, created: false } : { error: "duplicate" };
      }
      if (connection.prepare("SELECT COUNT(*) AS count FROM documents WHERE project_id = ?").get(projectId).count >= MAX_DOCUMENTS_PER_PROJECT) {
        return { error: "capacity" };
      }
      const document = {
        id: randomUUID(), projectId, name, owner, size: content.length, createdAt: new Date().toISOString(),
      };
      connection.prepare(`
        INSERT INTO documents (id, project_id, name, name_key, sha256, owner, size, created_at, content)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(document.id, projectId, name, nameKey, sha256, document.owner, document.size, document.createdAt, content);
      const insertChunk = connection.prepare("INSERT INTO chunks (document_id, kind, start, end, text) VALUES (?, ?, ?, ?, ?)");
      const indexChunk = connection.prepare("INSERT INTO chunk_search (rowid, search_text) VALUES (?, ?)");
      for (const { kind, start, end, text } of chunks) {
        const { lastInsertRowid } = insertChunk.run(document.id, kind, start, end, text);
        indexChunk.run(lastInsertRowid, foldDocumentText(text));
      }
      connection.exec("COMMIT");
      return { document, created: true };
    } finally {
      // In this repository every early return leaves the transaction open.
      if (connection.isTransaction) connection.exec("ROLLBACK");
    }
  }

  function search(projectId, question) {
    const documents = list(projectId);
    const query = documentQuery(question, documents);
    if (!query || !documents.length) return [];
    const { documentIds, match, review } = query;
    const hasSelectedDocument = documentIds.length > 0;
    if (!match && !hasSelectedDocument && documents.length !== 1) return [];
    const scope = hasSelectedDocument ? `AND d.id IN (${documentIds.map(() => "?").join(", ")})` : "";
    const lookup = (terms, limit) => db().prepare(`
      SELECT c.id AS chunkId, d.id AS documentId, d.name, c.kind, c.start, c.end, c.text
      FROM chunks c
      JOIN documents d ON c.document_id = d.id
      ${terms ? "JOIN chunk_search ON chunk_search.rowid = c.id" : ""}
      WHERE d.project_id = ? ${scope}
      ${terms ? "AND chunk_search MATCH ? ORDER BY chunk_search.rank, c.id" : "ORDER BY c.id"}
      LIMIT ?
    `).all(projectId, ...documentIds, ...(terms ? [terms] : []), limit);
    const excerpts = review
      ? [...lookup('"chat luong" OR "kiem thu" OR "ground truth" OR "dinh luong"', 3), ...lookup(match, EVIDENCE_LIMIT)]
      : lookup(match, EVIDENCE_LIMIT);
    return [...new Map(excerpts.map((item) => [item.chunkId, item])).values()].slice(0, EVIDENCE_LIMIT)
      .map((item) => ({ ...item, chunkId: `document-chunk-${item.chunkId}` }));
  }

  return {
    list, add, search,
    catalog(projectId) {
      return db().prepare(`SELECT d.id, d.name,
        (SELECT COUNT(*) FROM chunks c WHERE c.document_id = d.id) AS indexedChunks
        FROM documents d WHERE d.project_id = ? ORDER BY d.created_at DESC`).all(projectId);
    },
    passages(projectId, documentId) {
      return db().prepare(`SELECT c.kind, c.start, c.end, c.text FROM chunks c
        JOIN documents d ON d.id = c.document_id WHERE d.project_id = ? AND d.id = ? ORDER BY c.id`)
        .all(projectId, documentId);
    },
    get(projectId, id) {
      return db().prepare(`SELECT ${METADATA} FROM documents WHERE project_id = ? AND id = ?`).get(projectId, id);
    },
    file(projectId, id) {
      return db().prepare("SELECT name, content FROM documents WHERE project_id = ? AND id = ?").get(projectId, id);
    },
    remove(projectId, id) {
      db().prepare("DELETE FROM documents WHERE project_id = ? AND id = ?").run(projectId, id);
    },
    purgeProject(projectId) {
      if (database || (filename !== ":memory:" && existsSync(filename))) {
        db().prepare("DELETE FROM documents WHERE project_id = ?").run(projectId);
      }
    },
  };
}
