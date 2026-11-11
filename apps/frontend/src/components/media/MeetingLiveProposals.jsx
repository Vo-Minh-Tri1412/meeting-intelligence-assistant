import { useCallback, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { ProposalCard } from "./ProposalReviewList";
import { decideLiveProposal, getMeetingLiveProposals, liveError } from "../../service/liveApi";

const EMPTY_SET = new Set();

/** Live proposals the host has not reviewed yet during the meeting. */
export default function MeetingLiveProposals({
  meetingId, existingTasks, existingEvents, projects, defaultProjectId, onStateChanged,
}) {
  const [data, setData] = useState({ isHost: false, cards: [] });
  const [error, setError] = useState("");

  const load = useCallback(() => {
    getMeetingLiveProposals(meetingId)
      .then((res) => { setData(res); setError(""); })
      .catch((err) => setError(err?.response?.status === 404 ? "" : liveError(err)));
  }, [meetingId]);

  useEffect(() => { load(); }, [load]);

  const decide = async (cardId, status) => {
    try {
      const card = await decideLiveProposal(meetingId, cardId, status);
      setData((current) => ({ ...current, cards: current.cards.map((c) => (c.id === card.id ? card : c)) }));
      if (status === "applied") onStateChanged?.();
    } catch (err) {
      setError(liveError(err));
    }
  };

  const pending = data.cards.filter((c) => c.status === "pending");
  const decided = data.cards.length - pending.length;
  if (!pending.length && !error) return null;

  return (
    <section className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-indigo-900">
          <Sparkles size={16} /> Đề xuất trong cuộc họp chưa duyệt ({pending.length})
        </h3>
        {decided > 0 && <span className="text-xs text-slate-500">{decided} đề xuất đã xử lý trong lúc họp</span>}
      </header>
      {!data.isHost && <p className="text-xs text-slate-600">Chỉ host của cuộc họp mới duyệt được các đề xuất này.</p>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {pending.map((card) => (
        <ProposalCard
          key={`${card.id}:${card.version}`}
          proposal={card.proposal}
          existingTasks={existingTasks}
          existingEvents={existingEvents}
          projects={projects}
          defaultProjectId={defaultProjectId}
          canApprove={data.isHost}
          appliedIds={EMPTY_SET}
          sourceMeetingId={meetingId}
          onApplied={() => decide(card.id, "applied")}
          onDismiss={() => decide(card.id, "dismissed")}
        />
      ))}
    </section>
  );
}
