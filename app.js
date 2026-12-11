const seedSpaces = [
  { id: "guild", name: "The Guild", short: "G", color: "linear-gradient(145deg,#cbb6ff,#8a6dea)", channels: ["general", "looking-for-group", "clips-and-memes", "loadouts"], topic: "The lobby for all things gaming ✨" },
  { id: "valorant", name: "VALORANT", short: "V", color: "linear-gradient(145deg,#ff9b9d,#de626b)", channels: ["general", "ranked-queue", "strats"], topic: "One more game? You know it." },
  { id: "cozy", name: "Cozy Corner", short: "C", color: "linear-gradient(145deg,#ffd69d,#ec9c74)", channels: ["general", "farm-plans"], topic: "A little corner to unwind 🌿" },
  { id: "indies", name: "Indie Arcade", short: "I", color: "linear-gradient(145deg,#8fe3d0,#42aa9d)", channels: ["general", "what-to-play"], topic: "Good games, made with heart." }
];

const storeKey = "lootroom-state-v1";
const reactionEmojis = ["👍", "❤️", "😂", "🎮"];
const spacePalettes = [
  "linear-gradient(145deg,#cbb6ff,#8a6dea)",
  "linear-gradient(145deg,#ff9b9d,#de626b)",
  "linear-gradient(145deg,#ffd69d,#ec9c74)",
  "linear-gradient(145deg,#8fe3d0,#42aa9d)"
];
const $ = (selector) => document.querySelector(selector);
const serverList = $("#server-list");
const channelList = $("#channel-list");
const feed = $("#chat-feed");
const state = loadState();
const startupRoute = new URLSearchParams(window.location.search);
const startupSpace = state.spaces.find((space) => space.id === startupRoute.get("space"));
if (startupSpace) {
  state.activeSpace = startupSpace.id;
  const requestedChannel = startupRoute.get("channel");
  state.activeChannel = startupSpace.channels.includes(requestedChannel) ? requestedChannel : startupSpace.channels[0];
}
let pendingCallEventId = startupRoute.get("call");
if (startupRoute.has("space") || startupRoute.has("channel") || startupRoute.has("call")) {
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.hash}`);
}
let supabaseClient = null;
let currentUserId = null;
let currentUser = null;
let authMode = "login";
let activeView = "chat";
let toastTimer;
let modalAction = "space";
let liveMessages = [];
let messageSubscription = null;
let membershipSubscription = null;
let messageLoadVersion = 0;
let presenceChannel = null;
let presenceVersion = 0;
let members = [];
let voiceMembers = new Map();
let activeVoiceChannel = null;
let jitsiApi = null;
let jitsiApiLoad = null;
let voiceJoinInProgress = false;
let pushSubscription = null;
let pendingIncomingCall = null;
let pendingAttachment = null;
let voiceRooms = [];
let spaceEvents = [];
let exploreSpaces = [];
let invitedSpaceId = null;

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey) || "{}");
    const spaces = Array.isArray(saved.spaces) && saved.spaces.length ? saved.spaces : seedSpaces;
    const activeSpace = spaces.some((space) => space.id === saved.activeSpace) ? saved.activeSpace : spaces[0].id;
    const space = spaces.find((item) => item.id === activeSpace);
    const activeChannel = space.channels.includes(saved.activeChannel) ? saved.activeChannel : space.channels[0];
    return { spaces, activeSpace, activeChannel };
  } catch {
    return { spaces: seedSpaces, activeSpace: seedSpaces[0].id, activeChannel: "general" };
  }
}

function saveState() {
  try {
    localStorage.setItem(storeKey, JSON.stringify(state));
  } catch {
    showToast("Your browser couldn’t save this change. Check your storage settings.");
  }
}

function currentSpace() {
  return state.spaces.find((space) => space.id === state.activeSpace);
}

async function loadUserSpaces() {
  const { data, error } = await getSupabaseClient()
    .from("spaces")
    .select("id, name, description, is_private, owner_id, space_members!inner(user_id)")
    .eq("space_members.user_id", currentUserId)
    .order("name");
  if (error) throw error;
  const localSpaces = new Map(state.spaces.map((space) => [space.id, space]));
  state.spaces = data.map((space, index) => {
    const savedSpace = localSpaces.get(space.id);
    const seededSpace = seedSpaces.find((item) => item.id === space.id);
    return {
      id: space.id,
      name: space.name,
      short: Array.from(space.name)[0].toUpperCase(),
      color: seededSpace?.color || spacePalettes[index % spacePalettes.length],
      channels: savedSpace?.channels?.length ? savedSpace.channels : seededSpace?.channels || ["general"],
      topic: space.description || seededSpace?.topic || "A new space for your crew.",
      isPrivate: space.is_private,
      ownerId: space.owner_id
    };
  });
  if (!state.spaces.length) throw new Error("You haven’t joined any spaces yet. Use Explore to find one.");
  if (!state.spaces.some((space) => space.id === state.activeSpace)) {
    state.activeSpace = state.spaces[0].id;
    state.activeChannel = state.spaces[0].channels[0];
  } else if (!currentSpace().channels.includes(state.activeChannel)) {
    state.activeChannel = currentSpace().channels[0];
  }
  saveState();
}

function getSupabaseClient() {
  const config = window.LOOTROOM_CONFIG;
  if (!config?.supabaseUrl || !config?.supabaseAnonKey) {
    throw new Error("Connect Supabase first: add the project URL and publishable key to config.js.");
  }
  if (!window.supabase?.createClient) {
    throw new Error("Supabase didn’t load. Check your internet connection and reload.");
  }
  if (!supabaseClient) {
    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false }
    });
  }
  return supabaseClient;
}

function usernameEmail(username) {
  return `${username.toLowerCase()}@accounts.lootroom.invalid`;
}

function appScopeUrl() {
  return new URL("./", document.baseURI);
}

function decodeVapidKey(value) {
  const padding = "=".repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

function updateNotificationButton(enabled) {
  const button = $("#notification-button");
  button.classList.toggle("selected", enabled);
  button.title = enabled ? "Disable push notifications" : "Enable push notifications";
  button.setAttribute("aria-label", button.title);
}

async function savePushSubscription(subscription) {
  const { error } = await getSupabaseClient()
    .from("push_subscriptions")
    .upsert({
      user_id: currentUserId,
      endpoint: subscription.endpoint,
      space_id: state.activeSpace,
      subscription: subscription.toJSON(),
      updated_at: new Date().toISOString()
    }, { onConflict: "user_id,endpoint" });
  if (error) throw error;
  pushSubscription = subscription;
  updateNotificationButton(true);
}

async function restorePushSubscription() {
  if (!("Notification" in window) || Notification.permission !== "granted" || !("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration(appScopeUrl().href);
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) await savePushSubscription(subscription);
}

async function enablePushNotifications() {
  if (!window.isSecureContext || !("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("Push notifications need HTTPS and a browser that supports web push.");
  }
  const permission = Notification.permission === "granted"
    ? "granted"
    : await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Allow notifications in your browser or device settings, then try again.");
  const vapidPublicKey = window.LOOTROOM_CONFIG?.vapidPublicKey;
  if (!vapidPublicKey) throw new Error("Add the VAPID public key to config.js before enabling notifications.");

  const scope = appScopeUrl();
  const registration = await navigator.serviceWorker.register(new URL("sw.js", scope), { scope: scope.pathname });
  await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeVapidKey(vapidPublicKey)
    });
  }
  await savePushSubscription(subscription);
  showToast("Push notifications enabled for this space.");
}

async function disablePushNotifications(announce = true) {
  const scope = appScopeUrl();
  const registration = await navigator.serviceWorker.getRegistration(scope.href);
  const subscription = pushSubscription || await registration?.pushManager.getSubscription();
  if (subscription) {
    const { error } = await getSupabaseClient()
      .from("push_subscriptions")
      .delete()
      .eq("user_id", currentUserId)
      .eq("endpoint", subscription.endpoint);
    if (error) throw error;
    await subscription.unsubscribe();
  }
  pushSubscription = null;
  updateNotificationButton(false);
  if (announce) showToast("Push notifications disabled.");
}

async function syncPushSpace() {
  if (pushSubscription) await savePushSubscription(pushSubscription);
}

async function dispatchPush(body) {
  if (!window.LOOTROOM_CONFIG?.vapidPublicKey) return;
  const { error } = await getSupabaseClient().functions.invoke("send-push", { body });
  if (error) throw error;
}

function setAuthError(message) {
  const error = $("#auth-error");
  error.textContent = message;
  error.hidden = !message;
}

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("#auth-title").textContent = signup ? "Create your account" : "Welcome back";
  $("#auth-description").textContent = signup
    ? "Choose a gamer tag and password to get your crew together."
    : "Sign in with your username and password to jump back in.";
  $("#password-hint").textContent = signup ? "Use at least 8 characters" : "At least 8 characters";
  $("#auth-password").autocomplete = signup ? "new-password" : "current-password";
  $("#confirm-password-field").hidden = !signup;
  $("#auth-confirm-password").required = signup;
  $("#auth-submit").textContent = signup ? "Create account →" : "Log in →";
  $("#auth-switch-prompt").textContent = signup ? "Already have an account?" : "New around here?";
  $("#auth-switch").textContent = signup ? "Log in" : "Create an account";
  setAuthError("");
}

async function showApp(user, username) {
  currentUserId = user.id;
  currentUser = username;
  $("#profile-name").textContent = username;
  $("#rail-avatar-initial").textContent = Array.from(username)[0].toUpperCase();
  $("#card-avatar-initial").textContent = Array.from(username)[0].toUpperCase();
  $("#auth-screen").hidden = true;
  $("#app-shell").hidden = false;
  members = [{ name: username, initial: Array.from(username)[0].toUpperCase(), color: "linear-gradient(140deg,#e1ccff,#a68aff)", status: "online", activity: "Here now" }];
  try {
    await loadUserSpaces();
  } catch (error) {
    showToast(error.message || "Could not load your shared spaces. Run the latest Supabase schema.");
  }
  render();
  subscribeToSpaceInvites().catch((error) => showToast(error.message || "Could not listen for space invites."));
  loadVoiceRooms().catch((error) => showToast(error.message || "Could not load voice rooms."));
  trackSpacePresence().catch((error) => showToast(error.message || "Could not load online members."));
  try {
    await loadChannelMessages();
  } catch (error) {
    showToast(error.message || "Could not load this channel.");
  }
  restorePushSubscription().catch((error) => showToast(error.message || "Could not restore push notifications."));
  if (pendingCallEventId) {
    const callEventId = pendingCallEventId;
    pendingCallEventId = null;
    openIncomingCall(callEventId).catch((error) => showToast(error.message || "Could not open this call."));
  }
}

async function restoreSession() {
  try {
    const client = getSupabaseClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (!data.session) return;
    const username = data.session.user.user_metadata?.username;
    if (typeof username !== "string" || !username) {
      throw new Error("Your account is missing its Lootroom username. Sign out and sign in again.");
    }
    await showApp(data.session.user, username);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Connect Supabase first:")) {
      $("#auth-setup-hint").textContent = "Add your Supabase project URL and publishable key to config.js to enable accounts, shared chat, and voice.";
      $("#auth-setup-hint").hidden = false;
    } else {
      setAuthError(error instanceof Error ? error.message : "Could not restore your session.");
    }
  }
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function safeText(value) {
  return escapeHTML(value).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

function formatLiveMessage(row) {
  return {
    id: row.id,
    userId: row.user_id,
    author: row.author_username,
    text: row.content,
    attachmentPath: row.attachment_path,
    attachmentUrl: null,
    createdAt: row.created_at,
    time: new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).format(new Date(row.created_at)),
    isOwn: row.user_id === currentUserId,
    reactionEntries: []
  };
}

async function hydrateAttachment(message) {
  if (!message.attachmentPath) return;
  const { data, error } = await getSupabaseClient()
    .storage.from("chat-attachments")
    .createSignedUrl(message.attachmentPath, 3600);
  if (error) throw error;
  message.attachmentUrl = data.signedUrl;
}

function appendLiveMessage(row) {
  if (row.space_id !== state.activeSpace || row.channel_name !== state.activeChannel) return;
  if (liveMessages.some((message) => message.id === row.id)) return;
  const message = formatLiveMessage(row);
  liveMessages.push(message);
  liveMessages.sort((first, second) => first.createdAt.localeCompare(second.createdAt));
  if (liveMessages.length > 100) liveMessages.shift();
  renderMessages();
  hydrateAttachment(message)
    .then(() => renderMessages())
    .catch((error) => showToast(error.message || "Could not load a message attachment."));
}

function applyReactionRow(row, added) {
  const message = liveMessages.find((item) => item.id === row.message_id);
  if (!message) return;
  const existingIndex = message.reactionEntries.findIndex((entry) =>
    entry.user_id === row.user_id && entry.emoji === row.emoji
  );
  if (added && existingIndex === -1) message.reactionEntries.push(row);
  if (!added && existingIndex !== -1) message.reactionEntries.splice(existingIndex, 1);
  renderMessages();
}

async function trackSpacePresence() {
  const requestId = ++presenceVersion;
  const client = getSupabaseClient();
  if (presenceChannel) {
    await client.removeChannel(presenceChannel);
    presenceChannel = null;
  }
  if (requestId !== presenceVersion) return;

  const channel = client.channel(`presence:${state.activeSpace}`, {
    config: { presence: { key: currentUserId } }
  });
  presenceChannel = channel;
  channel
    .on("presence", { event: "sync" }, () => {
      if (requestId !== presenceVersion) return;
      const users = new Map();
      for (const entries of Object.values(channel.presenceState())) {
        for (const entry of entries) {
          if (entry.user_id && entry.username) users.set(entry.user_id, entry.username);
        }
      }
      members = Array.from(users, ([userId, username], index) => ({
        userId,
        name: username,
        initial: Array.from(username)[0].toUpperCase(),
        color: ["linear-gradient(140deg,#e1ccff,#a68aff)", "linear-gradient(140deg,#b8c6ff,#778de5)", "linear-gradient(140deg,#b5e9bb,#6ab985)", "linear-gradient(140deg,#ffb6d5,#e078a4)"][index % 4],
        status: "online",
        activity: "Here now"
      }));
      renderMembers();
    })
    .subscribe(async (status) => {
      if (requestId !== presenceVersion) return;
      if (status === "SUBSCRIBED") {
        try {
          const result = await channel.track({ user_id: currentUserId, username: currentUser });
          if (result !== "ok") showToast("Could not publish online status.");
        } catch (error) {
          showToast(error.message || "Could not publish online status.");
        }
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        showToast("Online status disconnected. Check the Supabase Realtime setup.");
      }
    });
}

async function subscribeToSpaceInvites() {
  const client = getSupabaseClient();
  if (membershipSubscription) await client.removeChannel(membershipSubscription);
  membershipSubscription = client
    .channel(`space-invites:${currentUserId}`)
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "space_members",
      filter: `user_id=eq.${currentUserId}`
    }, async ({ new: membership }) => {
      if (membership.user_id !== currentUserId) return;
      try {
        await loadUserSpaces();
        render();
        if (membership.invited_by) {
          const invitedSpace = state.spaces.find((space) => space.id === membership.space_id);
          showToast(`You were added to ${invitedSpace?.name || "a private space"}.`);
        }
      } catch (error) {
        showToast(error.message || "Could not refresh your spaces.");
      }
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        showToast("Space invites disconnected. Reload to check for new invites.");
      }
    });
}

async function loadChannelMessages() {
  const requestId = ++messageLoadVersion;
  const client = getSupabaseClient();
  const spaceId = state.activeSpace;
  const channelName = state.activeChannel;
  liveMessages = [];
  renderMessages();
  if (messageSubscription) {
    await client.removeChannel(messageSubscription);
    messageSubscription = null;
  }
  if (membershipSubscription) {
    await client.removeChannel(membershipSubscription);
    membershipSubscription = null;
  }

  messageSubscription = client
    .channel(`lootroom:${spaceId}:${channelName}`)
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "call_events",
      filter: `space_id=eq.${spaceId}`
    }, ({ new: callEvent }) => {
      if (requestId === messageLoadVersion) showIncomingCall(callEvent);
    })
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "space_events",
      filter: `space_id=eq.${spaceId}`
    }, () => {
      if (requestId === messageLoadVersion && activeView === "events") {
        loadSpaceEvents().catch((error) => showToast(error.message || "Could not refresh events."));
      }
    })
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "event_rsvps"
    }, () => {
      if (requestId === messageLoadVersion && activeView === "events") {
        loadSpaceEvents().catch((error) => showToast(error.message || "Could not refresh event RSVPs."));
      }
    })
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "messages",
      filter: `space_id=eq.${spaceId}`
    }, ({ new: row }) => {
      if (requestId === messageLoadVersion) appendLiveMessage(row);
    })
    .on("postgres_changes", {
      event: "*",
      schema: "public",
      table: "message_reactions"
    }, (payload) => {
      if (requestId === messageLoadVersion) {
        applyReactionRow(payload.eventType === "DELETE" ? payload.old : payload.new, payload.eventType !== "DELETE");
      }
    })
    .subscribe((status) => {
      if (requestId === messageLoadVersion && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
        showToast("Live updates disconnected. Check the Supabase Realtime setup.");
      }
    });

  const { data: rows, error } = await client
    .from("messages")
    .select("id, space_id, channel_name, user_id, author_username, content, attachment_path, created_at")
    .eq("space_id", spaceId)
    .eq("channel_name", channelName)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  if (requestId !== messageLoadVersion) return;
  const realtimeRows = liveMessages;
  liveMessages = rows.reverse().map(formatLiveMessage);
  try {
    await Promise.all(liveMessages.map(hydrateAttachment));
  } catch (error) {
    showToast(error.message || "Could not load message attachments.");
  }
  for (const realtimeMessage of realtimeRows) {
    if (!liveMessages.some((message) => message.id === realtimeMessage.id)) liveMessages.push(realtimeMessage);
  }
  liveMessages.sort((first, second) => first.createdAt.localeCompare(second.createdAt));

  if (liveMessages.length) {
    const messageIds = liveMessages.map((message) => message.id);
    const { data: reactions, error: reactionError } = await client
      .from("message_reactions")
      .select("message_id, user_id, emoji")
      .in("message_id", messageIds);
    if (reactionError) throw reactionError;
    if (requestId !== messageLoadVersion) return;
    for (const reaction of reactions) {
      const message = liveMessages.find((item) => item.id === reaction.message_id);
      if (message && !message.reactionEntries.some((entry) =>
        entry.user_id === reaction.user_id && entry.emoji === reaction.emoji
      )) message.reactionEntries.push(reaction);
    }
  }
  renderMessages();
}

function renderVoiceRooms() {
  $("#voice-list").innerHTML = voiceRooms.map((room) => `
    <div class="voice-room-row">
      <button class="channel voice-channel" data-voice-channel="${escapeHTML(room.channel_name)}" data-voice-title="${escapeHTML(room.display_name)}">
        <span class="channel-hash">◖</span>${escapeHTML(room.display_name)}<span class="voice-live"></span>
      </button>
      ${room.owner_id === currentUserId ? `<button class="voice-room-delete" data-delete-voice="${escapeHTML(room.channel_name)}" aria-label="Delete ${escapeHTML(room.display_name)}" title="Delete voice room">×</button>` : ""}
    </div>`).join("");
}

async function loadVoiceRooms() {
  const { data, error } = await getSupabaseClient()
    .from("voice_rooms")
    .select("channel_name, display_name, room_name, owner_id")
    .eq("space_id", state.activeSpace)
    .order("created_at");
  if (error) throw error;
  voiceRooms = data;
  renderVoiceRooms();
}

function renderExploreSpaces(spaces) {
  const joinedIds = new Set(state.spaces.map((space) => space.id));
  const query = $("#space-search").value.trim().toLowerCase();
  const visible = spaces.filter((space) => `${space.name} ${space.description}`.toLowerCase().includes(query));
  $("#explore-list").innerHTML = visible.length ? visible.map((space) => {
    const joined = joinedIds.has(space.id);
    return `<article class="explore-space">
      <span class="explore-space-mark">${escapeHTML(Array.from(space.name)[0].toUpperCase())}</span>
      <span class="explore-space-copy"><strong>${space.is_private ? "🔒 " : ""}${escapeHTML(space.name)}</strong><span>${escapeHTML(space.description || "A gaming community")}</span></span>
      ${joined && space.is_private && space.owner_id === currentUserId ? `<button class="explore-join" data-invite-space="${escapeHTML(space.id)}">Invite</button>` : ""}
      ${joined
        ? space.owner_id === currentUserId
          ? '<span class="explore-join joined">Owner</span>'
          : `<button class="explore-join joined" data-leave-space="${escapeHTML(space.id)}" ${state.spaces.length === 1 ? "disabled title=\"Join another space before leaving this one\"" : ""}>Joined</button>`
        : `<button class="explore-join" data-join-space="${escapeHTML(space.id)}">Join</button>`}
    </article>`;
  }).join("") : '<p class="empty-note">No spaces match that search.</p>';
}

async function openExploreSpaces() {
  $("#explore-list").innerHTML = '<p class="empty-note">Loading spaces…</p>';
  $("#explore-modal").showModal();
  const { data, error } = await getSupabaseClient()
    .from("spaces")
    .select("id, name, description, is_private, owner_id, space_members(user_id)")
    .order("name");
  if (error) throw error;
  exploreSpaces = data;
  renderExploreSpaces(exploreSpaces);
}

async function loadSpaceEvents() {
  const { data, error } = await getSupabaseClient()
    .from("space_events")
    .select("id, space_id, creator_id, creator_username, title, game, starts_at, event_rsvps(user_id, username)")
    .eq("space_id", state.activeSpace)
    .gte("starts_at", new Date().toISOString())
    .order("starts_at");
  if (error) throw error;
  spaceEvents = data;
  renderSpaceEvents();
}

function renderSpaceEvents() {
  $("#events-list").innerHTML = spaceEvents.length ? spaceEvents.map((event) => {
    const attending = event.event_rsvps.some((rsvp) => rsvp.user_id === currentUserId);
    const attendees = event.event_rsvps.map((rsvp) => escapeHTML(rsvp.username)).join(", ");
    const date = new Intl.DateTimeFormat([], { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.starts_at));
    return `<article class="event-card">
      <div class="event-date"><strong>${escapeHTML(new Intl.DateTimeFormat([], { month: "short" }).format(new Date(event.starts_at)))}</strong><span>${new Date(event.starts_at).getDate()}</span></div>
      <div class="event-copy"><span class="event-game">${escapeHTML(event.game)}</span><h3>${escapeHTML(event.title)}</h3><p>${escapeHTML(date)} · Hosted by ${escapeHTML(event.creator_username)}</p><p class="event-attendees">${event.event_rsvps.length ? `Going: ${attendees}` : "No RSVPs yet"}</p></div>
      <button class="explore-join ${attending ? "joined" : ""}" data-event-rsvp="${escapeHTML(event.id)}" aria-pressed="${attending}">${attending ? "Going" : "Join"}</button>
    </article>`;
  }).join("") : '<p class="empty-note">No upcoming events in this space yet. Create one to plan your next game night.</p>';
}

async function loadFriends() {
  const client = getSupabaseClient();
  const [{ data: friendRows, error: friendError }, { data: requests, error: requestError }] = await Promise.all([
    client.from("friends").select("user_a, user_b").or(`user_a.eq.${currentUserId},user_b.eq.${currentUserId}`),
    client.from("friend_requests")
      .select("id, sender_id, recipient_id, status, created_at")
      .eq("recipient_id", currentUserId)
      .eq("status", "pending")
  ]);
  if (friendError) throw friendError;
  if (requestError) throw requestError;
  const friendIds = friendRows.map((friend) => friend.user_a === currentUserId ? friend.user_b : friend.user_a);
  const requestIds = requests.map((request) => request.sender_id);
  const profileIds = [...new Set([...friendIds, ...requestIds])];
  const { data: profiles, error: profileError } = profileIds.length
    ? await client.from("profiles").select("id, username").in("id", profileIds)
    : { data: [], error: null };
  if (profileError) throw profileError;
  const usernames = new Map(profiles.map((profile) => [profile.id, profile.username]));
  $("#friends-list").innerHTML = friendIds.length
    ? friendIds.map((id) => `<div class="friend-row"><span>${escapeHTML(usernames.get(id) || "Player")}</span><span class="friend-status">Friend</span></div>`).join("")
    : '<p class="empty-note">No friends yet. Add someone by username.</p>';
  $("#friend-requests").innerHTML = requests.length
    ? requests.map((request) => `<div class="friend-row"><span>${escapeHTML(usernames.get(request.sender_id) || "Player")}<small> sent a request</small></span><span><button class="friend-action" data-friend-accept="${escapeHTML(request.id)}">Accept</button><button class="friend-action decline" data-friend-decline="${escapeHTML(request.id)}">Decline</button></span></div>`).join("")
    : '<p class="empty-note">No pending requests.</p>';
  return friendIds.map((id) => ({ id, username: usernames.get(id) || "Player" }));
}

async function openFriends() {
  $("#friends-modal").showModal();
  $("#friends-list").innerHTML = '<p class="empty-note">Loading friends…</p>';
  $("#friend-requests").replaceChildren();
  await loadFriends();
}

async function sendFriendRequest(username) {
  const client = getSupabaseClient();
  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select("id, username")
    .eq("username", username)
    .maybeSingle();
  if (profileError) throw profileError;
  if (!profile) throw new Error("No Lootroom user has that exact username.");
  if (profile.id === currentUserId) throw new Error("You can’t add yourself as a friend.");

  const [userA, userB] = currentUserId < profile.id ? [currentUserId, profile.id] : [profile.id, currentUserId];
  const { data: friend, error: friendError } = await client
    .from("friends")
    .select("user_a")
    .eq("user_a", userA)
    .eq("user_b", userB)
    .maybeSingle();
  if (friendError) throw friendError;
  if (friend) throw new Error("You’re already friends.");

  const { data: outgoing, error: outgoingError } = await client
    .from("friend_requests")
    .select("id, status")
    .eq("sender_id", currentUserId)
    .eq("recipient_id", profile.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (outgoingError) throw outgoingError;
  if (outgoing?.status === "pending") throw new Error("Your request is already waiting for them.");

  const { data: incoming, error: incomingError } = await client
    .from("friend_requests")
    .select("id")
    .eq("sender_id", profile.id)
    .eq("recipient_id", currentUserId)
    .eq("status", "pending")
    .limit(1)
    .maybeSingle();
  if (incomingError) throw incomingError;
  if (incoming) throw new Error("They already sent you a request. Accept it in Requests.");

  const { error } = await client.from("friend_requests").insert({
    sender_id: currentUserId,
    recipient_id: profile.id
  });
  if (error) throw error;
}

async function answerFriendRequest(requestId, status) {
  const { error } = await getSupabaseClient()
    .from("friend_requests")
    .update({ status })
    .eq("id", requestId)
    .eq("recipient_id", currentUserId)
    .eq("status", "pending");
  if (error) throw error;
  await loadFriends();
  showToast(status === "accepted" ? "Friend request accepted." : "Friend request declined.");
}

async function createSpaceEvent(form) {
  const startsAt = new Date($("#event-start").value);
  if (Number.isNaN(startsAt.getTime()) || startsAt <= new Date()) {
    showToast("Choose a start time in the future.");
    return;
  }
  const { error } = await getSupabaseClient().from("space_events").insert({
    space_id: state.activeSpace,
    creator_id: currentUserId,
    creator_username: currentUser,
    title: $("#event-title").value.trim(),
    game: $("#event-game").value.trim(),
    starts_at: startsAt.toISOString()
  });
  if (error) throw error;
  form.reset();
  $("#event-modal").close();
  await loadSpaceEvents();
  showToast("Gaming event created.");
}

async function toggleEventRsvp(eventId) {
  const event = spaceEvents.find((item) => item.id === eventId);
  if (!event) throw new Error("This event is no longer available.");
  const existing = event.event_rsvps.find((rsvp) => rsvp.user_id === currentUserId);
  const query = existing
    ? getSupabaseClient().from("event_rsvps").delete().eq("event_id", eventId).eq("user_id", currentUserId)
    : getSupabaseClient().from("event_rsvps").insert({ event_id: eventId, user_id: currentUserId, username: currentUser });
  const { error } = await query;
  if (error) throw error;
  await loadSpaceEvents();
}

async function openSpaceInvites(spaceId) {
  const space = state.spaces.find((item) => item.id === spaceId);
  if (!space || space.ownerId !== currentUserId || !space.isPrivate) {
    throw new Error("Only the owner can invite friends to this private space.");
  }
  invitedSpaceId = spaceId;
  $("#invite-friends-list").innerHTML = '<p class="empty-note">Loading friends…</p>';
  $("#invite-modal").showModal();
  const friends = await loadFriends();
  $("#invite-friends-list").innerHTML = friends.length ? friends.map((friend) => `
    <div class="friend-row">
      <span>${escapeHTML(friend.username)}</span>
      <button class="friend-action" data-invite-user="${escapeHTML(friend.id)}">Add to space</button>
    </div>`).join("") : '<p class="empty-note">Add friends first, then invite them here.</p>';
}

async function joinPublicSpace(spaceId) {
  const { error } = await getSupabaseClient()
    .from("space_members")
    .insert({ space_id: spaceId, user_id: currentUserId });
  if (error) throw error;
  await loadUserSpaces();
  render();
  renderExploreSpaces(exploreSpaces);
  showToast("Joined the space.");
}

async function leaveSpace(spaceId) {
  if (state.spaces.length <= 1) throw new Error("Join another space before leaving this one.");
  const wasActive = state.activeSpace === spaceId;
  const { error } = await getSupabaseClient()
    .from("space_members")
    .delete()
    .eq("space_id", spaceId)
    .eq("user_id", currentUserId);
  if (error) throw error;
  await loadUserSpaces();
  render();
  renderExploreSpaces(exploreSpaces);
  if (!wasActive) return;
  await Promise.all([trackSpacePresence(), loadChannelMessages(), loadVoiceRooms()]);
  showToast("Left the space.");
}

function renderActiveView() {
  const events = activeView === "events";
  $("#conversation-layout").hidden = events;
  $("#events-panel").hidden = !events;
  document.querySelectorAll("[data-view]").forEach((item) => item.classList.toggle("active", item.dataset.view === activeView));
}

function renderSpaces() {
  serverList.innerHTML = state.spaces.map((space) => `
    <button class="server-button ${space.id === state.activeSpace ? "active" : ""}" data-space="${escapeHTML(space.id)}" style="background:${escapeHTML(space.color)}" aria-label="${escapeHTML(space.name)}" title="${escapeHTML(space.name)}">
      <span class="server-initial">${escapeHTML(space.short)}</span>
    </button>`).join("");
  serverList.querySelectorAll("[data-space]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeSpace = button.dataset.space;
      state.activeChannel = currentSpace().channels[0];
      document.body.classList.remove("mobile-nav-open");
      saveState();
      render();
      trackSpacePresence().catch((error) => showToast(error.message || "Could not load online members."));
      loadChannelMessages().catch((error) => showToast(error.message || "Could not load this channel."));
      loadVoiceRooms().catch((error) => showToast(error.message || "Could not load voice rooms."));
      if (activeView === "events") loadSpaceEvents().catch((error) => showToast(error.message || "Could not load events."));
      syncPushSpace().catch((error) => showToast(error.message || "Could not update notification space."));
    });
  });
}

function renderChannels() {
  const space = currentSpace();
  $("#space-name").textContent = space.name;
  $("#channel-title").textContent = state.activeChannel;
  $("#channel-topic").textContent = space.topic;
  $("#message-input").placeholder = `Message #${state.activeChannel}`;
  channelList.innerHTML = space.channels.map((channel) => `
    <button class="channel ${channel === state.activeChannel ? "active" : ""}" data-channel="${escapeHTML(channel)}">
      <span class="channel-hash">#</span>${escapeHTML(channel)}${channel === "looking-for-group" ? '<span class="channel-unread"></span>' : ""}
    </button>`).join("");
  channelList.querySelectorAll("[data-channel]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeChannel = button.dataset.channel;
      document.body.classList.remove("mobile-nav-open");
      saveState();
      render();
      loadChannelMessages().catch((error) => showToast(error.message || "Could not load this channel."));
    });
  });
}

