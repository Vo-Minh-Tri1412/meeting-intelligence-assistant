import { dbConnection } from './mongoConnection.js';
import { getClient } from './mongoConnection.js';

const getCollectionFn = (collection) => {
  let _col = undefined;
 
  return async () => {
    if (!_col) {
      const db = await dbConnection(); //This is for offline database
      // const db = await getClient() //This is for online database.
      _col = await db.collection(collection);
    }
    return _col;
  };
};

export const users = getCollectionFn('users');
export const meets = getCollectionFn('meetings');
export const media = getCollectionFn('media');
export const tasks = getCollectionFn('tasks');
export const events = getCollectionFn('events');
export const transcriptRuns = getCollectionFn('transcript_runs');
export const projects = getCollectionFn('projects');
export const liveProposals = getCollectionFn('live_proposals');
export const liveRuns = getCollectionFn('live_runs');
export const liveInsights = getCollectionFn('live_meeting_insights');
export const accountTokens = getCollectionFn('account_tokens');
export const notifications = getCollectionFn('notifications');
export const chatMessages = getCollectionFn('chat_messages');
export const chatReads = getCollectionFn('chat_reads');
