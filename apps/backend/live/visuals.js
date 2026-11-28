const COUNT_LIMIT = 10;

function localDay(value, timezone) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(time);
  const part = (name) => parts.find(({ type }) => type === name)?.value;
  return [part("year"), part("month"), part("day")].join("-");
}

export function workspaceVisuals(workspace, now) {
  const tasks = (workspace?.tasks || []).filter(({ status }) => status !== "cancelled");
  const events = (workspace?.events || []).filter(({ status }) => status !== "cancelled");
  const timezone = process.env.MEETING_TIMEZONE || "Asia/Ho_Chi_Minh";
  const visuals = {};
  if (tasks.length) {
    const counts = { open: 0, done: 0 };
    for (const task of tasks) counts[task.status === "done" || task.status === "completed" ? "done" : "open"]++;
    visuals.task_status = {
      kind: "bar", unit: "Tasks", source: "Project tasks", points: [
        { label: "Open tasks", value: counts.open }, { label: "Completed tasks", value: counts.done },
      ],
    };
  }
  const dates = new Map();
  for (const task of tasks) {
    const day = localDay(task.deadline, timezone);
    if (day) dates.set(day, (dates.get(day) || 0) + 1);
  }
  if (dates.size) {
    const counts = [...dates].sort(([a], [b]) => a.localeCompare(b)).slice(0, COUNT_LIMIT);
    let cumulative = 0;
    visuals.due_dates = {
      kind: counts.length === 1 ? "bar" : "line", unit: "Tasks", source: "Project task deadlines",
      points: counts.map(([label, value]) => ({ label, value: cumulative += value })),
    };
  }
  const milestones = [
    ...tasks.map(({ id, title, deadline }) => ({ id, label: title, date: deadline, category: "Task" })),
    ...events.map(({ id, title, start }) => ({ id, label: title, date: start, category: "Event" })),
  ].filter(({ date, label }) => label && Date.parse(date) >= now)
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date)).slice(0, COUNT_LIMIT);
  if (milestones.length) {
    visuals.milestones = { kind: "timeline", source: "Project calendar", points: milestones };
  }
  return visuals;
}

const folded = (value) => String(value ?? "").normalize("NFC").toLocaleLowerCase("vi").replace(/\s+/gu, " ").trim();

function documentPoints(points, evidence, unit) {
  if (!Array.isArray(points) || !points.length || points.length > COUNT_LIMIT || !unit?.trim()) return null;
  const excerpts = new Map(evidence.map(({ chunkId, text }) => [chunkId, folded(text)]));
  // A point's number must occur as an exact whole token. Comparing numeric tokens also handles
  // Vietnamese decimal commas without interpreting an identifier or fragment as a measurement.
  return points.every(({ label, value, source_id }) => {
    const excerpt = excerpts.get(source_id);
    if (!excerpt || !label?.trim() || !Number.isFinite(value)) return false;
    return excerpt.split(/[;!?]|\.\s+/u).some((sentence) => sentence.includes(folded(label))
      && sentence.includes(folded(unit))
      && [...sentence.matchAll(/(?:^|[^\p{L}\p{N}.,])(-?\d+(?:[.,]\d+)?)(?![\p{L}\p{N}]|[.,]\d)/gu)]
        .some(([, token]) => Number(token.replace(",", ".")) === value));
  }) ? points.map(({ label, value, source_id }) => ({ label, value, sourceId: source_id })) : null;
}

export function resolveVisual(output, datasets, evidence, question) {
  const chart = output.chart;
  if (chart) {
    if (Object.hasOwn(datasets, chart.dataset) && datasets[chart.dataset].kind === chart.kind) {
      return { ...datasets[chart.dataset], title: chart.title };
    }
    if (chart.dataset === "document" && ["bar", "line"].includes(chart.kind)) {
      const points = documentPoints(chart.points, evidence, chart.unit);
      if (points && (chart.kind !== "line" || points.length >= 2)) {
        return { kind: chart.kind, title: chart.title, unit: chart.unit, points, source: "Document sources" };
      }
    }
    if (chart.dataset === "example" && /ví dụ|minh họa|dữ liệu (mẫu|giả)|example|sample data/iu.test(question)
      && chart.unit?.trim() && ["bar", "line"].includes(chart.kind) && chart.points?.length >= (chart.kind === "line" ? 2 : 1)
      && chart.points.length <= COUNT_LIMIT && chart.points.every(({ label, value }) => label && Number.isFinite(value))) {
      return { kind: chart.kind, title: chart.title, unit: chart.unit, source: "Illustrative data",
        points: chart.points.map(({ label, value }) => ({ label, value })) };
    }
  }
  const diagram = output.diagram;
  if (!diagram) return null;
  if (diagram.nodes?.length && diagram.edges?.length) {
    const ids = new Set(diagram.nodes.map(({ id }) => id));
    const edges = diagram.edges.filter(({ from, to }) => from !== to && ids.has(from) && ids.has(to));
    if (ids.size === diagram.nodes.length && edges.length) {
      return { kind: "diagram", title: diagram.title, nodes: diagram.nodes, edges };
    }
  }
  if (diagram.steps?.length >= 2) {
    return { kind: "diagram", title: diagram.title,
      nodes: diagram.steps.map((label, index) => ({ id: String(index), label })),
      edges: diagram.steps.slice(1).map((_, index) => ({ from: String(index), to: String(index + 1) })),
    };
  }
  return null;
}