function renderMembers() {
  const groupMarkup = (people) => `
    <section class="member-group">
      <h2 class="member-heading">ONLINE — ${people.length}</h2>
      ${people.map((member) => `
        <div class="member-row" title="${escapeHTML(member.activity)}">
          <span class="member-avatar" style="background:${member.color}">${escapeHTML(member.initial)}<i class="status-dot"></i></span>
          <span><span class="member-name">${escapeHTML(member.name)}</span><br><span class="member-activity">${escapeHTML(member.activity)}</span></span>
        </div>`).join("")}
    </section>`;
  $("#member-panel").innerHTML = members.length ? groupMarkup(members) : '<p class="member-activity">Nobody’s here yet.</p>';
  renderVoiceParticipants();
}

function renderVoiceParticipants() {
  $("#voice-participants").innerHTML = Array.from(voiceMembers.values()).slice(0, 4)
    .map((name) => `<span class="mini-avatar" style="background:linear-gradient(140deg,#cbb6ff,#8a6dea)" title="${escapeHTML(name)}">${escapeHTML(Array.from(name)[0].toUpperCase())}</span>`)
    .join("");
}

function renderMessages() {
  const messages = liveMessages;
  const query = $("#search-input").value.trim().toLowerCase();
  const filtered = messages
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => !query || `${message.author} ${message.text}`.toLowerCase().includes(query));
  const welcome = state.activeSpace === "guild" && state.activeChannel === "general" && !query ? `
    <div class="welcome-card">
      <span class="welcome-label">✦ &nbsp; WELCOME TO THE GUILD</span>
      <h1>Your people. Your next great game.</h1>
      <p>This is the start of <strong>#${escapeHTML(state.activeChannel)}</strong>. Say hi, find a squad, and make yourself at home.</p>
      <div class="welcome-tags"><span>🎮 Find your next game</span><span>💬 Meet your people</span><span>✨ Make memories</span></div>
    </div>
    <div class="day-divider">TODAY</div>` : "";
  const markup = filtered.map(({ message }) => {
    const own = message.isOwn;
    const avatar = own ? { initial: Array.from(currentUser)[0].toUpperCase(), color: "linear-gradient(140deg,#e1ccff,#a68aff)" } : members.find((item) => item.name === message.author) || { initial: message.author.charAt(0).toUpperCase(), color: "linear-gradient(140deg,#d9c2ff,#9676db)" };
    const reactions = reactionEmojis.map((emoji) => {
      const count = message.reactionEntries.filter((entry) => entry.emoji === emoji).length;
      const reacted = message.reactionEntries.some((entry) => entry.emoji === emoji && entry.user_id === currentUserId);
      return `<button class="reaction ${reacted ? "reacted" : ""}" data-message-id="${escapeHTML(message.id)}" data-reaction="${escapeHTML(emoji)}" aria-label="React with ${escapeHTML(emoji)}" aria-pressed="${reacted}">${escapeHTML(emoji)}${count ? ` ${count}` : ""}</button>`;
    }).join("");
    return `<article class="chat-message">
      <div class="message-avatar" style="background:${avatar.color}">${escapeHTML(avatar.initial)}</div>
      <div class="message-content">
        <div class="message-meta"><span class="message-author">${escapeHTML(message.author)}</span>${own ? "" : '<span class="message-badge">GAMER</span>'}<time class="message-time">${escapeHTML(message.time)}</time></div>
        <div class="message-text">${safeText(message.text)}</div>
        ${message.attachmentUrl ? `<a class="message-attachment" href="${escapeHTML(message.attachmentUrl)}" target="_blank" rel="noopener noreferrer">${/\.(jpe?g|png|gif|webp)$/i.test(message.attachmentPath) ? `<img src="${escapeHTML(message.attachmentUrl)}" alt="${escapeHTML(message.attachmentPath.split("/").pop())}" loading="lazy">` : `📎 ${escapeHTML(message.attachmentPath.split("/").pop())}`}</a>` : ""}
        <div class="reactions">${reactions}</div>
      </div>
    </article>`;
  }).join("");
  feed.innerHTML = `${welcome}${markup || `<p class="message-text">${query ? "No messages match that search." : "It’s quiet here. Start the conversation!"}</p>`}`;
  feed.querySelectorAll("[data-message-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      const messageId = button.dataset.messageId;
      const emoji = button.dataset.reaction;
      const ownReaction = liveMessages
        .find((message) => message.id === messageId)
        ?.reactionEntries.find((entry) => entry.user_id === currentUserId && entry.emoji === emoji);
      try {
        const client = getSupabaseClient();
        const query = ownReaction
          ? client.from("message_reactions").delete().eq("message_id", messageId).eq("user_id", currentUserId).eq("emoji", emoji)
          : client.from("message_reactions").insert({ message_id: messageId, user_id: currentUserId, emoji });
        const { data, error } = await query.select("message_id, user_id, emoji").single();
        if (error) throw error;
        if (data) applyReactionRow(data, !ownReaction);
      } catch (error) {
        showToast(error.message || "Could not save your reaction.");
      }
    });
  });
  if (!query) feed.scrollTop = feed.scrollHeight;
}

