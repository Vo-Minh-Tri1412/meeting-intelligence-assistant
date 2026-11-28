import { useEffect, useRef } from "react";
import { useT } from "../../../i18n/I18nProvider";
import { formatDateTime } from "../../../lib/format";
import { uiLocale } from "../../../i18n/locale.js";

function drawCanvas(canvas, width, height) {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  return ctx;
}

function plotLine(canvas, points) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ctx = drawCanvas(canvas, width, height);
  const style = getComputedStyle(canvas);
  const values = points.map(({ value }) => value);
  const min = Math.min(0, ...values);
  const max = Math.max(min + 1, ...values);
  const scale = (value) => 18 + (height - 37) * (1 - (value - min) / (max - min));
  for (let i = 0; i <= 4; i++) {
    const y = scale(min + (max - min) * i / 4);
    ctx.beginPath();
    ctx.moveTo(14, y);
    ctx.lineTo(width - 14, y);
    ctx.strokeStyle = style.getPropertyValue("--mt-border");
    ctx.stroke();
  }
  const coords = values.map((value, i) => [18 + i * (width - 36) / (values.length - 1), scale(value)]);
  const color = style.getPropertyValue("--mia-visual-line").trim();
  ctx.beginPath();
  for (const [i, [x, y]] of coords.entries()) i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
  for (const [i, [x, y]] of coords.entries()) {
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = "center";
    ctx.font = "11px system-ui";
    if (coords.length <= 5) ctx.fillText(values[i].toLocaleString(uiLocale()), x, y - 8);
  }
}

function Line({ points }) {
  const canvas = useRef(null);
  useEffect(() => {
    const element = canvas.current;
    const render = () => plotLine(element, points);
    const observer = new ResizeObserver(render);
    observer.observe(element);
    render();
    return () => observer.disconnect();
  }, [points]);
  return <canvas ref={canvas} className="meeting-visual-line" aria-hidden="true" />;
}

function Diagram({ nodes, edges }) {
  const drawing = useRef(null);
  useEffect(() => {
    const current = drawing.current;
    const canvas = current.querySelector("canvas");
    const render = () => {
      const region = current.getBoundingClientRect();
      if (!region.width || !region.height) return;
      const ctx = drawCanvas(canvas, region.width, region.height);
      const nodesById = new Map([...current.querySelectorAll("[data-node]")].map((node) => [node.dataset.node, node.getBoundingClientRect()]));
      const accent = getComputedStyle(current).getPropertyValue("--mia-visual-line").trim();
      ctx.strokeStyle = accent;
      ctx.fillStyle = accent;
      ctx.lineWidth = 1.5;
      for (const { from, to } of edges) {
        const source = nodesById.get(from), target = nodesById.get(to);
        if (!source || !target) continue;
        const down = target.top > source.top + 2;
        const up = target.top < source.top - 2;
        const right = target.left > source.left;
        const x1 = (down || up ? source.left + source.width / 2 : right ? source.right : source.left) - region.left;
        const x2 = (down || up ? target.left + target.width / 2 : right ? target.left : target.right) - region.left;
        const y1 = (down ? source.bottom : up ? source.top : source.top + source.height / 2) - region.top;
        const y2 = (down ? target.top : up ? target.bottom : target.top + target.height / 2) - region.top;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 8 * Math.cos(angle - .45), y2 - 8 * Math.sin(angle - .45));
        ctx.lineTo(x2 - 8 * Math.cos(angle + .45), y2 - 8 * Math.sin(angle + .45));
        ctx.fill();
      }
    };
    const observer = new ResizeObserver(render);
    observer.observe(current);
    render();
    return () => observer.disconnect();
  }, [edges, nodes]);
  const labels = new Map(nodes.map(({ id, label }) => [id, label]));
  return <div className="meeting-visual-graph" ref={drawing}>
    <canvas aria-hidden="true" />
    <ol>{nodes.map(({ id, label }) => <li key={id} data-node={id}>{label}</li>)}</ol>
    <ul className="sr-only">{edges.map(({ from, to }, index) =>
      <li key={index}>{labels.get(from)} → {labels.get(to)}</li>)}</ul>
  </div>;
}

export default function MeetingVisual({ visual }) {
  const t = useT();
  const { kind, title, points, nodes, edges, unit, source } = visual;
  const max = Math.max(1, ...(points || []).map(({ value }) => Math.abs(value || 0)));
  const hasNegative = points?.some(({ value }) => value < 0);
  const formatValue = (value) => value.toLocaleString(uiLocale());
  return <figure className="meeting-visual" data-kind={kind}>
    <figcaption>{title}</figcaption>
    {kind === "diagram" && <Diagram nodes={nodes} edges={edges} />}
    {kind === "timeline" && <ol className="meeting-visual-timeline">
      {points.map(({ id, label, date, category }) => <li key={category + id}>
        <time dateTime={date}>{formatDateTime(date)}</time><strong>{label}</strong><small>{t(category)}</small>
      </li>)}
    </ol>}
    {kind === "bar" && <ul className="meeting-visual-bars">
      {points.map(({ label, value }, index) => <li key={index}>
        <span>{t(label)}</span><strong>{formatValue(value)} {unit && t(unit)}</strong>
        <div className={hasNegative ? "meeting-bar-track is-diverging" : "meeting-bar-track"} aria-hidden="true">
          <i style={{ width: (Math.abs(value) / max * (hasNegative ? 50 : 100)) + "%",
            left: hasNegative ? (value < 0 ? (50 - Math.abs(value) / max * 50) + "%" : "50%") : "0%" }} />
        </div>
      </li>)}
    </ul>}
    {kind === "line" && <>
      <Line points={points} />
      <div className="meeting-visual-ends"><span>{points[0].label}</span><span>{points.at(-1).label}</span></div>
      <details><summary>{t("View chart data")}{unit ? " · " + t(unit) : ""}</summary>
        <table><tbody>{points.map(({ label, value }, index) =>
          <tr key={index}><th scope="row">{t(label)}</th><td>{formatValue(value)}</td></tr>)}</tbody></table>
      </details>
    </>}
    {source && <small className="meeting-visual-source">{t(source)}</small>}
  </figure>;
}
