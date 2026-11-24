export function createInsightsStore(collection) {
  return {
    async load(meetingId) {
      return (await collection()).findOne({ _id: meetingId });
    },
    async save(meetingId, field, value) {
      const col = await collection();
      const filter = { _id: meetingId };
      const update = { $set: { meetingId, [field]: value } };
      return col.updateOne(filter, update, { upsert: true }).catch((error) => {
        if (error.code !== 11000) throw error;
        return col.updateOne(filter, update);
      });
    },
  };
}
