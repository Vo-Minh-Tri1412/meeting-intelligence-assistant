// Persistence for live meeting proposals ("cards") and analysis runs.
// Collections are lazy getters, the same shape as config/mongoCollections.js.

const strip = (doc) => {
  if (!doc) return doc;
  const { _id, ...rest } = doc;
  return rest;
};

export function createLiveStore({ proposalsCollection, runsCollection }) {
  return {
    async loadCards(meetingId) {
      const col = await proposalsCollection();
      const rows = await col.find({ meetingId }).sort({ createdAt: 1 }).limit(500).toArray();
      return rows.map(strip);
    },
    async saveCard(card) {
      const col = await proposalsCollection();
      await col.replaceOne({ id: card.id }, card, { upsert: true });
    },
    async saveRun(run) {
      const col = await runsCollection();
      await col.insertOne({ ...run });
    },
    async listRuns(meetingId, limit = 20) {
      const col = await runsCollection();
      const rows = await col.find({ meetingId }).sort({ startedAt: -1 }).limit(limit).toArray();
      return rows.map(strip);
    },
  };
}