async function getVoiceRoomName(spaceId, channelName) {
  const client = getSupabaseClient();
  const lookup = () => client
    .from("voice_rooms")
    .select("room_name")
    .eq("space_id", spaceId)
    .eq("channel_name", channelName)
    .maybeSingle();
  const { data, error } = await lookup();
  if (error) throw error;
  if (data) return data.room_name;

  const roomName = `lootroom-${window.crypto.randomUUID().replaceAll("-", "")}`;
  const { data: created, error: insertError } = await client
    .from("voice_rooms")
    .insert({ space_id: spaceId, channel_name: channelName, room_name: roomName })
    .select("room_name")
    .single();
  if (!insertError) return created.room_name;
  if (insertError.code !== "23505") throw insertError;

  const { data: racedRoom, error: retryError } = await lookup();
  if (retryError) throw retryError;
  if (!racedRoom) throw insertError;
  return racedRoom.room_name;
}

async function announceCall(roomName, channelName, spaceId) {
  const { data, error } = await getSupabaseClient()
    .from("call_events")
    .insert({
      space_id: spaceId,
      channel_name: channelName,
      room_name: roomName,
      caller_id: currentUserId,
      caller_username: currentUser,
      expires_at: new Date(Date.now() + 120_000).toISOString()
    })
    .select("id")
    .single();
  if (error) throw error;
  await dispatchPush({ kind: "call", callEventId: data.id });
}

