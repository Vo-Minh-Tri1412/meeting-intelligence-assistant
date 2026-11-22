import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildRouterInput, recentTranscript, ROUTER_INPUT_POLICY } from "../apps/backend/live/routerInput.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = "synthetic_meeting_to_task";
const interval = 60000;
const utf8 = async (file) => (await readFile(file, "utf8")).replace(/^\uFEFF/, "");
const readLines = async (file) => (await utf8(file)).split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
const hash = (value) => createHash("sha256").update(value).digest("hex");

function candidate({ source, source_id, group_id, split, segments, pending_segment_ids, cards = [] }) {
  const final = new Map();
  for (const segment of segments) {
    if (segment.is_final === true && typeof segment.text === "string" && segment.text.trim()
        && (!final.has(segment.segment_id) || segment.revision > final.get(segment.segment_id).revision)) {
      final.set(segment.segment_id, segment);
    }
  }
  const pending = pending_segment_ids.map((id) => final.get(id));
  if (!pending.length || pending.some((segment) => !segment) || new Set(pending).size !== pending.length) {
    throw new Error(`Invalid pending segment IDs for ${source_id}`);
  }
  return {
    schema_version: "1.0", sample_id: `${source}:${source_id}`, source, source_id, group_id, split,
    ...buildRouterInput(recentTranscript(final.values()), pending, cards),
    annotation: { input_policy: ROUTER_INPUT_POLICY },
    call_llm: null, needs_deep: null, reviewed: false, reviewer: "", label_reason: "", label_policy: "router-v1",
  };
}

function timedSegments(transcript) {
  const segments = [];
  for (const line of transcript.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const turn = /^\s*\[(\d\d):(\d\d):(\d\d)\]\s+[^:]+:\s*(\S.*)\s*$/u.exec(line);
    if (turn) {
      const [, hours, minutes, seconds, text] = turn;
      const time = (+hours * 3600 + +minutes * 60 + +seconds) * 1000;
      segments.push({ segment_id: `t${segments.length}`, revision: 1, start_ms: time, text, is_final: true });
    } else if (segments.length) {
      segments.at(-1).text += `\n${line.trim()}`;
    } else {
      throw new Error("Transcript does not start with a timestamped turn");
    }
  }
  return segments;
}

function corpusWindows(group, split, segments) {
  const rows = [];
  const observed = [];
  let pending = [];
  let due = (segments[0]?.start_ms ?? 0) + interval;
  function flush() {
    rows.push(candidate({ source, source_id: `${group}:w${rows.length + 1}`,
      group_id: `${source}:${group}`, split, segments: observed, pending_segment_ids: pending }));
    pending = [];
    due += interval;
  }
  for (const segment of segments) {
    if (pending.length && segment.start_ms > due) flush();
    due = Math.max(due, segment.start_ms);
    observed.push(segment);
    pending.push(segment.segment_id);
  }
  if (pending.length) flush();
  return rows;
}

async function corpusCandidates(directory, exclusions) {
  const excluded = new Set((await readLines(exclusions)).filter((row) => row.source === source)
    .map((row) => row.group_id.split(":").at(-1)));
  const entries = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !excluded.has(entry.name))
    .map(({ name }) => ({ name, hash: hash(name) })).sort((a, b) => a.hash.localeCompare(b.hash));
  const eligible = [];
  for (const { name } of entries) {
    const segments = timedSegments(await utf8(path.join(directory, name, "transcript.txt")));
    if (!segments.length || segments.some((segment, i) => i > 0 && segment.start_ms < segments[i - 1].start_ms)) {
      console.error(`Skipped ${name}: missing or non-monotonic transcript timestamps`);
      continue;
    }
    eligible.push({ name, segments });
  }
  const testEnd = Math.ceil(eligible.length * 0.20);
  const validationEnd = testEnd + Math.ceil(eligible.length * 0.20);
  const rows = [];
  for (const [index, { name, segments }] of eligible.entries()) {
    const split = index < testEnd ? "test" : index < validationEnd ? "validation" : "train";
    rows.push(...corpusWindows(name, split, segments));
  }
  return rows;
}

const { values } = parseArgs({ options: {
  snapshots: { type: "string" }, corpus: { type: "boolean" },
  exclude: { type: "string" }, output: { type: "string" },
} });
if (!values.output || Boolean(values.snapshots) === Boolean(values.corpus) || (values.corpus && !values.exclude)) {
  throw new Error("Use --output PATH with either --snapshots JSONL or --corpus --exclude BASELINE_JSONL");
}
const directory = path.join(root, "data/raw/intelligence", source, "data");
const rows = values.corpus ? await corpusCandidates(directory, values.exclude)
  : (await readLines(values.snapshots)).map(candidate);
const counts = Object.fromEntries(["train", "validation", "test"].map((split) => {
  const selected = rows.filter((row) => row.split === split);
  return [split, { windows: selected.length, groups: new Set(selected.map((row) => row.group_id)).size }];
}));
await writeFile(values.output, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
console.log(JSON.stringify({ mode: "unreviewed_candidates", counts }));
