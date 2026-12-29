import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';

/**
 * Live-update subscriptions, shared by name.
 *
 * supabase-js hands back the existing channel when asked for a name it already
 * has, then throws if you add a listener to it. Two components watching the same
 * thing would therefore crash the page. Here they share one channel, which closes
 * when the last of them unsubscribes.
 *
 * Always subscribe through this, never with supabase.channel() directly.
 */
const open = new Map<string, { listeners: Set<(payload: unknown) => void>; channel: RealtimeChannel }>();
let opened = 0;

export function subscribeShared(
  name: string,
  /** Attach the channel's listeners, all calling `notify`. */
  configure: (channel: RealtimeChannel, notify: (payload: unknown) => void) => RealtimeChannel,
  listener: (payload: unknown) => void,
): () => void {
  let entry = open.get(name);
  if (!entry) {
    const listeners = new Set<(payload: unknown) => void>();
    // Numbered because closing is asynchronous: leaving a page and coming straight
    // back must not pick up the old channel while it's still closing.
    const channel = configure(
      supabase!.channel(`${name}#${++opened}`),
      (payload) => [...listeners].forEach((l) => l(payload)),
    ).subscribe();
    entry = { listeners, channel };
    open.set(name, entry);
  }
  const { listeners, channel } = entry;
  // Wrapped so the same function subscribed twice counts as two listeners.
  const mine = (payload: unknown) => listener(payload);
  listeners.add(mine);

  return () => {
    if (!listeners.delete(mine) || listeners.size > 0) return;
    open.delete(name);
    void supabase!.removeChannel(channel);
  };
}
