import React, { useEffect, useState, useRef, useMemo } from 'react';
import {
  Inbox,
  Send,
  User,
  Check,
  CheckCheck,
  Clock,
  AlertTriangle,
  Search,
  RefreshCw,
  Lock,
  MessageSquare,
  Shield,
  LogOut,
  Moon,
  Sun,
  Activity,
  UserCheck,
  ChevronRight,
  Sparkles,
  Phone,
  Building,
  Menu,
  X,
  FileText,
} from 'lucide-react';

interface WorkspaceMember {
  id: string;
  role: 'admin' | 'agent';
}

interface UserProfile {
  sub: string;
  name?: string;
  email?: string;
  workspaces: WorkspaceMember[];
}

interface ConversationItem {
  contact: string;
  assignee: string | null;
  last_activity_at: string;
  preview: string;
  closed: boolean;
  inboundCount: number;
  outboundCount: number;
}

interface MessageItem {
  id: string;
  direction: 'inbound' | 'outbound' | 'internal';
  type: 'message' | 'note';
  text: string;
  sender?: string;
  author?: string;
  client_ref?: string;
  status?: 'queued' | 'in_flight' | 'accepted' | 'sent' | 'delivered' | 'failed';
  timestamp: string;
  timeMs: number;
}

interface WsEventItem {
  seq: number;
  type: string;
  contact?: string;
  status?: string;
  assignee?: string | null;
  timestamp: string;
}

const TEST_USERS = [
  { sub: 'u_ben', name: 'Ben Ortiz', email: 'ben@acme.test', role: 'Agent (Acme)', ws: 'ws_acme' },
  { sub: 'u_asha', name: 'Asha Rao', email: 'asha@acme.test', role: 'Admin (Acme)', ws: 'ws_acme' },
  { sub: 'u_dev', name: 'Dev Patel', email: 'dev@globex.test', role: 'Agent (Globex)', ws: 'ws_globex' },
  { sub: 'u_chloe', name: 'Chloe Martin', email: 'chloe@globex.test', role: 'Admin (Globex)', ws: 'ws_globex' },
  { sub: 'u_eli', name: 'Eli Novak', email: 'eli@contractor.test', role: 'Contractor (Both)', ws: 'ws_acme' },
];

const CANNED_REPLIES = [
  'Hi! How can I assist you with your booking today?',
  'Thanks for reaching out! Looking into this for you right now.',
  'We are open Monday through Saturday from 9:00 AM to 6:00 PM.',
  'Your request has been successfully resolved. Please let us know if you need anything else!',
];

function formatContact(phone: string): { display: string; flag: string; country: string } {
  if (phone.startsWith('+1')) {
    return { display: `${phone.slice(0, 2)} (${phone.slice(2, 5)}) ${phone.slice(5, 8)}-${phone.slice(8)}`, flag: '🇺🇸', country: 'United States' };
  } else if (phone.startsWith('+44')) {
    return { display: `${phone.slice(0, 3)} ${phone.slice(3, 7)} ${phone.slice(7)}`, flag: '🇬🇧', country: 'United Kingdom' };
  } else if (phone.startsWith('+49')) {
    return { display: `${phone.slice(0, 3)} ${phone.slice(3, 7)} ${phone.slice(7)}`, flag: '🇩🇪', country: 'Germany' };
  } else if (phone.startsWith('+34')) {
    return { display: `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`, flag: '🇪🇸', country: 'Spain' };
  }
  return { display: phone, flag: '🌐', country: 'International' };
}

