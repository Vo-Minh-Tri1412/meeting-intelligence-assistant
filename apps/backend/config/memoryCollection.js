import { randomUUID } from "node:crypto";
import { FIXTURE_ACCOUNTS, FIXTURE_MEETING_ID, FIXTURE_MEETING_PASSWORD } from "./fixtureMode.js";

const stores = new Map();

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function getPath(row, path) {
  if (!path) return undefined;
  return String(path).split(".").reduce((value, key) => (
    value == null ? undefined : value[key]
  ), row);
}

function setPath(row, path, value) {
  const keys = String(path).split(".");
  let target = row;
  keys.slice(0, -1).forEach((key) => {
    if (target[key] == null || typeof target[key] !== "object") target[key] = {};
    target = target[key];
  });
  target[keys.at(-1)] = clone(value);
}

function unsetPath(row, path) {
  const keys = String(path).split(".");
  let target = row;
  keys.slice(0, -1).forEach((key) => {
    if (target?.[key] == null) return;
    target = target[key];
  });
  if (target) delete target[keys.at(-1)];
}

function matches(row, filter = {}) {
  if (!filter || typeof filter !== "object") return true;
  if (Object.prototype.hasOwnProperty.call(filter, "$or")) {
    if (!filter.$or.some((item) => matches(row, item))) return false;
  }
  return Object.entries(filter).every(([key, expected]) => {
    if (key === "$or") return true;
    if (key === "$and") return expected.every((item) => matches(row, item));
    const actual = getPath(row, key);
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      if (Object.prototype.hasOwnProperty.call(expected, "$in")) {
        return expected.$in.some((value) => actual === value || (Array.isArray(actual) && actual.includes(value)));
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$exists")) {
        const exists = actual !== undefined;
        return expected.$exists ? exists : !exists;
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$gt")) {
        return actual > expected.$gt;
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$lt")) {
        return actual < expected.$lt;
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$ne")) {
        return actual !== expected.$ne;
      }
      if (Object.prototype.hasOwnProperty.call(expected, "$eq")) {
        return actual === expected.$eq;
      }
    }
    if (expected === null) return actual === undefined || actual === null;
    return actual === expected;
  });
}

function applyUpdate(row, update) {
  if (update.$set) {
    Object.entries(update.$set).forEach(([key, value]) => setPath(row, key, value));
  }
  if (update.$unset) {
    Object.keys(update.$unset).forEach((key) => unsetPath(row, key));
  }
  if (update.$addToSet) {
    Object.entries(update.$addToSet).forEach(([key, value]) => {
      const current = getPath(row, key);
      const list = Array.isArray(current) ? current : [];
      if (!list.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
        setPath(row, key, [...list, clone(value)]);
      }
    });
  }
  if (update.$pull) {
    Object.entries(update.$pull).forEach(([key, value]) => {
      const current = getPath(row, key);
      if (!Array.isArray(current)) return;
      setPath(row, key, current.filter((item) => item !== value));
    });
  }
  if (update.$push) {
    Object.entries(update.$push).forEach(([key, value]) => {
      const current = getPath(row, key);
      setPath(row, key, [...(Array.isArray(current) ? current : []), clone(value)]);
    });
  }
}