function showIncomingCall(callEvent) {
  if (!callEvent || callEvent.caller_id === currentUserId || Date.parse(callEvent.expires_at) <= Date.now()) return;
  if (pendingIncomingCall?.id === callEvent.id) return;
  pendingIncomingCall = callEvent;
  const space = state.spaces.find((item) => item.id === callEvent.space_id);
  $("#incoming-call-title").textContent = `${callEvent.caller_username} is calling`;
  $("#incoming-call-description").textContent = `Join ${space?.name || "your space"} · Squad voice`;
  $("#incoming-call-banner").hidden = false;
  loadJitsiApi().catch((error) => showToast(error.message || "Could not prepare the call."));
}

async function openIncomingCall(callEventId) {
  if (!currentUserId) {
    pendingCallEventId = callEventId;
    return;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callEventId)) {
    throw new Error("This call link is invalid.");
  }
  const { data, error } = await getSupabaseClient()
    .from("call_events")
    .select("id, space_id, channel_name, room_name, caller_id, caller_username, expires_at")
    .eq("id", callEventId)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    showToast("This call has ended or expired.");
    return;
  }
  const space = state.spaces.find((item) => item.id === data.space_id);
  if (space && state.activeSpace !== space.id) {
    state.activeSpace = space.id;
    if (!space.channels.includes(state.activeChannel)) state.activeChannel = space.channels[0];
    saveState();
    render();
    await trackSpacePresence();
    await loadChannelMessages();
  }
  showIncomingCall(data);
}

