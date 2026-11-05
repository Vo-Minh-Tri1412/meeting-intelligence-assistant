// Hàm gọi API giả — trả về dữ liệu mock sau một độ trễ ngắn.
// TODO: nối API thật

import { meetingsMock, uploadsMock } from "./historyMock";
import { calendarEventsMock } from "./eventsMock";
import { getMediaDetail } from "./mediaMock";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function fetchHistory() {
  await delay(350);
  return { meetings: meetingsMock, uploads: uploadsMock };
}

export async function fetchCalendarEvents() {
  await delay(300);
  return calendarEventsMock;
}

/** Trả về null khi không tìm thấy media. */
export async function fetchMedia(id) {
  await delay(350);
  const media = uploadsMock.find((m) => m.id === id);
  if (!media) return null;
  return { ...media, ...getMediaDetail(id) };
}
