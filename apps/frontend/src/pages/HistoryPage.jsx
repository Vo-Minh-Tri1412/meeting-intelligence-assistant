import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowDownUp, FileVideo, MessagesSquare, RefreshCw, SearchX, Upload, Video } from "lucide-react";
import HistoryTabs from "../components/history/HistoryTabs";
import MeetingHistoryCard from "../components/history/MeetingHistoryCard";
import UploadHistoryCard from "../components/history/UploadHistoryCard";
import SearchBar from "../components/common/SearchBar";
import EmptyState from "../components/common/EmptyState";
import { fetchHistory } from "../mock/mockApi";
import { listMedia, retryMedia, mediaError } from "../service/mediaApi";
import { GROUP_LABELS, matchesQuery, relativeGroup } from "../lib/format";

const PAGE_SIZE = 10;
const TABS = { online: "online", uploads: "uploads" };

/** Chia danh sách đã sắp xếp thành các nhóm Hôm nay / Tuần này / Trước đó (giữ thứ tự). */
function groupByTime(items, getDate) {
  const groups = [];
  items.forEach((item) => {
    const key = relativeGroup(getDate(item));
    const last = groups[groups.length - 1];
    if (last?.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  });
  return groups;
}

function ListSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="skeleton h-[68px] rounded-2xl" />
      ))}
    </div>
  );
}