function loadJitsiApi() {
  if (window.JitsiMeetExternalAPI) return Promise.resolve();
  if (!jitsiApiLoad) {
    jitsiApiLoad = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://meet.jit.si/external_api.js";
      script.dataset.jitsiApi = "true";
      script.addEventListener("load", resolve, { once: true });
      script.addEventListener("error", () => reject(new Error("Could not load Jitsi. Check your internet connection and try again.")), { once: true });
      document.head.appendChild(script);
    }).then(() => {
      if (!window.JitsiMeetExternalAPI) throw new Error("Jitsi didn’t initialize. Please try again.");
    }).catch((error) => {
      document.querySelector("[data-jitsi-api]")?.remove();
      jitsiApiLoad = null;
      throw error;
    });
  }
  return jitsiApiLoad;
}

async function joinVoice(channelName, title, existingRoomName = null) {
  if (voiceJoinInProgress) return;
  voiceJoinInProgress = true;
  const modal = $("#call-modal");
  if (jitsiApi) closeCallModal();
  activeVoiceChannel = channelName;
  $("#call-title").textContent = title;
  $("#jitsi-container").innerHTML = '<div class="call-loading">Connecting to voice…</div>';
  modal.showModal();
  try {
    const spaceId = state.activeSpace;
    const roomName = existingRoomName || await getVoiceRoomName(spaceId, channelName);
    await loadJitsiApi();
    if (!modal.open) return;
    if (!existingRoomName) {
      try {
        await announceCall(roomName, channelName, spaceId);
      } catch (error) {
        showToast(`Call started, but mobile alerts failed: ${error.message || "check the push setup."}`);
      }
    }
    $("#jitsi-container").replaceChildren();
    jitsiApi = new window.JitsiMeetExternalAPI("meet.jit.si", {
      roomName,
      parentNode: $("#jitsi-container"),
      width: "100%",
      height: "100%",
      userInfo: { displayName: currentUser },
      configOverwrite: {
        prejoinPageEnabled: false,
        startWithAudioMuted: false,
        startWithVideoMuted: true,
        disableDeepLinking: true,
        toolbarButtons: ["microphone", "hangup", "chat", "participants-pane", "settings"]
      }
    });
    jitsiApi.addListener("videoConferenceJoined", ({ id, displayName }) => {
      voiceMembers.set(id, displayName || currentUser);
      document.querySelectorAll("[data-voice-channel]").forEach((button) => {
        button.querySelector(".voice-live").classList.toggle("connected", button.dataset.voiceChannel === activeVoiceChannel);
      });
      renderVoiceParticipants();
    });
    jitsiApi.addListener("participantJoined", ({ id, displayName }) => {
      voiceMembers.set(id, displayName || "Player");
      renderVoiceParticipants();
    });
    jitsiApi.addListener("participantLeft", ({ id }) => {
      voiceMembers.delete(id);
      renderVoiceParticipants();
    });
    jitsiApi.addListener("audioMuteStatusChanged", ({ muted }) => {
      $("#mute-button").classList.toggle("toggled", muted);
      $("#mute-button").title = muted ? "Unmute microphone" : "Mute microphone";
    });
    jitsiApi.addListener("videoConferenceLeft", () => closeCallModal());
    jitsiApi.addListener("readyToClose", () => {
      if (modal.open) modal.close();
    });
  } catch (error) {
    if (modal.open) modal.close();
    showToast(error.message || "Could not join this voice lounge.");
  } finally {
    voiceJoinInProgress = false;
  }
}

