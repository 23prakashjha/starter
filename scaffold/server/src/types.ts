export interface WorkspaceMember {
  id: string;
  role: 'admin' | 'agent';
}

export interface UserSession {
  sub: string;
  name?: string;
  email?: string;
  workspaces: WorkspaceMember[];
  createdAt: number;
}

export interface InboundMessage {
  _id?: any;
  workspace: string;
  contact: string;
  message_id: string;
  text: string;
  occurred_at: string;
  received_at: number;
}

export type OutboundStatus = 'queued' | 'in_flight' | 'accepted' | 'sent' | 'delivered' | 'failed';

export interface OutboundMessage {
  _id?: any;
  workspace: string;
  contact: string;
  client_ref: string;
  text: string;
  status: OutboundStatus;
  pigeon_message_id?: string;
  created_at: number;
  updated_at: number;
  locked_at?: number;
  locked_by?: string;
  attempts?: number;
}

export interface Conversation {
  _id?: any;
  workspace: string;
  contact: string;
  assignee: string | null;
  last_activity_at: string;
  created_at: number;
  updated_at: number;
  closed?: boolean;
}

export interface Note {
  _id?: any;
  workspace: string;
  contact: string;
  author: string;
  text: string;
  created_at: number;
}

export interface WsFrame {
  seq: number;
  type: string;
  workspace: string;
  contact?: string;
  message_id?: string;
  client_ref?: string;
  status?: string;
  assignee?: string | null;
  text?: string;
  occurred_at?: string;
  [key: string]: any;
}
