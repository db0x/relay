// Files in messages. circle never holds them: the sender uploads the
// ciphertext to Relay (backend/routes/chatfiles.js), the message only names
// its id (env.f). circle tells Relay two things over the internal interface:
//
//   POST /circle/files/deliver {id, from, to}  `from` has uploaded this file:
//        put it with everyone in `to`. {ok: false} if there is no such upload.
//   POST /circle/files/remove {items}          [{id}] everywhere, or
//        [{id, user}] only that copy - their messages are gone.
import { relayPost } from './directory.js';
import * as chats from './chats.js';

/** Resolves once everyone in `to` has the file; throws a complaint for the sender otherwise. */
export async function deliver(id, from, to) {
  let ok;
  try { ({ ok } = await relayPost('/circle/files/deliver', { id, from, to })); } catch (e) {
    console.error('File not delivered:', e.message);
    // Relay may have done it all the same. But only clear away what is no
    // other message's file - the id comes from outside.
    if (!chats.fileInUse(id)) chats.dropFile(id);
    throw new Error('chat.err.file');
  }
  if (!ok) throw new Error('chat.err.file');
}

let running = false;
/** Has Relay remove the files whose messages are gone. What fails stays on the list. */
export async function sweep() {
  if (running) return;
  running = true;
  try {
    while (chats.goneFiles().length) {
      const items = chats.goneFiles().slice(0, 200);
      await relayPost('/circle/files/remove', { items });
      chats.goneDone(items.length);
    }
  } catch (e) {
    console.warn('Files not removed yet:', e.message);
  } finally {
    running = false;
  }
}