function closeCallModal() {
  const modal = $("#call-modal");
  if (modal.open) modal.close();
  if (jitsiApi) {
    jitsiApi.dispose();
    jitsiApi = null;
  }
  voiceMembers.clear();
  activeVoiceChannel = null;
  document.querySelectorAll(".voice-live").forEach((indicator) => indicator.classList.remove("connected"));
  $("#mute-button").classList.remove("toggled");
  $("#mute-button").title = "Toggle microphone";
  renderVoiceParticipants();
  $("#jitsi-container").replaceChildren();
}

function render() {
  renderSpaces();
  renderChannels();
  renderMembers();
  renderMessages();
  renderActiveView();
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
}

function showModal(action) {
  modalAction = action;
  const channel = action === "channel";
  const voice = action === "voice";
  $("#modal-input").minLength = channel ? 1 : 2;
  $("#modal-title").textContent = channel ? "Add a channel" : voice ? "Add a voice lounge" : "Create a shared space";
  $("#modal-copy").textContent = channel ? "Give your crew a new place to talk." : voice ? "Give your space another place to talk together." : "Create a public gaming community that friends can discover and join.";
  $("#modal-label").textContent = channel ? "Channel name" : voice ? "Voice lounge name" : "Space name";
  $("#modal-input").placeholder = channel ? "e.g. boss-fights" : voice ? "e.g. Ranked voice" : "e.g. Cozy Questers";
  $("#modal-description-label").hidden = channel || voice;
  $("#modal-description").hidden = channel || voice;
  $("#private-space-label").hidden = channel || voice;
  $("#private-space").checked = false;
  $("#modal-description").value = "";
  $("#modal-submit").textContent = channel ? "Add channel" : voice ? "Add voice lounge" : "Create space";
  $("#modal-input").value = "";
  $("#modal").showModal();
  $("#modal-input").focus();
}

