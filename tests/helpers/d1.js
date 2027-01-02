// A D1 stand-in on node:sqlite, so the Plus flow tests run the real SQL.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function fakeD1(files, extra = "") {
  const db = new DatabaseSync(":memory:");
  for (const f of files) db.exec(readFileSync(new URL(`../../migrations/${f}`, import.meta.url), "utf8"));
  if (extra) db.exec(extra);
  const d1 = {
    raw: db,
    failNext: null, // a RegExp: the next matching statement throws once
    prepare(sql) {
      let args = [];
      const run = (kind) => {
        if (d1.failNext && d1.failNext.test(sql)) { d1.failNext = null; throw new Error("D1_ERROR: simulated outage"); }
        const st = db.prepare(sql);
        if (kind === "first") return st.get(...args) ?? null;
        if (kind === "all") return { results: st.all(...args) };
        const r = st.run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      };
      const api = {
        bind(...a) { args = a.map((v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v)); return api; },
        first: async () => run("first"), all: async () => run("all"), run: async () => run("run")
      };
      return api;
    }
  };
  return d1;
}
