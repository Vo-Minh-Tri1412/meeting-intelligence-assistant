import { useState } from "react";

export default function App() {
  const [status, setStatus] = useState("Not checked");
  async function checkEnvironment() {
    setStatus("Checking…");
    try {
      const response = await fetch("/api/health");
      if (!response.ok) throw new Error("API unavailable");
      const result = await response.json();
      setStatus(result.status === "foundation_ready" ? "API connected" : "Unexpected API response");
    } catch {
      setStatus("Start the API on port 8000, then try again.");
    }
  }
  return (
    <main>
      <p className="eyebrow">Development environment</p>
      <h1>Meeting Intelligence Assistant</h1>
      <p>This shell verifies the environment. Meeting features are not implemented yet.</p>
      <button type="button" onClick={checkEnvironment}>Check API connection</button>
      <p role="status">{status}</p>
      <section>
        <h2>Team boundaries</h2>
        <ul>
          <li>Team 1: live audio → transcript</li>
          <li>Team 2: ML routing → two LLM effort profiles → proposals</li>
          <li>Team 3: workspace, schedules, tasks and interface</li>
        </ul>
      </section>
    </main>
  );
}