$("#modal-form").addEventListener("submit", async (event) => {
  if (event.submitter?.classList.contains("modal-close")) return;
  event.preventDefault();
  const rawName = $("#modal-input").value.trim();
  const name = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!name || (modalAction === "channel" && !rawName)) {
    $("#modal-input").focus();
    return;
  }
  try {
    if (modalAction === "channel") {
      const space = currentSpace();
      if (space.channels.includes(name)) {
        showToast("That channel already exists.");
        return;
      }
      space.channels.push(name);
      state.activeChannel = name;
      saveState();
      render();
      loadChannelMessages().catch((error) => showToast(error.message || "Could not load this channel."));
    } else if (modalAction === "voice") {
      const { data, error } = await getSupabaseClient()
        .from("voice_rooms")
        .insert({
          space_id: state.activeSpace,
          channel_name: name,
          display_name: rawName,
          room_name: `lootroom-${window.crypto.randomUUID().replaceAll("-", "")}`,
          owner_id: currentUserId
        })
        .select("channel_name, display_name, room_name, owner_id")
        .single();
      if (error) throw error;
      voiceRooms.push(data);
      renderVoiceRooms();
    } else {
      const { data, error } = await getSupabaseClient()
        .from("spaces")
        .insert({
          name: rawName,
          description: $("#modal-description").value.trim(),
          is_private: $("#private-space").checked,
          owner_id: currentUserId
        })
        .select("id")
        .single();
      if (error) throw error;
      await loadUserSpaces();
      state.activeSpace = data.id;
      state.activeChannel = "general";
      saveState();
      render();
      await Promise.all([trackSpacePresence(), loadChannelMessages(), loadVoiceRooms()]);
    }
    $("#modal").close();
    showToast(modalAction === "channel" ? `#${name} is ready.` : modalAction === "voice" ? `${rawName} is ready.` : `${rawName} is live. Friends can find it in Explore.`);
  } catch (error) {
    showToast(error.message || "Could not create that item. Check that the latest Supabase schema is installed.");
  }
});

