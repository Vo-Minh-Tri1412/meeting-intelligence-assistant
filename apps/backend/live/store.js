// Persistence for live meeting proposals ("cards") and analysis runs.
// Collections are lazy getters, the same shape as config/mongoCollections.js.

const strip = (doc) => {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return rest;
};

const RUN_ORDER = { startedAt: -1, id: -1 };
const hasSummary = (run) => run.status === "ok" && typeof run.summary === "string" && Boolean(run.summary.trim());

export function createLiveStore({ proposalsCollection, runsCollection }) {
  return {
    async loadCards(meetingId) {
      const col = await proposalsCollection();
      const rows = await col.find({ meetingId }).sort({ createdAt: 1 }).limit(500).toArray();
      return rows.map(strip);
    },
    async loadCard(meetingId, id) {
      return strip(await (await proposalsCollection()).findOne({ meetingId, id }));
    },
    async saveCard(card) {
      const col = await proposalsCollection();
      await col.updateOne({ id: card.id, meetingId: card.meetingId }, { $set: card }, { upsert: true });
    },
    async replaceCard(card, expected) {
      const col = await proposalsCollection();
      const result = await col.updateOne({
        id: card.id, meetingId: card.meetingId, status: expected.status, version: expected.version,
      }, { $set: card });
      return result.matchedCount === 1;
    },
    async saveRun(run) {
      const col = await runsCollection();
      const { summary, ...metadata } = run;
      const keepSummary = hasSummary(run);
      await col.insertOne(keepSummary ? { ...metadata, summary } : metadata);
      if (!keepSummary) return;

      // Use the most recent saved run even if another worker finished out of order.
      const [latest] = await col.find({
        meetingId: run.meetingId, status: "ok", summary: { $gt: "" },
      }, { projection: { startedAt: 1, id: 1 } }).sort(RUN_ORDER).limit(1).toArray();
      if (!latest) return;
      await col.updateMany({
        meetingId: run.meetingId,
        summary: { $exists: true },
        $or: [
          { status: { $ne: "ok" } },
          { startedAt: { $lt: latest.startedAt } },
          { startedAt: latest.startedAt, id: { $lt: latest.id } },
        ],
      }, { $unset: { summary: "" } });
    },
    async listRuns(meetingId, limit = 20) {
      const col = await runsCollection();
      const rows = await col.find({ meetingId }).sort(RUN_ORDER).limit(limit).toArray();
      const latestSummary = rows.find(hasSummary);
      return rows.map((row) => {
        const { _id, summary, ...metadata } = row;
        return row === latestSummary ? { ...metadata, summary } : metadata;
      });
    },
  };
}
