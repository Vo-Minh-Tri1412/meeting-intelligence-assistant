import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  listConversations, listNotifications, markConversationRead, markNotificationsRead, openCommsSocket,
} from "../../service/commsApi";
import { acceptInvite, declineInvite, listInvites } from "../../service/projectsApi";
import { applyIncomingMessage, mergeNotifications, totalUnread } from "./commsModel.mjs";

// Notifications that change which projects I can see.
const PROJECT_EVENTS = new Set(["project_added", "admin_transferred", "invite_accepted", "member_left"]);

const CommsContext = createContext(null);

/** Live notifications + chat for the signed-in user (one socket for the whole workspace). */
export function CommsProvider({ me = "", onProjectsChanged, children }) {
  const [notifications, setNotifications] = useState([]);
  const [invites, setInvites] = useState([]);
  const projectsChangedRef = useRef(onProjectsChanged);
  projectsChangedRef.current = onProjectsChanged;
  const [conversations, setConversations] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeId, setActiveId] = useState("");
  const viewingRef = useRef("");
  const listenersRef = useRef(new Set());

  const reloadNotifications = useCallback(async () => {
    try {
      const data = await listNotifications();
      setNotifications(mergeNotifications([], data.notifications || []));
    } catch { /* offline: keep what we have */ }
  }, []);

  const reloadInvites = useCallback(async () => {
    try {
      setInvites(await listInvites());
    } catch { /* offline: keep what we have */ }
  }, []);

  const reloadConversations = useCallback(async () => {
    try {
      const data = await listConversations();
      setConversations(data.conversations || []);
    } catch { /* offline: keep what we have */ }
  }, []);

  useEffect(() => {
    if (!me) return undefined;
    reloadNotifications();
    reloadConversations();
    reloadInvites();
    const socket = openCommsSocket();
    socket.on("connect", () => { reloadNotifications(); reloadConversations(); reloadInvites(); });
    socket.on("notification:new", (item) => {
      setNotifications((list) => mergeNotifications(list, [item]));
      if (item?.type === "project_added") reloadInvites();
      if (PROJECT_EVENTS.has(item?.type) && item.type !== "project_added") {
        projectsChangedRef.current?.();
        reloadConversations();
      }
    });
    socket.on("chat:message", (payload) => {
      if (!payload?.message) return;
      setConversations((list) => applyIncomingMessage(list, payload, me, viewingRef.current));
      if (viewingRef.current === payload.message.conversationId) {
        markConversationRead(payload.message.conversationId).catch(() => {});
      }
      for (const listener of listenersRef.current) listener(payload.message);
    });
    return () => socket.close();
  }, [me, reloadNotifications, reloadConversations, reloadInvites]);

  /** Accept or decline a project invitation, then refresh projects and chat groups. */
  const answerInvite = useCallback(async (projectId, accept) => {
    await (accept ? acceptInvite(projectId) : declineInvite(projectId));
    setInvites((list) => list.filter((invite) => invite.id !== projectId));
    await projectsChangedRef.current?.();
    reloadConversations();
  }, [reloadConversations]);

  const markRead = useCallback(async (ids) => {
    const stamp = new Date().toISOString();
    setNotifications((list) => list.map((n) => (!ids || ids.includes(n.id) ? { ...n, readAt: n.readAt || stamp } : n)));
    await markNotificationsRead(ids).catch(() => {});
  }, []);

  /** A visible thread (drawer or page) reports itself so its messages are not counted unread. */
  const setViewing = useCallback((conversationId) => {
    viewingRef.current = conversationId || "";
    if (!conversationId) return;
    setConversations((list) => list.map((c) => (c.id === conversationId ? { ...c, unread: 0 } : c)));
    markConversationRead(conversationId).catch(() => {});
  }, []);

  const onMessage = useCallback((listener) => {
    listenersRef.current.add(listener);
    return () => listenersRef.current.delete(listener);
  }, []);

  const value = useMemo(() => ({
    me,
    notifications,
    unreadNotifications: notifications.filter((n) => !n.readAt).length,
    markRead,
    reloadNotifications,
    invites,
    pendingInviteIds: new Set(invites.map((invite) => invite.id)),
    answerInvite,
    reloadInvites,
    conversations,
    chatUnread: totalUnread(conversations),
    reloadConversations,
    setConversations,
    drawerOpen,
    activeId,
    setActiveId,
    openChat: (conversationId = "") => {
      if (conversationId) setActiveId(conversationId);
      setDrawerOpen(true);
    },
    closeChat: () => setDrawerOpen(false),
    setViewing,
    onMessage,
  }), [me, notifications, markRead, reloadNotifications, invites, answerInvite, reloadInvites, conversations, reloadConversations, drawerOpen,
    activeId, setViewing, onMessage]);

  return <CommsContext.Provider value={value}>{children}</CommsContext.Provider>;
}

export const useComms = () => useContext(CommsContext);