$("#add-server").addEventListener("click", () => showModal("space"));
$("#add-channel").addEventListener("click", () => showModal("channel"));
$("#mobile-nav-toggle").addEventListener("click", () => document.body.classList.toggle("mobile-nav-open"));
$("#space-heading").addEventListener("click", () => openExploreSpaces().catch((error) => showToast(error.message || "Could not load spaces.")));
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => $(`#${button.dataset.closeDialog}`).close());
});
$("#auth-switch").addEventListener("click", () => {
  setAuthMode(authMode === "login" ? "signup" : "login");
  $("#auth-username").focus();
});
$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setAuthError("");
  if (!event.currentTarget.reportValidity()) return;
  const enteredName = $("#auth-username").value.trim();
  const password = $("#auth-password").value;

  try {
    const client = getSupabaseClient();
    const email = usernameEmail(enteredName);
    if (authMode === "signup") {
      if ($("#auth-confirm-password").value !== password) {
        setAuthError("Those passwords don’t match.");
        $("#auth-confirm-password").focus();
        return;
      }
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { data: { username: enteredName } }
      });
      if (error) throw error;
      if (!data.session || !data.user) {
        throw new Error("Supabase requires email confirmation. Turn off Confirm email in Supabase Auth settings, then try again.");
      }
      $("#auth-password").value = "";
      $("#auth-confirm-password").value = "";
      await showApp(data.user, enteredName);
      return;
    }

    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    const username = data.user.user_metadata?.username;
    if (typeof username !== "string" || !username) throw new Error("This account is missing its Lootroom username.");
    $("#auth-password").value = "";
    await showApp(data.user, username);
  } catch (error) {
    setAuthError(error instanceof Error ? error.message : "Could not connect to your account.");
  }
});
$("#search-input").addEventListener("input", renderMessages);
$("#attachment-input").addEventListener("change", (event) => {
  const file = event.currentTarget.files?.[0] || null;
  const allowedTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "application/pdf", "text/plain"]);
  if (file && (!allowedTypes.has(file.type) || file.size > 8 * 1024 * 1024)) {
    event.currentTarget.value = "";
    showToast("Choose a PNG, JPG, GIF, WebP, PDF, or text file under 8 MB.");
    return;
  }
  pendingAttachment = file;
  const preview = $("#attachment-preview");
  preview.hidden = !file;
  preview.innerHTML = file ? `<span>📎 ${escapeHTML(file.name)}</span><button id="remove-attachment" type="button" aria-label="Remove attachment">×</button>` : "";
});
$("#message-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#message-input");
  const text = input.value.trim();
  const file = pendingAttachment;
  if (!text && !file) return;
  input.disabled = true;
  let uploadedPath = null;
  try {
    if (file) {
      const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "attachment";
      uploadedPath = `${state.activeSpace}/${state.activeChannel}/${window.crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await getSupabaseClient()
        .storage.from("chat-attachments")
        .upload(uploadedPath, file, { cacheControl: "3600", upsert: false, contentType: file.type });
      if (uploadError) throw uploadError;
    }
    const { data, error } = await getSupabaseClient()
      .from("messages")
      .insert({
        space_id: state.activeSpace,
        channel_name: state.activeChannel,
        user_id: currentUserId,
        author_username: currentUser,
        content: text || `Shared a file: ${file.name}`.slice(0, 500),
        attachment_path: uploadedPath
      })
      .select("id, space_id, channel_name, user_id, author_username, content, attachment_path, created_at")
      .single();
    if (error) throw error;
    uploadedPath = null;
    appendLiveMessage(data);
    input.value = "";
    pendingAttachment = null;
    $("#attachment-input").value = "";
    $("#attachment-preview").hidden = true;
    $("#attachment-preview").replaceChildren();
    dispatchPush({ kind: "message", messageId: data.id })
      .catch((error) => showToast(`Message sent, but push alerts failed: ${error.message || "check the push setup."}`));
  } catch (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await getSupabaseClient().storage.from("chat-attachments").remove([uploadedPath]);
      if (cleanupError) showToast(`The message failed and its uploaded file could not be removed: ${cleanupError.message}`);
    }
    showToast(error.message || "Could not send this message.");
  } finally {
    input.disabled = false;
    input.focus();
  }
});
$("#member-toggle").addEventListener("click", () => {
  const hidden = $("#member-panel").classList.toggle("hidden");
  $("#member-toggle").classList.toggle("selected", !hidden);
});
$("#friends-button").addEventListener("click", () => openFriends().catch((error) => showToast(error.message || "Could not load friends.")));
$("#friend-search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("#friend-username").value.trim();
  try {
    await sendFriendRequest(username);
    event.currentTarget.reset();
    showToast(`Friend request sent to ${username}.`);
  } catch (error) {
    showToast(error.message || "Could not send friend request.");
  }
});
$("#friend-requests").addEventListener("click", async (event) => {
  const accept = event.target.closest("[data-friend-accept]");
  const decline = event.target.closest("[data-friend-decline]");
  const requestId = accept?.dataset.friendAccept || decline?.dataset.friendDecline;
  if (!requestId) return;
  try {
    await answerFriendRequest(requestId, accept ? "accepted" : "declined");
  } catch (error) {
    showToast(error.message || "Could not update friend request.");
  }
});
$("#explore").addEventListener("click", () => openExploreSpaces().catch((error) => showToast(error.message || "Could not load spaces.")));
$("#space-search").addEventListener("input", () => renderExploreSpaces(exploreSpaces));
$("#explore-list").addEventListener("click", async (event) => {
  const join = event.target.closest("[data-join-space]");
  const leave = event.target.closest("[data-leave-space]");
  const invite = event.target.closest("[data-invite-space]");
  try {
    if (join) await joinPublicSpace(join.dataset.joinSpace);
    else if (leave) await leaveSpace(leave.dataset.leaveSpace);
    else if (invite) await openSpaceInvites(invite.dataset.inviteSpace);
  } catch (error) {
    showToast(error.message || "Could not update this space.");
  }
});
$("#invite-friends-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-invite-user]");
  if (!button || !invitedSpaceId) return;
  button.disabled = true;
  try {
    const { error } = await getSupabaseClient()
      .from("space_members")
      .insert({ space_id: invitedSpaceId, user_id: button.dataset.inviteUser, invited_by: currentUserId });
    if (error?.code === "23505") {
      showToast("That friend is already in this space.");
      return;
    }
    if (error) throw error;
    button.textContent = "Added";
    showToast("Friend added to the private space.");
  } catch (error) {
    showToast(error.message || "Could not invite this friend.");
  } finally {
    button.disabled = false;
  }
});
$("#notification-button").addEventListener("click", async () => {
  try {
    if (pushSubscription) await disablePushNotifications();
    else await enablePushNotifications();
  } catch (error) {
    showToast(error.message || "Could not update push notifications.");
  }
});
$("#answer-call").addEventListener("click", async () => {
  const callEvent = pendingIncomingCall;
  if (!callEvent) return;
  if (Date.parse(callEvent.expires_at) <= Date.now()) {
    pendingIncomingCall = null;
    $("#incoming-call-banner").hidden = true;
    showToast("This call has ended.");
    return;
  }
  pendingIncomingCall = null;
  $("#incoming-call-banner").hidden = true;
  if (state.activeSpace !== callEvent.space_id) {
    const space = state.spaces.find((item) => item.id === callEvent.space_id);
    if (space) {
      state.activeSpace = space.id;
      state.activeChannel = space.channels[0];
      saveState();
      render();
      trackSpacePresence().catch((error) => showToast(error.message || "Could not load online members."));
      loadChannelMessages().catch((error) => showToast(error.message || "Could not load this channel."));
    }
  }
  await joinVoice(callEvent.channel_name, `${callEvent.caller_username}'s call`, callEvent.room_name);
});
$("#dismiss-call").addEventListener("click", () => {
  pendingIncomingCall = null;
  $("#incoming-call-banner").hidden = true;
});
$("#mute-button").addEventListener("click", (event) => {
  if (!jitsiApi) {
    showToast("Join Squad voice before changing your microphone.");
    return;
  }
  jitsiApi.executeCommand("toggleAudio");
});
$("#leave-call-button").addEventListener("click", () => {
  if (!jitsiApi) {
    showToast("You’re not in a voice call.");
    return;
  }
  jitsiApi.executeCommand("hangup");
});
$("#attach-button").addEventListener("click", () => $("#attachment-input").click());
$("#attachment-preview").addEventListener("click", (event) => {
  if (!event.target.closest("#remove-attachment")) return;
  pendingAttachment = null;
  $("#attachment-input").value = "";
  $("#attachment-preview").hidden = true;
  $("#attachment-preview").replaceChildren();
});
$("#gift-button").addEventListener("click", () => $("#gift-modal").showModal());
$("#gift-list").addEventListener("click", (event) => {
  const choice = event.target.closest("[data-gift]");
  if (!choice) return;
  $("#gift-modal").close();
  $("#message-input").value = `🎁 sent you a ${choice.dataset.gift}!`;
  $("#message-form").requestSubmit();
});
$("#emoji-button").addEventListener("click", () => {
  const input = $("#message-input");
  input.value += " 🎮";
  input.focus();
});
$("#help-button").addEventListener("click", () => showToast("Tip: choose a channel, type a message, and press Enter."));
$("#signout-button").addEventListener("click", async () => {
  try {
    closeCallModal();
    try {
      if ("serviceWorker" in navigator) await disablePushNotifications(false);
    } catch (error) {
      showToast(`Signed out, but push cleanup failed: ${error.message || "remove the device subscription later."}`);
    }
    pendingIncomingCall = null;
    $("#incoming-call-banner").hidden = true;
    const client = getSupabaseClient();
    presenceVersion += 1;
    if (presenceChannel) {
      await client.removeChannel(presenceChannel);
      presenceChannel = null;
    }
    if (messageSubscription) {
      await client.removeChannel(messageSubscription);
      messageSubscription = null;
    }
    const { error } = await client.auth.signOut();
    if (error) throw error;
    currentUserId = null;
    currentUser = null;
    pushSubscription = null;
    pendingAttachment = null;
    $("#attachment-input").value = "";
    $("#attachment-preview").hidden = true;
    $("#attachment-preview").replaceChildren();
    liveMessages = [];
    messageLoadVersion += 1;
    $("#app-shell").hidden = true;
    $("#auth-screen").hidden = false;
    $("#auth-password").value = "";
    $("#auth-confirm-password").value = "";
    setAuthMode("login");
    $("#auth-username").focus();
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Could not sign out.");
  }
});
$("#voice-button").addEventListener("click", () => {
  const room = voiceRooms[0];
  if (!room) {
    showToast("This space has no voice lounge yet. Add one from the sidebar.");
    return;
  }
  joinVoice(room.channel_name, room.display_name);
});
$("#voice-list").addEventListener("click", async (event) => {
  const deleteButton = event.target.closest("[data-delete-voice]");
  if (deleteButton) {
    try {
      const { error } = await getSupabaseClient()
        .from("voice_rooms")
        .delete()
        .eq("space_id", state.activeSpace)
        .eq("channel_name", deleteButton.dataset.deleteVoice)
        .eq("owner_id", currentUserId);
      if (error) throw error;
      if (activeVoiceChannel === deleteButton.dataset.deleteVoice) closeCallModal();
      voiceRooms = voiceRooms.filter((room) => room.channel_name !== deleteButton.dataset.deleteVoice);
      renderVoiceRooms();
      showToast("Voice lounge deleted.");
    } catch (error) {
      showToast(error.message || "Could not delete voice lounge.");
    }
    return;
  }
  const voiceButton = event.target.closest("[data-voice-channel]");
  if (voiceButton) joinVoice(voiceButton.dataset.voiceChannel, voiceButton.dataset.voiceTitle);
});
$("#add-voice").addEventListener("click", () => showModal("voice"));
$("#create-event").addEventListener("click", () => {
  const localStart = new Date(Date.now() + 60 * 60 * 1000);
  localStart.setMinutes(Math.ceil(localStart.getMinutes() / 15) * 15, 0, 0);
  const localValue = new Date(localStart.getTime() - localStart.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  $("#event-start").min = localValue;
  $("#event-start").value = localValue;
  $("#event-modal").showModal();
});
$("#event-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  try {
    await createSpaceEvent(event.currentTarget);
  } catch (error) {
    showToast(error.message || "Could not create the event.");
  }
});
$("#events-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-event-rsvp]");
  if (!button) return;
  try {
    await toggleEventRsvp(button.dataset.eventRsvp);
  } catch (error) {
    showToast(error.message || "Could not update your RSVP.");
  }
});
$("#close-call").addEventListener("click", closeCallModal);
$("#call-modal").addEventListener("close", () => {
  if (jitsiApi) {
    jitsiApi.dispose();
    jitsiApi = null;
  }
  voiceMembers.clear();
  activeVoiceChannel = null;
  document.querySelectorAll(".voice-live").forEach((indicator) => indicator.classList.remove("connected"));
  $("#mute-button").classList.remove("toggled");
  $("#mute-button").title = "Toggle microphone";
  renderVoiceParticipants();
  $("#jitsi-container").replaceChildren();
});
document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => {
    activeView = button.dataset.view;
    renderActiveView();
    if (activeView === "events") loadSpaceEvents().catch((error) => showToast(error.message || "Could not load events."));
  });
});
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("#search-input").focus();
  }
});

restoreSession();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type !== "lootroom-notification-click" || !event.data.payload) return;
    const payload = event.data.payload;
    const space = state.spaces.find((item) => item.id === payload.spaceId);
    if (space) {
      state.activeSpace = space.id;
      state.activeChannel = space.channels.includes(payload.channelName) ? payload.channelName : space.channels[0];
      saveState();
      if (currentUserId) {
        render();
        trackSpacePresence().catch((error) => showToast(error.message || "Could not load online members."));
        loadChannelMessages().catch((error) => showToast(error.message || "Could not load this channel."));
      }
    }
    if (payload.kind === "call" && payload.callEventId) {
      pendingCallEventId = payload.callEventId;
      if (currentUserId) {
        const callEventId = pendingCallEventId;
        pendingCallEventId = null;
        openIncomingCall(callEventId).catch((error) => showToast(error.message || "Could not open this call."));
      }
    }
  });
}