function formatTime(isoOrMs: string | number): string {
  try {
    const d = new Date(isoOrMs);
    if (isNaN(d.getTime())) return '';
    const now = Date.now();
    const diffMin = Math.floor((now - d.getTime()) / 60000);
    if (diffMin < 1) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

export function App() {
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [currentWorkspace, setCurrentWorkspace] = useState<string>('ws_acme');
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [selectedContact, setSelectedContact] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'mine' | 'unassigned' | 'closed'>('all');
  const [composerText, setComposerText] = useState('');
  const [composerMode, setComposerMode] = useState<'reply' | 'note'>('reply');
  const [isSending, setIsSending] = useState(false);
  const [wsStatus, setWsStatus] = useState<'connected' | 'connecting' | 'disconnected'>('disconnected');
  const [wsEvents, setWsEvents] = useState<WsEventItem[]>([]);
  const [darkMode, setDarkMode] = useState(false);
  const [mobileTab, setMobileTab] = useState<'list' | 'chat' | 'details'>('list');
  const [actionNotification, setActionNotification] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef<number>(0);

  // Check auth session
  const fetchCurrentUser = async () => {
    try {
      setLoadingUser(true);
      const res = await fetch('/api/me');
      if (res.ok) {
        const data = await res.json();
        setCurrentUser(data);
        if (data.workspaces && data.workspaces.length > 0) {
          const hasCurrent = data.workspaces.some((w: WorkspaceMember) => w.id === currentWorkspace);
          if (!hasCurrent) {
            setCurrentWorkspace(data.workspaces[0].id);
          }
        }
      } else {
        setCurrentUser(null);
      }
    } catch {
      setCurrentUser(null);
    } finally {
      setLoadingUser(false);
    }
  };

  useEffect(() => {
    fetchCurrentUser();
  }, []);

  // Fetch conversations
  const fetchConversations = async () => {
    if (!currentUser) return;
    try {
      const res = await fetch(`/api/conversations?workspace=${currentWorkspace}`);
      if (res.ok) {
        const data = await res.json();
        setConversations(data.conversations || []);
        if (!selectedContact && data.conversations?.length > 0) {
          setSelectedContact(data.conversations[0].contact);
        }
      }
    } catch (err) {
      console.error('Failed to load conversations:', err);
    }
  };

  useEffect(() => {
    if (currentUser) {
      fetchConversations();
    }
  }, [currentUser, currentWorkspace]);

  // Fetch messages for selected contact
  const fetchMessages = async (contact: string) => {
    try {
      setLoadingMessages(true);
      const res = await fetch(`/api/conversations/${encodeURIComponent(contact)}/messages?workspace=${currentWorkspace}`);
      if (res.ok) {
        const data = await res.json();
        setMessages(data.messages || []);
      }
    } catch (err) {
      console.error('Failed to load messages:', err);
    } finally {
      setLoadingMessages(false);
    }
  };

  useEffect(() => {
    if (selectedContact && currentUser) {
      fetchMessages(selectedContact);
    }
  }, [selectedContact, currentWorkspace, currentUser]);

  // Scroll to bottom on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // WebSocket Connection for real-time inbox synchronization
  useEffect(() => {
    if (!currentUser) return;

    setWsStatus('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws?workspace=${currentWorkspace}&after=${lastSeqRef.current}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsStatus('connected');
    };

    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(event.data);
        if (typeof frame.seq === 'number') {
          lastSeqRef.current = Math.max(lastSeqRef.current, frame.seq);
        }

        // Add to live events feed
        setWsEvents((prev) => [
          {
            seq: frame.seq,
            type: frame.type,
            contact: frame.contact,
            status: frame.status,
            assignee: frame.assignee,
            timestamp: new Date().toLocaleTimeString(),
          },
          ...prev.slice(0, 19),
        ]);

        if (frame.type === 'message.inbound') {
          // New customer message
          setConversations((prev) => {
            const idx = prev.findIndex((c) => c.contact === frame.contact);
            if (idx >= 0) {
              const updated = [...prev];
              updated[idx] = {
                ...updated[idx],
                last_activity_at: frame.occurred_at || new Date().toISOString(),
                preview: frame.text,
                inboundCount: updated[idx].inboundCount + 1,
              };
              return updated.sort((a, b) => new Date(b.last_activity_at).getTime() - new Date(a.last_activity_at).getTime());
            } else {
              return [
                {
                  contact: frame.contact,
                  assignee: null,
                  last_activity_at: frame.occurred_at || new Date().toISOString(),
                  preview: frame.text,
                  closed: false,
                  inboundCount: 1,
                  outboundCount: 0,
                },
                ...prev,
              ];
            }
          });

          if (selectedContact === frame.contact) {
            setMessages((prev) => [
              ...prev,
              {
                id: frame.message_id || `msg_${Date.now()}`,
                direction: 'inbound',
                type: 'message',
                text: frame.text,
                sender: frame.contact,
                timestamp: frame.occurred_at || new Date().toISOString(),
                timeMs: Date.now(),
              },
            ]);
          }
        } else if (frame.type === 'message.status') {
          // Status update for an outbound message
          setMessages((prev) =>
            prev.map((m) => (m.client_ref === frame.client_ref ? { ...m, status: frame.status } : m))
          );
        } else if (frame.type === 'conversation.assigned') {
          // Conversation assignment changed
          setConversations((prev) =>
            prev.map((c) => (c.contact === frame.contact ? { ...c, assignee: frame.assignee } : c))
          );
        } else if (frame.type === 'conversation.note') {
          if (selectedContact === frame.contact) {
            setMessages((prev) => [
              ...prev,
              {
                id: `note_${Date.now()}`,
                direction: 'internal',
                type: 'note',
                text: frame.text,
                author: frame.author,
                timestamp: new Date().toISOString(),
                timeMs: Date.now(),
              },
            ]);
          }
        }
      } catch (e) {
        console.error('Error handling WebSocket frame:', e);
      }
    };

    ws.onclose = () => {
      setWsStatus('disconnected');
    };

    ws.onerror = () => {
      setWsStatus('disconnected');
    };

    return () => {
      ws.close();
    };
  }, [currentUser, currentWorkspace, selectedContact]);

  // Send reply or note
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!composerText.trim() || !selectedContact || isSending) return;

    setIsSending(true);
    const textToSend = composerText.trim();
    setComposerText('');

    try {
      if (composerMode === 'reply') {
        const clientRef = `cr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const res = await fetch(`/api/conversations/${encodeURIComponent(selectedContact)}/reply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspace: currentWorkspace,
            text: textToSend,
            client_ref: clientRef,
          }),
        });

        if (res.ok) {
          // Optimistic append
          setMessages((prev) => [
            ...prev,
            {
              id: clientRef,
              direction: 'outbound',
              type: 'message',
              text: textToSend,
              sender: 'You',
              client_ref: clientRef,
              status: 'queued',
              timestamp: new Date().toISOString(),
              timeMs: Date.now(),
            },
          ]);
        }
      } else {
        // Internal Note
        const res = await fetch(`/api/conversations/${encodeURIComponent(selectedContact)}/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workspace: currentWorkspace,
            text: textToSend,
          }),
        });
        if (res.ok) {
          setMessages((prev) => [
            ...prev,
            {
              id: `note_${Date.now()}`,
              direction: 'internal',
              type: 'note',
              text: textToSend,
              author: currentUser?.name || currentUser?.sub,
              timestamp: new Date().toISOString(),
              timeMs: Date.now(),
            },
          ]);
        }
      }
    } catch (err: any) {
      console.error('Send error:', err);
      setActionNotification('Failed to send. Please try again.');
    } finally {
      setIsSending(false);
    }
  };

  // Claim conversation
  const handleClaim = async () => {
    if (!selectedContact) return;
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(selectedContact)}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace: currentWorkspace }),
      });

      if (res.ok) {
        setActionNotification('Conversation claimed successfully!');
        setConversations((prev) =>
          prev.map((c) => (c.contact === selectedContact ? { ...c, assignee: currentUser?.sub || null } : c))
        );
      } else if (res.status === 409) {
        const data = await res.json();
        setActionNotification(`Already claimed by ${data.assignee || 'another agent'}.`);
      }
    } catch {
      setActionNotification('Could not claim conversation.');
    }
    setTimeout(() => setActionNotification(null), 3500);
  };

  // Release conversation
  const handleRelease = async () => {
    if (!selectedContact) return;
    try {
      const res = await fetch(`/api/conversations/${encodeURIComponent(selectedContact)}/release`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace: currentWorkspace }),
      });

      if (res.ok) {
        setActionNotification('Conversation released.');
        setConversations((prev) =>
          prev.map((c) => (c.contact === selectedContact ? { ...c, assignee: null } : c))
        );
      }
    } catch {
      setActionNotification('Could not release conversation.');
    }
    setTimeout(() => setActionNotification(null), 3500);
  };

  // Trigger simulated inbound customer message
  const handleSimulateInbound = async (contactOverride?: string) => {
    const contact =
      contactOverride ||
      selectedContact ||
      (currentWorkspace === 'ws_acme' ? '+14155550101' : '+442079460201');

    const canned = [
      'Hi, I have a question about my order.',
      'Could you help me reschedule my appointment?',
      'What are your store hours this weekend?',
      'Thank you! Is someone available to chat?',
    ];
    const text = canned[Math.floor(Math.random() * canned.length)];

    try {
      setActionNotification(`Simulating inbound message from ${contact}...`);
      const res = await fetch('/api/simulate/inbound', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspace: currentWorkspace, contact, text }),
      });
      if (res.ok) {
        setActionNotification(`Customer message simulated! Look at the live thread.`);
      } else {
        setActionNotification('Simulate failed (ensure Pigeon service is up).');
      }
    } catch {
      setActionNotification('Failed to trigger simulated message.');
    }
    setTimeout(() => setActionNotification(null), 4000);
  };

  // Switch test user
  const handleDirectLogin = (sub: string) => {
    window.location.href = `/auth/login?login=${sub}`;
  };

  // Logout
  const handleLogout = async () => {
    await fetch('/auth/logout', { method: 'POST' });
    setCurrentUser(null);
    window.location.reload();
  };

  // Filter conversations
  const filteredConversations = useMemo(() => {
    return conversations.filter((conv) => {
      // Search
      const matchSearch =
        !searchQuery ||
        conv.contact.toLowerCase().includes(searchQuery.toLowerCase()) ||
        conv.preview.toLowerCase().includes(searchQuery.toLowerCase());

      if (!matchSearch) return false;

      // Tab filter
      if (filterTab === 'mine') return conv.assignee === currentUser?.sub;
      if (filterTab === 'unassigned') return !conv.assignee;
      if (filterTab === 'closed') return conv.closed;
      return true;
    });
  }, [conversations, searchQuery, filterTab, currentUser]);

  const activeConv = conversations.find((c) => c.contact === selectedContact);
  const isHeldByMe = activeConv?.assignee === currentUser?.sub;

  // Render Login prompt if not signed in
  if (loadingUser) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-900 text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-500 border-t-transparent"></div>
          <p className="text-sm text-slate-400">Loading Switchboard...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 p-6 text-white">
        <div className="w-full max-w-md rounded-2xl border border-slate-700/60 bg-slate-800/80 p-8 shadow-2xl backdrop-blur-xl">
          <div className="mb-6 flex items-center justify-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-tr from-indigo-500 to-violet-500 shadow-lg shadow-indigo-500/30">
              <Inbox className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Switchboard</h1>
              <p className="text-xs text-indigo-300 font-medium tracking-wide uppercase">Realtime Shared Team Inbox</p>
            </div>
          </div>

          <p className="mb-6 text-center text-sm text-slate-300">
            Sign in as a support agent to handle incoming customer messages, reply in real time, and collaborate with your team.
          </p>

          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Select Test User (Mock IdP):</p>
            {TEST_USERS.map((u) => (
              <button
                key={u.sub}
                onClick={() => handleDirectLogin(u.sub)}
                className="group flex w-full items-center justify-between rounded-xl border border-slate-700 bg-slate-700/40 p-3.5 text-left transition hover:border-indigo-500 hover:bg-indigo-600/20 active:scale-[0.98]"
              >
                <div>
                  <div className="font-semibold text-slate-200 group-hover:text-indigo-300">{u.name}</div>
                  <div className="text-xs text-slate-400">{u.email} · <span className="text-indigo-400">{u.role}</span></div>
                </div>
                <ChevronRight className="h-5 w-5 text-slate-500 transition group-hover:translate-x-1 group-hover:text-indigo-400" />
              </button>
            ))}
          </div>

          <div className="mt-8 border-t border-slate-700/60 pt-4 text-center">
            <a
              href="/auth/login"
              className="inline-flex items-center gap-2 text-xs font-medium text-indigo-400 transition hover:text-indigo-300"
            >
              Or go directly to OpenID Connect Provider <ChevronRight className="h-3 w-3" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex h-screen flex-col overflow-hidden ${darkMode ? 'dark bg-slate-950 text-slate-100' : 'bg-slate-100 text-slate-900'}`}>
      {/* Action Notification Toast */}
      {actionNotification && (
        <div className="fixed top-4 right-4 z-50 flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-medium text-white shadow-2xl border border-slate-700 animate-in fade-in slide-in-from-top-4 duration-200">
          <Sparkles className="h-4 w-4 text-indigo-400" />
          <span>{actionNotification}</span>
        </div>
      )}

      {/* TOP NAVIGATION BAR */}
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900 z-20">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-600 text-white shadow-md shadow-indigo-500/20">
            <Inbox className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-lg tracking-tight">Switchboard</span>
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800">
                <span className={`h-1.5 w-1.5 rounded-full ${wsStatus === 'connected' ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
                {wsStatus === 'connected' ? 'Live WebSocket' : wsStatus}
              </span>
            </div>
            <p className="hidden text-xs text-slate-500 dark:text-slate-400 sm:block">Customer Support Shared Inbox</p>
          </div>
        </div>

        {/* WORKSPACE SELECTOR */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-1 dark:border-slate-800 dark:bg-slate-950">
            <Building className="ml-2 h-4 w-4 text-slate-400" />
            <select
              value={currentWorkspace}
              onChange={(e) => {
                setCurrentWorkspace(e.target.value);
                setSelectedContact(null);
                setMessages([]);
                lastSeqRef.current = 0;
              }}
              className="bg-transparent px-2.5 py-1 text-sm font-semibold outline-none cursor-pointer text-slate-800 dark:text-slate-200"
            >
              {currentUser.workspaces.map((w) => (
                <option key={w.id} value={w.id} className="dark:bg-slate-900">
                  {w.id === 'ws_acme' ? 'Acme Inc. (ws_acme)' : w.id === 'ws_globex' ? 'Globex Corp. (ws_globex)' : w.id} ({w.role})
                </option>
              ))}
            </select>
          </div>

          {/* Quick Simulation Trigger */}
          <button
            onClick={() => handleSimulateInbound()}
            title="Simulate customer writing to you right now via Pigeon"
            className="hidden lg:flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 shadow-sm transition hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900"
          >
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
            Simulate Inbound
          </button>
        </div>

        {/* USER PROFILE & THEME TOGGLE */}
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            onClick={() => setDarkMode(!darkMode)}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            title="Toggle color theme"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 py-1 px-2.5 dark:border-slate-800 dark:bg-slate-950">
            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white uppercase">
              {currentUser.name ? currentUser.name.charAt(0) : currentUser.sub.slice(2, 4)}
            </div>
            <div className="hidden sm:block text-left">
              <div className="text-xs font-semibold leading-tight">{currentUser.name || currentUser.sub}</div>
              <div className="text-[10px] text-slate-400">{currentUser.sub}</div>
            </div>
          </div>

          <button
            onClick={handleLogout}
            title="Sign Out"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* MOBILE TAB SWITCHER (< 768px) */}
      <div className="flex md:hidden border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 text-xs font-semibold">
        <button
          onClick={() => setMobileTab('list')}
          className={`flex-1 py-2.5 text-center border-b-2 transition ${
            mobileTab === 'list' ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-slate-500'
          }`}
        >
          Conversations ({conversations.length})
        </button>
        <button
          onClick={() => setMobileTab('chat')}
          className={`flex-1 py-2.5 text-center border-b-2 transition ${
            mobileTab === 'chat' ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-slate-500'
          }`}
        >
          Chat Thread
        </button>
        <button
          onClick={() => setMobileTab('details')}
          className={`flex-1 py-2.5 text-center border-b-2 transition ${
            mobileTab === 'details' ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-slate-500'
          }`}
        >
          Details & Notes
        </button>
      </div>

      {/* MAIN 3-COLUMN WORKSPACE */}
      <div className="flex flex-1 overflow-hidden">
        {/* COLUMN 1: CONVERSATIONS SIDEBAR */}
        <aside
          className={`w-full md:w-80 lg:w-96 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 ${
            mobileTab === 'list' ? 'flex' : 'hidden md:flex'
          }`}
        >
          {/* Search & Filter Header */}
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search phone or text..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:focus:border-indigo-400"
              />
            </div>

            {/* Filter Tabs */}
            <div className="flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800 text-[11px] font-medium">
              {(['all', 'mine', 'unassigned'] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setFilterTab(tab)}
                  className={`flex-1 py-1 rounded-md text-center capitalize transition ${
                    filterTab === tab
                      ? 'bg-white shadow-sm font-bold text-slate-900 dark:bg-slate-700 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          {/* Conversation List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
            {filteredConversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center p-8 text-center text-slate-400">
                <MessageSquare className="h-8 w-8 mb-2 stroke-1" />
                <p className="text-sm font-medium">No conversations found</p>
                <p className="text-xs text-slate-400 mt-1">Click "Simulate Inbound" to create one!</p>
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const info = formatContact(conv.contact);
                const isSelected = selectedContact === conv.contact;
                const isMine = conv.assignee === currentUser.sub;

                return (
                  <button
                    key={conv.contact}
                    onClick={() => {
                      setSelectedContact(conv.contact);
                      setMobileTab('chat');
                    }}
                    className={`flex w-full items-start gap-3 p-3.5 text-left transition ${
                      isSelected
                        ? 'bg-indigo-50/70 border-l-4 border-indigo-600 dark:bg-indigo-950/30 dark:border-indigo-500'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-lg dark:bg-slate-800 shadow-sm">
                      {info.flag}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-sm truncate">{info.display}</span>
                        <span className="text-[10px] text-slate-400 whitespace-nowrap ml-2">
                          {formatTime(conv.last_activity_at)}
                        </span>
                      </div>

                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">{conv.preview}</p>

                      <div className="flex items-center gap-1.5 mt-2">
                        {conv.assignee ? (
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                              isMine
                                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/60 dark:text-indigo-300'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            <User className="h-2.5 w-2.5" />
                            {isMine ? 'Assigned to You' : `Held by ${conv.assignee}`}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400">
                            Unassigned
                          </span>
                        )}

                        <span className="text-[10px] text-slate-400">
                          {conv.inboundCount} in · {conv.outboundCount} out
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* COLUMN 2: ACTIVE CONVERSATION THREAD */}
        <main
          className={`flex-1 flex-col bg-slate-50 dark:bg-slate-950 ${
            mobileTab === 'chat' ? 'flex' : 'hidden md:flex'
          }`}
        >
          {selectedContact ? (
            <>
              {/* Thread Header */}
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-5 dark:border-slate-800 dark:bg-slate-900">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-xl dark:bg-slate-800">
                    {formatContact(selectedContact).flag}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-bold text-base leading-tight">{formatContact(selectedContact).display}</h2>
                      <span className="text-xs text-slate-400">({formatContact(selectedContact).country})</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>{messages.length} thread items</span>
                      <span>•</span>
                      {activeConv?.assignee ? (
                        <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                          Assignee: {isHeldByMe ? 'You' : activeConv.assignee}
                        </span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400 font-medium">Unassigned</span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Claim / Release Controls */}
                <div className="flex items-center gap-2">
                  {isHeldByMe ? (
                    <button
                      onClick={handleRelease}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <UserCheck className="h-3.5 w-3.5 text-slate-500" />
                      Release Hold
                    </button>
                  ) : activeConv?.assignee ? (
                    <button
                      onClick={handleClaim}
                      className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 shadow-sm hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      Take Over
                    </button>
                  ) : (
                    <button
                      onClick={handleClaim}
                      className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 active:scale-95 transition"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                      Claim Conversation
                    </button>
                  )}
                </div>
              </div>

              {/* Messages Timeline */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                {loadingMessages ? (
                  <div className="flex h-full items-center justify-center text-slate-400 text-xs">
                    Loading messages...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-center text-slate-400">
                    <MessageSquare className="h-10 w-10 mb-2 stroke-1" />
                    <p className="text-sm font-medium">No messages in this conversation yet</p>
                    <p className="text-xs text-slate-400 mt-1">Type a reply below or click Simulate Inbound.</p>
                  </div>
                ) : (
                  messages.map((msg) => {
                    if (msg.type === 'note') {
                      return (
                        <div key={msg.id} className="flex justify-center my-3">
                          <div className="flex max-w-lg items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/90 p-3 text-xs text-amber-900 shadow-sm dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                            <Lock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                            <div>
                              <div className="font-semibold text-amber-950 dark:text-amber-300 mb-0.5">
                                Team Note by {msg.author || 'Agent'} · <span className="text-[10px] font-normal opacity-80">{formatTime(msg.timestamp)}</span>
                              </div>
                              <p className="whitespace-pre-wrap">{msg.text}</p>
                            </div>
                          </div>
                        </div>
                      );
                    }

                    const isInbound = msg.direction === 'inbound';

                    return (
                      <div
                        key={msg.id}
                        className={`flex items-end gap-2 ${isInbound ? 'justify-start' : 'justify-end'}`}
                      >
                        {isInbound && (
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs text-slate-700 dark:bg-slate-700 dark:text-slate-300">
                            <Phone className="h-3.5 w-3.5" />
                          </div>
                        )}

                        <div className="flex flex-col space-y-1 max-w-[80%] sm:max-w-[70%]">
                          <div
                            className={`rounded-2xl px-4 py-2.5 text-sm shadow-sm ${
                              isInbound
                                ? 'bg-white text-slate-800 border border-slate-200/80 rounded-bl-xs dark:bg-slate-900 dark:text-slate-100 dark:border-slate-800'
                                : 'bg-gradient-to-tr from-indigo-600 to-indigo-500 text-white rounded-br-xs'
                            }`}
                          >
                            <p className="whitespace-pre-wrap leading-relaxed">{msg.text}</p>
                          </div>

                          <div
                            className={`flex items-center gap-1.5 text-[10px] text-slate-400 px-1 ${
                              isInbound ? 'justify-start' : 'justify-end'
                            }`}
                          >
                            <span>{formatTime(msg.timestamp)}</span>
                            {!isInbound && (
                              <span className="flex items-center gap-0.5 font-medium">
                                {msg.status === 'delivered' ? (
                                  <span className="flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400 font-semibold" title="Delivered to carrier">
                                    <CheckCheck className="h-3 w-3" /> Delivered
                                  </span>
                                ) : msg.status === 'sent' || msg.status === 'accepted' ? (
                                  <span className="flex items-center gap-0.5 text-indigo-500 dark:text-indigo-300" title="Sent to carrier">
                                    <Check className="h-3 w-3" /> Sent
                                  </span>
                                ) : msg.status === 'failed' ? (
                                  <span className="flex items-center gap-0.5 text-rose-500 font-semibold" title="Failed">
                                    <AlertTriangle className="h-3 w-3" /> Failed
                                  </span>
                                ) : (
                                  <span className="flex items-center gap-0.5 text-slate-400" title="Queued">
                                    <Clock className="h-3 w-3 animate-pulse" /> Queued
                                  </span>
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer */}
              <div className="border-t border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-800 dark:bg-slate-900">
                {/* Composer Mode & Quick Replies */}
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800 text-xs">
                    <button
                      onClick={() => setComposerMode('reply')}
                      className={`px-3 py-1 rounded-md font-semibold transition ${
                        composerMode === 'reply'
                          ? 'bg-white text-indigo-600 shadow-sm dark:bg-slate-700 dark:text-indigo-300'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                      }`}
                    >
                      Customer Reply
                    </button>
                    <button
                      onClick={() => setComposerMode('note')}
                      className={`flex items-center gap-1 px-3 py-1 rounded-md font-semibold transition ${
                        composerMode === 'note'
                          ? 'bg-amber-100 text-amber-800 shadow-sm dark:bg-amber-950 dark:text-amber-300'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                      }`}
                    >
                      <Lock className="h-3 w-3" />
                      Team Note
                    </button>
                  </div>

                  {composerMode === 'reply' && (
                    <div className="hidden sm:flex items-center gap-1.5 overflow-x-auto">
                      {CANNED_REPLIES.map((canned, i) => (
                        <button
                          key={i}
                          onClick={() => setComposerText(canned)}
                          className="rounded-full border border-slate-200 px-2.5 py-0.5 text-[11px] text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300"
                        >
                          {canned.slice(0, 24)}…
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <form onSubmit={handleSendMessage} className="flex gap-2">
                  <textarea
                    rows={2}
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        handleSendMessage();
                      }
                    }}
                    placeholder={
                      composerMode === 'reply'
                        ? 'Type a reply to send through Pigeon SMS (Press Enter to send)...'
                        : 'Add an internal private note for your workspace team...'
                    }
                    className={`flex-1 resize-none rounded-xl border p-2.5 text-sm outline-none transition ${
                      composerMode === 'reply'
                        ? 'border-slate-200 bg-slate-50 focus:border-indigo-500 focus:bg-white dark:border-slate-700 dark:bg-slate-800 dark:focus:border-indigo-400'
                        : 'border-amber-200 bg-amber-50/50 focus:border-amber-500 focus:bg-white dark:border-amber-900/60 dark:bg-amber-950/30'
                    }`}
                  />

                  <button
                    type="submit"
                    disabled={!composerText.trim() || isSending}
                    className={`flex h-auto w-12 items-center justify-center rounded-xl transition ${
                      composerMode === 'reply'
                        ? 'bg-indigo-600 text-white hover:bg-indigo-700 active:scale-95 disabled:opacity-40'
                        : 'bg-amber-600 text-white hover:bg-amber-700 active:scale-95 disabled:opacity-40'
                    }`}
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center text-slate-400">
              <Inbox className="h-12 w-12 mb-3 stroke-1 text-slate-300 dark:text-slate-700" />
              <h3 className="text-base font-semibold text-slate-700 dark:text-slate-300">Select a conversation</h3>
              <p className="text-xs text-slate-400 mt-1 max-w-xs">
                Pick a customer from the left list to view their message thread, reply, or leave notes.
              </p>
            </div>
          )}
        </main>

        {/* COLUMN 3: CONTACT DETAILS & REALTIME EVENTS AUDIT */}
        <aside
          className={`w-full md:w-72 lg:w-80 flex-col border-l border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-y-auto ${
            mobileTab === 'details' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {selectedContact ? (
            <div className="p-4 space-y-5">
              {/* Contact Card */}
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">Customer Information</h3>
                <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-200 dark:bg-slate-700 text-2xl">
                      {formatContact(selectedContact).flag}
                    </div>
                    <div>
                      <div className="font-bold text-sm">{formatContact(selectedContact).display}</div>
                      <div className="text-xs text-slate-500">{formatContact(selectedContact).country}</div>
                    </div>
                  </div>

                  <div className="border-t border-slate-200 dark:border-slate-700 pt-2.5 space-y-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Workspace:</span>
                      <span className="font-semibold text-indigo-600 dark:text-indigo-400">{currentWorkspace}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Channel:</span>
                      <span className="font-medium">Pigeon Provider</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Current Assignee:</span>
                      <span className="font-medium">{activeConv?.assignee || 'Unassigned'}</span>
                    </div>
                  </div>

                  <button
                    onClick={() => handleSimulateInbound(selectedContact)}
                    className="w-full flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                    Simulate Inbound From This Contact
                  </button>
                </div>
              </div>

              {/* Realtime WebSocket Audit Log */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-emerald-500" />
                    Live Event Stream
                  </h3>
                  <span className="text-[10px] text-slate-400 font-mono">seq #{lastSeqRef.current}</span>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-900 p-3 text-[11px] font-mono text-slate-300 dark:border-slate-800 max-h-56 overflow-y-auto space-y-2">
                  {wsEvents.length === 0 ? (
                    <div className="text-slate-500 text-center py-4">Listening for WebSocket frames...</div>
                  ) : (
                    wsEvents.map((evt, idx) => (
                      <div key={idx} className="border-b border-slate-800 pb-1.5 last:border-0 last:pb-0">
                        <div className="flex justify-between text-indigo-400">
                          <span>seq: {evt.seq}</span>
                          <span className="text-slate-500 text-[9px]">{evt.timestamp}</span>
                        </div>
                        <div className="text-emerald-400 font-semibold">{evt.type}</div>
                        {evt.contact && <div className="text-slate-400 truncate">{evt.contact}</div>}
                        {evt.status && <div className="text-amber-400">status: {evt.status}</div>}
                        {evt.assignee && <div className="text-violet-400">assignee: {evt.assignee}</div>}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-6 text-center text-slate-400 text-xs">
              Select a conversation to see customer details and metadata.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