/** Trang Menu · Lịch sử họp (/history?tab=online|uploads). */
export default function HistoryPage() {
  const navigate = useNavigate();
  const { openNewMeeting, openUpload } = useOutletContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === TABS.uploads ? TABS.uploads : TABS.online;

  const [query, setQuery] = useState("");
  const [newestFirst, setNewestFirst] = useState(true);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [data, setData] = useState({ loading: true, error: null, meetings: [], uploads: [] });

  const load = useCallback(async (background = false) => {
    if (!background) setData((d) => ({ ...d, loading: true, error: null }));
    try {
      const { meetings } = await fetchHistory();
      const uploads = tab === TABS.uploads ? await listMedia() : [];
      setData({ loading: false, error: null, meetings, uploads });
    } catch (error) {
      setData({ loading: false, error: mediaError(error), meetings: [], uploads: [] });
    }
  }, [tab]);

  useEffect(() => {
    load();
  }, [load]);

  const hasActiveUploads = data.uploads.some((media) => ['queued', 'preparing', 'transcribing', 'analyzing'].includes(media.status));
  useEffect(() => {
    if (tab !== TABS.uploads || !hasActiveUploads) return;
    const timer = setInterval(() => load(true), 3000);
    return () => clearInterval(timer);
  }, [tab, hasActiveUploads, load]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [tab, query, newestFirst]);

  const changeTab = (id) => setSearchParams(id === TABS.online ? {} : { tab: id }, { replace: true });

  // Tab online: tìm theo tên cuộc họp hoặc tên event bên trong
  const meetingResults = useMemo(() => {
    return data.meetings
      .map((m) => {
        const titleMatch = matchesQuery(m.title, query);
        const eventMatch = query.trim() && m.events.some((ev) => matchesQuery(ev.title, query));
        return titleMatch || eventMatch ? { meeting: m, eventMatch: Boolean(eventMatch) && !titleMatch } : null;
      })
      .filter(Boolean)
      .sort((a, b) => {
        const diff = new Date(b.meeting.startedAt) - new Date(a.meeting.startedAt);
        return newestFirst ? diff : -diff;
      });
  }, [data.meetings, query, newestFirst]);

  const uploadResults = useMemo(() => {
    return data.uploads
      .filter((m) => matchesQuery(m.title, query))
      .sort((a, b) => {
        const diff = new Date(b.uploadedAt) - new Date(a.uploadedAt);
        return newestFirst ? diff : -diff;
      });
  }, [data.uploads, query, newestFirst]);

  const results = tab === TABS.online ? meetingResults : uploadResults;
  const visible = results.slice(0, visibleCount);
  const groups =
    tab === TABS.online
      ? groupByTime(visible, (r) => r.meeting.startedAt)
      : groupByTime(visible, (m) => m.uploadedAt);

  // TODO: nối API thật — gửi lại yêu cầu xử lý file lỗi
  const retryUpload = async (media) => {
    try { await retryMedia(media.id); await load(true); }
    catch (error) { setData((data) => ({ ...data, error: mediaError(error) })); }
  };

  const renderEmpty = () => {
    if (query.trim()) {
      return (
        <EmptyState
          icon={SearchX}
          title="Không tìm thấy kết quả"
          description={`Không có mục nào khớp với “${query.trim()}”.`}
          action={
            <button type="button" onClick={() => setQuery("")} className="btn btn-ghost btn-sm rounded-full text-primary">
              Xoá tìm kiếm
            </button>
          }
        />
      );
    }
    return tab === TABS.online ? (
      <EmptyState
        icon={MessagesSquare}
        title="Chưa có cuộc họp nào"
        description="Các cuộc họp online đã diễn ra sẽ xuất hiện ở đây."
        action={
          <button type="button" onClick={openNewMeeting} className="btn btn-primary btn-sm rounded-full hover:bg-primary-400">
            <Video size={16} aria-hidden /> Tạo cuộc họp mới
          </button>
        }
      />
    ) : (
      <EmptyState
        icon={FileVideo}
        title="Chưa có video/audio nào"
        description="Tải lên bản ghi để AI chuyển thành văn bản và đề xuất task/event."
        action={
          <button type="button" onClick={openUpload} className="btn btn-primary btn-sm rounded-full hover:bg-primary-400">
            <Upload size={16} aria-hidden /> Upload
          </button>
        }
      />
    );
  };

  return (
    <div className="mx-auto max-w-4xl p-4 lg:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold text-base-content">Lịch sử họp</h1>
        <SearchBar
          value={query}
          onChange={setQuery}
          placeholder={tab === TABS.online ? "Tìm cuộc họp hoặc event…" : "Tìm video/audio…"}
          className="w-full sm:w-72"
        />
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <HistoryTabs
          activeTab={tab}
          onChange={changeTab}
          tabs={[
            { id: TABS.online, label: "Cuộc họp online", count: data.loading ? null : data.meetings.length },
            { id: TABS.uploads, label: "Video/Audio đã tải lên", count: data.loading ? null : data.uploads.length },
          ]}
        />
        <button
          type="button"
          onClick={() => setNewestFirst((v) => !v)}
          className="btn btn-ghost btn-sm rounded-full text-base-content/70"
          aria-label={`Sắp xếp: ${newestFirst ? "mới nhất trước" : "cũ nhất trước"}. Bấm để đổi`}
        >
          <ArrowDownUp size={16} aria-hidden />
          {newestFirst ? "Mới nhất" : "Cũ nhất"}
        </button>
      </div>

      <div id="history-panel" role="tabpanel" aria-labelledby={`history-tab-${tab}`}>
        {data.loading ? (
          <ListSkeleton />
        ) : data.error ? (
          <EmptyState
            tone="error"
            icon={AlertTriangle}
            title="Đã có lỗi xảy ra"
            description={data.error}
            action={
              <button type="button" onClick={load} className="btn btn-primary btn-sm rounded-full">
                <RefreshCw size={14} aria-hidden /> Thử lại
              </button>
            }
          />
        ) : results.length === 0 ? (
          renderEmpty()
        ) : (
          <>
            {groups.map((group) => (
              <section key={group.key} className="mb-5" aria-label={GROUP_LABELS[group.key]}>
                <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-base-content/60">{GROUP_LABELS[group.key]}</h2>
                <div className="space-y-3">
                  {tab === TABS.online
                    ? group.items.map(({ meeting, eventMatch }) => (
                        <MeetingHistoryCard key={meeting.id} meeting={meeting} defaultOpen={eventMatch} />
                      ))
                    : group.items.map((media) => (
                        <UploadHistoryCard
                          key={media.id}
                          media={media}
                          onOpen={(m) => navigate(`/media/${m.id}`)}
                          onRetry={retryUpload}
                        />
                      ))}
                </div>
              </section>
            ))}

            {results.length > visibleCount && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                  className="btn btn-outline btn-primary btn-sm rounded-full"
                >
                  Tải thêm ({results.length - visibleCount} mục)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