export function createMemoryCollection(name) {
  if (!stores.has(name)) stores.set(name, []);
  const rows = stores.get(name);

  function projected(row, projection) {
    if (!projection) return clone(row);
    const hasIncludes = Object.values(projection).some((value) => value === 1);
    if (!hasIncludes) {
      const result = clone(row);
      Object.entries(projection).forEach(([key, value]) => {
        if (value === 0) unsetPath(result, key);
      });
      return result;
    }
    const result = {};
    Object.entries(projection).forEach(([key, value]) => {
      if (value === 1) {
        const found = getPath(row, key);
        if (found !== undefined) setPath(result, key, found);
      }
    });
    return result;
  }

  return {
    async insertOne(document) {
      const inserted = clone(document);
      inserted._id ||= randomUUID();
      rows.push(inserted);
      return { acknowledged: true, insertedId: inserted._id };
    },
    async insertMany(documents) {
      const insertedIds = [];
      for (const document of documents || []) {
        const inserted = clone(document);
        inserted._id ||= randomUUID();
        rows.push(inserted);
        insertedIds.push(inserted._id);
      }
      return { acknowledged: true, insertedIds };
    },
    async findOne(filter, options = {}) {
      const row = rows.find((item) => matches(item, filter));
      return row ? projected(row, options?.projection) : null;
    },
    find(filter = {}, options = {}) {
      let result = rows.filter((item) => matches(item, filter)).map((item) => clone(item));
      const cursor = {
        sort(spec) {
          result.sort((left, right) => {
            for (const [key, direction] of Object.entries(spec || {})) {
              const a = getPath(left, key);
              const b = getPath(right, key);
              if (a == null && b == null) continue;
              if (a == null) return direction < 0 ? 1 : -1;
              if (b == null) return direction < 0 ? -1 : 1;
              if (a < b) return direction < 0 ? 1 : -1;
              if (a > b) return direction < 0 ? -1 : 1;
            }
            return 0;
          });
          return cursor;
        },
        limit(count) {
          result = result.slice(0, count);
          return cursor;
        },
        async toArray() {
          return result.map((row) => projected(row, options?.projection));
        },
      };
      return cursor;
    },
    async updateOne(filter, update, { upsert = false } = {}) {
      const row = rows.find((item) => matches(item, filter));
      if (!row) {
        if (!upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
        const inserted = {};
        for (const [key, value] of Object.entries(filter)) {
          if (!key.startsWith("$") && (value === null || typeof value !== "object")) setPath(inserted, key, value);
        }
        applyUpdate(inserted, update);
        inserted._id ??= randomUUID();
        rows.push(inserted);
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: inserted._id };
      }
      applyUpdate(row, update);
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter, update) {
      let matchedCount = 0;
      for (const row of rows) {
        if (!matches(row, filter)) continue;
        applyUpdate(row, update);
        matchedCount++;
      }
      return { acknowledged: true, matchedCount, modifiedCount: matchedCount };
    },
    async findOneAndUpdate(filter, update) {
      const row = rows.find((item) => matches(item, filter));
      if (!row) return { value: null };
      applyUpdate(row, update);
      return { value: clone(row) };
    },
    async deleteOne(filter) {
      const index = rows.findIndex((item) => matches(item, filter));
      if (index < 0) return { acknowledged: true, deletedCount: 0 };
      rows.splice(index, 1);
      return { acknowledged: true, deletedCount: 1 };
    },
    async deleteMany(filter) {
      let deletedCount = 0;
      for (let index = rows.length - 1; index >= 0; index--) {
        if (!matches(rows[index], filter)) continue;
        rows.splice(index, 1);
        deletedCount++;
      }
      return { acknowledged: true, deletedCount };
    },
    async countDocuments(filter = {}) {
      return rows.filter((item) => matches(item, filter)).length;
    },
  };
}

export function seedFixtureData() {
  const users = createMemoryCollection("users");
  const meetings = createMemoryCollection("meetings");
  const projects = createMemoryCollection("projects");

  if (!stores.get("users").length) {
    for (const account of FIXTURE_ACCOUNTS) {
      stores.get("users").push({
        _id: randomUUID(),
        emailId: account.emailId,
        displayName: account.displayName,
        password: account.password,
        meetId: "",
      });
    }
  }
  if (!stores.get("projects").length) {
    stores.get("projects").push({
      _id: randomUUID(),
      id: "11111111-2222-4333-8444-555555555555",
      name: "Fixture Project",
      ownerEmail: "aaa@test.local",
      members: [
        { id: "aaa", name: "AAA", email: "aaa@test.local", aliases: "", role: "Owner" },
        { id: "bbb", name: "BBB", email: "bbb@test.local", aliases: "", role: "Member" },
        { id: "ccc", name: "CCC", email: "ccc@test.local", aliases: "", role: "Member" },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  if (!stores.get("meetings").length) {
    stores.get("meetings").push({
      _id: randomUUID(),
      meetId: FIXTURE_MEETING_ID,
      name: "Fixture Meeting",
      projectId: "11111111-2222-4333-8444-555555555555",
      createdAt: new Date().toISOString(),
      password: FIXTURE_MEETING_PASSWORD,
      captureMode: "MULTITRACK",
      micCapacity: 3,
      primaryStreaming: true,
      owner: { emailId: "aaa@test.local", permision: "allow" },
      user: { emailId: "bbb@test.local", permision: "" },
      participants: ["aaa@test.local", "bbb@test.local", "ccc@test.local"],
      moderators: ["aaa@test.local"],
    });
  }
  return { users, meetings, projects };
}
